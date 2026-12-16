using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace ProgressDesk
{
    public class ProjectInfo
    {
        public string id;
        public string name;
    }

    public class ProjectCatalog
    {
        public const string DefaultId = "default";
        readonly string projects;

        public ProjectCatalog(string workspace)
        {
            projects = Path.Combine(workspace, "projects");
            Directory.CreateDirectory(projects);
            var initial = Store(DefaultId);
            if(File.Exists(initial.PathName)) return;
            Directory.CreateDirectory(Path.GetDirectoryName(initial.PathName));
            try { initial.Create(new TaskDocument { project_name = "我的项目" }); }
            catch(IOException) { if(!File.Exists(initial.PathName)) throw; }
        }

        public static string DefaultWorkspace()
        {
            string directory = AppDomain.CurrentDomain.BaseDirectory;
            if (File.Exists(Path.Combine(directory, "ProgressDesk.installed")))
                return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "ProgressDesk", "Data");

            var parent = Directory.GetParent(directory.TrimEnd(Path.DirectorySeparatorChar));
            string home = parent != null && File.Exists(Path.Combine(parent.FullName, "ProgressDesk.csproj"))
                ? parent.FullName : directory;
            return Path.Combine(home, "data");
        }

        static bool IsId(string id)
        {
            Guid parsed;
            return id == DefaultId || Guid.TryParseExact(id, "N", out parsed);
        }

        public TaskStore Store(string id)
        {
            if(!IsId(id)) throw new ArgumentException("无效的项目编号。");
            return new TaskStore(Path.Combine(projects, id, "project_tasks.json"));
        }

        public string OpenInitial(string id)
        {
            return IsId(id) && File.Exists(Store(id).PathName) ? id : DefaultId;
        }

        public string Create(string name)
        {
            name = TaskStore.ValidateProjectName(name);
            string id = Guid.NewGuid().ToString("N");
            TaskStore store = Store(id);
            Directory.CreateDirectory(Path.GetDirectoryName(store.PathName));
            store.Create(new TaskDocument { project_name = name });
            return id;
        }

        public ProjectInfo[] List()
        {
            var result = new List<ProjectInfo>();
            foreach(string directory in Directory.EnumerateDirectories(projects))
            {
                string id = Path.GetFileName(directory);
                if(!IsId(id)) continue;
                TaskStore store = Store(id);
                if(!File.Exists(store.PathName)) continue;
                try
                {
                    result.Add(new ProjectInfo { id = id, name = store.Load().Data.project_name });
                }
                catch(Exception error)
                {
                    if(!(error is IOException) && !(error is InvalidDataException) && !(error is UnauthorizedAccessException))
                        throw;
                    result.Add(new ProjectInfo { id = id, name = "无法读取的项目 · " + id.Substring(0, 6) });
                }
            }
            return result.OrderBy(item => item.name, StringComparer.CurrentCulture).ThenBy(item => item.id).ToArray();
        }
    }
}
