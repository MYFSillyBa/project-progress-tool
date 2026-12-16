using System;
using System.IO;
using System.Linq;
using ProgressDesk;

class StoreTests
{
    static void Check(bool condition, string name)
    {
        if(!condition) throw new Exception(name);
        Console.WriteLine("PASS " + name);
    }
    static void Main()
    {
        string dir = Path.Combine(Path.GetTempPath(), "robot-tasks-" + Guid.NewGuid());
        Directory.CreateDirectory(dir);
        try
        {
            var store = new TaskStore(Path.Combine(dir, "tasks.json"));
            store.Create(new TaskDocument());
            var first = store.Load();
            Check(first.Data.tasks.Count == 0 && first.Data.Progress == 0, "empty progress");
            var added = store.Add(first.Hash, "测试电机", "底盘", "P0", "检查方向", "方向与安装一致", "测试员");
            string id = added.Data.tasks[0].id;
            Check(added.Data.tasks[0].history.Count == 1, "creation recorded");
            var done = store.Update(added.Hash, id, "已完成", "空载与带载验证通过", "测试员");
            Check(done.Data.Progress == 100 && done.Data.tasks[0].history.Count == 2, "completion and history");
            bool conflict = false;
            try { store.Update(added.Hash, id, "待做", "旧窗口", "测试员"); }
            catch(ConflictException) { conflict = true; }
            Check(conflict && store.Load().Data.tasks[0].status == "已完成", "stale editor cannot overwrite");
            var reopened = store.Update(done.Hash, id, "待验收", "重新复测", "测试员");
            Check(reopened.Data.Progress == 0 && reopened.Data.tasks[0].history.Count == 3, "reopen keeps completed record");
            var cancelled = store.Update(reopened.Hash, id, "已取消", "方案变化", "测试员");
            Check(cancelled.Data.ActiveCount == 0 && cancelled.Data.tasks.Count == 1, "cancel excluded but retained");
            bool rejected = false;
            try { store.Update(cancelled.Hash, id, "已完成", "", "测试员"); }
            catch(ArgumentException) { rejected = true; }
            Check(rejected, "completion requires acceptance note");
            Check(File.Exists(store.PathName + ".bak"), "previous valid data backed up");
            var invalid = new TaskDocument();
            invalid.tasks.Add(new TaskItem { id = "1", title = "a", module = "底盘", status = "错误", priority = "P0" });
            bool validation = false;
            try { TaskStore.Validate(invalid); } catch(InvalidDataException) { validation = true; }
            Check(validation, "invalid state rejected");
            var group = store.Add(cancelled.Hash, "整车标定", "参数", "P0", "逐项验证", "全部子项完成", "测试员");
            var grouped = group.Data.tasks.Last();
            grouped.subtasks.Add(new TaskItem { id = "SUB-1", title = "零点", module = "底盘", priority = "P0" });
            // 模拟助手新增分组任务文件，再通过正式事务接口逐项确认。
            File.WriteAllText(store.PathName, new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(group.Data));
            var loaded = store.Load();
            bool incomplete = false;
            try { store.Update(loaded.Hash, grouped.id, "已完成", "验收", "测试员"); }
            catch(ArgumentException) { incomplete = true; }
            Check(incomplete, "unfinished child blocks parent completion");
            var childDone = store.Update(loaded.Hash, grouped.id, "进行中", "零点实测通过", "测试员", new[] { "SUB-1" });
            Check(childDone.Data.tasks.Last().subtasks[0].status == "已完成" && childDone.Data.Progress == 0,
                "child progress does not inflate top-level completion");
            var parentDone = store.Update(childDone.Hash, grouped.id, "已完成", "全部验收通过", "测试员", new[] { "SUB-1" });
            Check(parentDone.Data.Progress == 100 && parentDone.Data.tasks.Last().subtasks[0].history.Count == 1,
                "parent counts once and child history retained");
            bool cannotUncheck = false;
            try { store.Update(parentDone.Hash, grouped.id, "已完成", "撤回一项", "测试员", new string[0]); }
            catch(ArgumentException) { cannotUncheck = true; }
            Check(cannotUncheck, "cannot leave completed parent with pending child");
            File.WriteAllText(store.PathName, "{bad json");
            bool broken = false;
            try { store.Load(); } catch(InvalidDataException) { broken = true; }
            Check(broken && File.Exists(store.PathName + ".bak"), "malformed external data is never overwritten");
        }
        finally { Directory.Delete(dir, true); }
    }
}
