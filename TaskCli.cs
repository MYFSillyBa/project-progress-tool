using System;
using System.IO;
using System.Linq;
using ProgressDesk;

// 助手更新入口：与界面共用校验、历史和原子保存，不直接覆盖JSON。
class TaskCli
{
    static string Value(string[] args, string flag, string fallback = "")
    {
        int at = Array.IndexOf(args, flag);
        return at >= 0 && at + 1 < args.Length ? args[at + 1] : fallback;
    }
    static int Main(string[] args)
    {
        try
        {
            var catalog = new ProjectCatalog(Path.GetFullPath(Value(args, "--workspace", ProjectCatalog.DefaultWorkspace())));
            if(args.Contains("--projects"))
            {
                foreach(var project in catalog.List()) Console.WriteLine(project.id + " | " + project.name);
                return 0;
            }
            if(args.Contains("--create"))
            {
                Console.WriteLine(catalog.Create(Value(args, "--create")));
                return 0;
            }
            var store = catalog.Store(Value(args, "--project", ProjectCatalog.DefaultId));
            var current = store.Load();
            if(args.Contains("--add"))
            {
                string[] checklist = Value(args, "--checklist").Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
                var added = store.Add(current.Hash, Value(args, "--add"), Value(args, "--module", "通用"), Value(args, "--priority", "P1"),
                    Value(args, "--description"), Value(args, "--acceptance"), Value(args, "--actor", "助手"), checklist);
                Console.WriteLine(added.Data.tasks.Last().id); return 0;
            }
            if(args.Contains("--set"))
            {
                string id = Value(args, "--set");
                string[] children = args.Contains("--children") ? Value(args, "--children").Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries) : null;
                store.Update(current.Hash, id, Value(args, "--status"), Value(args, "--note"), Value(args, "--actor", "助手"), children);
                Console.WriteLine("已更新 " + id); return 0;
            }
            foreach(var task in current.Data.tasks)
            {
                Console.WriteLine(task.id + " | " + task.status + " | " + task.priority + " | " + task.module + " | " + task.title);
                foreach(var child in task.subtasks) Console.WriteLine("  " + child.id + " | " + child.status + " | " + child.title);
            }
            return 0;
        }
        catch(Exception ex) { Console.Error.WriteLine(ex.Message); return 1; }
    }
}
