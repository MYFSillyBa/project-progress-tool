using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;

namespace ProgressDesk
{
    public class TaskDocument
    {
        public int schema_version = 1;
        public int revision;
        public string project_name = "我的项目";
        public string scope_note = "完成度按主任务统计。已取消任务保留记录，子项单独显示进度。";
        public string updated_at = "";
        public List<TaskItem> tasks = new List<TaskItem>();
        public List<string> modules = new List<string>();

        public IEnumerable<TaskItem> TasksAndChecks()
        {
            return tasks.SelectMany(task => new[] { task }.Concat(task.subtasks));
        }
        [ScriptIgnore] public int ActiveCount { get { return tasks.Count(t => t.status != "已取消"); } }
        [ScriptIgnore] public int DoneCount { get { return tasks.Count(t => t.status == "已完成"); } }
        [ScriptIgnore] public double Progress { get { return ActiveCount == 0 ? 0 : 100.0 * DoneCount / ActiveCount; } }
    }
    public class TaskItem
    {
        public string id = "", title = "", module = "", priority = "P1", status = "待做";
        public string description = "", acceptance = "", notes = "", created_at = "", updated_at = "";
        public List<string> sources = new List<string>();
        public List<TaskChange> history = new List<TaskChange>();
        public List<TaskItem> subtasks = new List<TaskItem>();
    }
    public class TaskChange
    {
        public string at = "", actor = "", action = "", from = "", to = "", note = "";
    }
    public class Snapshot
    {
        public TaskDocument Data;
        public string Hash;
    }
    public class ConflictException : IOException
    {
        public ConflictException() : base("任务文件已被其他窗口或助手更新。请刷新后重新编辑，本次未覆盖文件。") { }
    }
    public class TaskStore
    {
        public const string Unclassified = "未分类";
        public static readonly string[] States = { "待做", "进行中", "待验收", "已完成", "已取消" };
        public static readonly string[] Priorities = { "P0", "P1", "P2" };
        public string PathName { get; private set; }
        public TaskStore(string path) { PathName = Path.GetFullPath(path); }
        public static string Now() { return DateTimeOffset.Now.ToString("yyyy-MM-ddTHH:mm:sszzz"); }
        static JavaScriptSerializer Serializer() { return new JavaScriptSerializer { MaxJsonLength = 16000000 }; }
        static string Hash(byte[] bytes)
        {
            using(var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "");
        }
        // 校验外部编辑的数据；发现问题时保留原文件，交由用户修正。
        public static void Validate(TaskDocument data)
        {
            if(data == null || data.schema_version != 1 || data.tasks == null)
                throw new InvalidDataException("任务文件结构或版本不正确。请检查JSON或从.bak恢复。");
            var ids = new HashSet<string>();
            foreach(var task in data.tasks.Concat(data.tasks.Where(t => t != null && t.subtasks != null).SelectMany(t => t.subtasks)))
            {
                if(task == null || String.IsNullOrWhiteSpace(task.id) || !ids.Add(task.id) ||
                   String.IsNullOrWhiteSpace(task.title) || String.IsNullOrWhiteSpace(task.module) ||
                   !States.Contains(task.status) || !Priorities.Contains(task.priority) || task.history == null || task.sources == null || task.subtasks == null)
                    throw new InvalidDataException("任务存在重复ID、缺少内容或无效状态，请修正JSON后刷新。");
                if(task.history.Any(h => h == null)) throw new InvalidDataException("任务历史不能包含空记录。");
                if(task.status == "已完成" && task.subtasks.Any(t => t.status != "已完成"))
                    throw new InvalidDataException("子项未全部完成，不能将整组任务标记为已完成。");
            }
            if(data.tasks.Any(t => t.subtasks.Any(c => c.subtasks.Count != 0)))
                throw new InvalidDataException("子项最多支持一层，请将更深的任务拆成独立任务。");
        }
        public Snapshot Load()
        {
            byte[] bytes;
            using(var stream = new FileStream(PathName, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using(var content = new MemoryStream())
            {
                stream.CopyTo(content);
                bytes = content.ToArray();
            }
            TaskDocument data;
            try { data = Serializer().Deserialize<TaskDocument>(Encoding.UTF8.GetString(bytes).TrimStart('\uFEFF')); }
            catch(ArgumentException ex) { throw new InvalidDataException("JSON读取失败：" + ex.Message, ex); }
            catch(InvalidOperationException ex) { throw new InvalidDataException("JSON读取失败：" + ex.Message, ex); }
            Validate(data);
            data.modules = (data.modules ?? new List<string>())
                .Concat(data.TasksAndChecks().Select(task => task.module))
                .Where(name => name != Unclassified && !String.IsNullOrWhiteSpace(name))
                .Distinct(StringComparer.Ordinal).ToList();
            return new Snapshot { Data = data, Hash = Hash(bytes) };
        }
        // 先保存临时文件，再原子替换，同时保留上一份有效备份。
        void Write(TaskDocument data)
        {
            Validate(data);
            string temp = PathName + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                File.WriteAllText(temp, Serializer().Serialize(data), new UTF8Encoding(false));
                if(File.Exists(PathName)) File.Replace(temp, PathName, PathName + ".bak");
                else File.Move(temp, PathName);
            }
            finally { if(File.Exists(temp)) File.Delete(temp); }
        }
        public void Create(TaskDocument data)
        {
            using(var guard = new FileStream(PathName + ".lock", FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None))
            {
                if(File.Exists(PathName)) throw new IOException("任务文件已存在，禁止覆盖初始化。");
                data.updated_at = Now();
                Write(data);
            }
        }
        Snapshot Change(string expectedHash, Action<TaskDocument> change)
        {
            using(var guard = new FileStream(PathName + ".lock", FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None))
            {
                var snapshot = Load();
                if(snapshot.Hash != expectedHash) throw new ConflictException();
                change(snapshot.Data);
                snapshot.Data.revision++;
                snapshot.Data.updated_at = Now();
                Write(snapshot.Data);
                return Load();
            }
        }
        public static string ValidateProjectName(string name)
        {
            if(String.IsNullOrWhiteSpace(name) || name.Trim().Length > 80)
                throw new ArgumentException("项目名称须为 1 至 80 个字符。");
            return name.Trim();
        }

        public Snapshot Rename(string hash, string name)
        {
            string validated = ValidateProjectName(name);
            return Change(hash, data => data.project_name = validated);
        }

        static string ValidateModuleName(string name)
        {
            name = (name ?? "").Trim();
            if(name.Length == 0 || name.Length > 80 || name.Any(Char.IsControl))
                throw new ArgumentException("模块名称须为 1 至 80 个字符，且不能包含控制字符。");
            if(name == Unclassified) throw new ArgumentException("「未分类」由系统保留。");
            return name;
        }

        static void EnsureUniqueModule(TaskDocument data, string name, string previous)
        {
            if(data.modules.Any(module => module != previous && String.Equals(module, name, StringComparison.OrdinalIgnoreCase)))
                throw new ArgumentException("已存在同名模块。");
        }

        public Snapshot CreateModule(string hash, string name)
        {
            name = ValidateModuleName(name);
            return Change(hash, data => {
                EnsureUniqueModule(data, name, null);
                data.modules.Add(name);
            });
        }

        public Snapshot RenameModule(string hash, string previous, string name)
        {
            return ChangeModule(hash, previous, ValidateModuleName(name));
        }

        public Snapshot DeleteModule(string hash, string name)
        {
            return ChangeModule(hash, name, Unclassified);
        }

        Snapshot ChangeModule(string hash, string previous, string name)
        {
            return Change(hash, data => {
                int index = data.modules.IndexOf(previous);
                if(index < 0) throw new ArgumentException("该模块已不存在，请刷新后重试。");
                EnsureUniqueModule(data, name, previous);
                if(name == Unclassified) data.modules.RemoveAt(index);
                else data.modules[index] = name;
                foreach(var task in data.TasksAndChecks().Where(item => item.module == previous))
                    RecordModuleChange(task, name);
            });
        }

        public Snapshot MoveTask(string hash, string id, string module)
        {
            return Change(hash, data => {
                if(module != Unclassified && !data.modules.Contains(module))
                    throw new ArgumentException("目标模块不存在，请刷新后重试。");
                var task = data.tasks.Single(item => item.id == id);
                foreach(var child in task.subtasks.Where(item => item.module == task.module))
                    RecordModuleChange(child, module);
                RecordModuleChange(task, module);
            });
        }

        static void RecordModuleChange(TaskItem task, string module)
        {
            if(task.module == module) return;
            string at = Now();
            task.history.Add(new TaskChange { at = at, actor = "用户", action = "模块变更", from = task.module, to = module });
            task.module = module;
            task.updated_at = at;
        }

        public Snapshot Add(string hash, string title, string module, string priority, string description, string acceptance, string actor, string[] checklist = null)
        {
            if(String.IsNullOrWhiteSpace(title) || String.IsNullOrWhiteSpace(module) || String.IsNullOrWhiteSpace(acceptance))
                throw new ArgumentException("请填写标题、模块和验收标准。");
            return Change(hash, data => {
                string requestedModule = module.Trim();
                string existingModule = data.modules.FirstOrDefault(name => name == requestedModule)
                    ?? data.modules.FirstOrDefault(name => String.Equals(name, requestedModule, StringComparison.OrdinalIgnoreCase));
                string assignedModule = requestedModule == Unclassified ? Unclassified : existingModule ?? ValidateModuleName(requestedModule);
                var task = new TaskItem { id = "TASK-" + Guid.NewGuid().ToString("N").Substring(0, 10).ToUpperInvariant(),
                    title = title.Trim(), module = assignedModule, priority = priority, description = description,
                    acceptance = acceptance, created_at = Now(), updated_at = Now() };
                task.history.Add(new TaskChange { at = Now(), actor = actor, action = "创建", to = "待做", note = description });
                foreach(string line in checklist ?? new string[0])
                {
                    if(String.IsNullOrWhiteSpace(line)) continue;
                    task.subtasks.Add(new TaskItem {
                        id = task.id + "-" + (task.subtasks.Count + 1), title = line.Trim(),
                        module = task.module, priority = task.priority,
                        created_at = task.created_at, updated_at = task.updated_at
                    });
                }
                if(task.module != Unclassified && !data.modules.Contains(task.module)) data.modules.Add(task.module);
                data.tasks.Add(task);
            });
        }
        // 每次状态或备注变更追加历史，包含重新打开和取消，永不删除旧任务。
        public Snapshot Update(string hash, string id, string status, string notes, string actor, string[] completedSubtasks = null)
        {
            if(!States.Contains(status)) throw new ArgumentException("无效任务状态。");
            if((status == "已完成" || status == "已取消") && String.IsNullOrWhiteSpace(notes))
                throw new ArgumentException("确认完成请填写验收结果；取消请填写原因。");
            return Change(hash, data => {
                var task = data.tasks.Single(t => t.id == id);
                if(completedSubtasks != null)
                {
                    if(completedSubtasks.Any(key => !task.subtasks.Any(t => t.id == key)))
                        throw new ArgumentException("子项编号不存在。");
                    foreach(var child in task.subtasks)
                    {
                        string next = completedSubtasks.Contains(child.id) ? "已完成" : "待做";
                        if(child.status == next) continue;
                        child.history.Add(new TaskChange { at = Now(), actor = actor, action = "子项确认", from = child.status,
                            to = next, note = notes });
                        child.status = next; child.updated_at = Now();
                    }
                }
                if(status == "已完成" && task.subtasks.Any(t => t.status != "已完成"))
                    throw new ArgumentException("请先完成全部子项，再验收整组任务。");
                task.history.Add(new TaskChange { at = Now(), actor = actor, action = "更新", from = task.status,
                    to = status, note = notes });
                task.status = status;
                task.notes = notes;
                task.updated_at = Now();
            });
        }
    }
}
