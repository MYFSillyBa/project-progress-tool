using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Media;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace ProgressDesk
{
    class DesktopSettings
    {
        public bool light = true;
        public bool auto_refresh = true;
        public bool startup_update = true;
        public double refresh_seconds = 1.5;
        public string layout = "board";
        public string active_project_id = ProjectCatalog.DefaultId;
    }
    class DesktopHost : Window
    {
        readonly WebView2 browser = new WebView2();
        readonly ProjectCatalog catalog;
        TaskStore store;
        string activeProject;
        readonly string home;
        readonly bool smoke;
        readonly bool inspect;
        readonly string output;
        readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 16000000 };
        readonly DispatcherTimer timer = new DispatcherTimer();
        readonly DispatcherTimer updateTimer = new DispatcherTimer { Interval = TimeSpan.FromHours(1) };
        static readonly Version AppVersion = Assembly.GetExecutingAssembly().GetName().Version;
        readonly UpdateChecker updateChecker = new UpdateChecker(AppVersion);
        Task<ReleaseUpdate> updateCheck;
        ReleaseUpdate availableRelease;
        ReleaseUpdate pendingRelease;
        string downloadedInstaller;
        ReleaseUpdate downloadedRelease;
        DesktopSettings settings = new DesktopSettings();
        string lastHash;
        bool ready, closing;

        public DesktopHost(string workspace,bool test,bool uiTest)
        {
            home = workspace; catalog = new ProjectCatalog(home); smoke = test; output = home; inspect = uiTest;
            Title = "进度工作台"; Width = 1200; Height = 820; MinWidth = 820; MinHeight = 600;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            Content = browser;
            Loaded += async (sender,args) => { try { await Start(); } catch(Exception error) { Fail(error); } };
            Closing += (sender,args) => { if(!closing && ready) { args.Cancel = true; Send(new { type = "close-request" }); } };
            Closed += (sender,args) => { timer.Stop(); updateTimer.Stop(); browser.Dispose(); };
            timer.Tick += (sender,args) => Poll();
            updateTimer.Tick += async (sender,args) => await CheckAutomatically();
        }
        static string Resource(string name)
        {
            using(var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("ProgressDesk.Web."+name))
            using(var reader = new StreamReader(stream)) return reader.ReadToEnd();
        }
        async Task Start()
        {
            string preferences = Path.Combine(home,"ui_settings.json");
            if(File.Exists(preferences)) settings = json.Deserialize<DesktopSettings>(File.ReadAllText(preferences)) ?? new DesktopSettings();
            activeProject = catalog.OpenInitial(settings.active_project_id);
            store = catalog.Store(activeProject);
            string cache = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"ProgressDesk","WebView2");
            var options = new CoreWebView2EnvironmentOptions();
            if(inspect) { options.AdditionalBrowserArguments = "--remote-debugging-port=9237"; cache = Path.Combine(home,"webview-cache"); }
            var environment = await CoreWebView2Environment.CreateAsync(null,cache,options);
            await browser.EnsureCoreWebView2Async(environment);
            Theme();
            browser.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
            browser.CoreWebView2.Settings.AreDevToolsEnabled = inspect;
            browser.CoreWebView2.Settings.IsStatusBarEnabled = false;
            browser.CoreWebView2.Settings.IsZoomControlEnabled = false;
            browser.CoreWebView2.NewWindowRequested += (sender,args) => args.Handled = true;
            browser.CoreWebView2.NavigationStarting += (sender,args) => { if(ready) args.Cancel = true; };
            browser.CoreWebView2.WebMessageReceived += Message;
            string html = Resource("index.html").Replace("data-theme=\"light\"",settings.light ? "data-theme=\"light\"" : "data-theme=\"dark\"").Replace("<link rel=\"stylesheet\" href=\"app.css\">","<style>"+Resource("app.css")+"</style>")
                .Replace("<script src=\"app.js\"></script>","<script>"+Resource("app.js")+"</script>");
            browser.NavigateToString(html);
        }
        void Theme()
        {
            var color = settings.light ? Colors.White : Color.FromRgb(32, 33, 36);
            Background = new SolidColorBrush(color);
            browser.DefaultBackgroundColor = System.Drawing.Color.FromArgb(color.R, color.G, color.B);
        }
        void Send(object data) { browser.CoreWebView2.PostWebMessageAsJson(json.Serialize(data)); }
        object State()
        {
            var snapshot = store.Load(); lastHash = snapshot.Hash;
            return new { doc = snapshot.Data, hash = snapshot.Hash, settings = settings, file = store.PathName,
                project_id = activeProject, projects = catalog.List(), unclassified = TaskStore.Unclassified, app_version = AppVersion.ToString(3) };
        }
        string Value(Dictionary<string,object> data,string key,string fallback = "")
        {
            object value; return data.TryGetValue(key,out value) && value != null ? Convert.ToString(value) : fallback;
        }
        void SelectProject(string id)
        {
            var candidate = catalog.Store(id);
            candidate.Load();
            settings.active_project_id = id;
            try { SaveSettings(); }
            catch { settings.active_project_id = activeProject; throw; }
            activeProject = id;
            store = candidate;
        }

        void SaveSettings()
        {
            WriteJsonFile(Path.Combine(home,"ui_settings.json"),settings);
        }

        void WriteJsonFile(string path, object value)
        {
            using(var guard = new FileStream(path + ".lock", FileMode.OpenOrCreate, FileAccess.Write, FileShare.None))
            {
                string temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
                try
                {
                    File.WriteAllText(temp,json.Serialize(value));
                    if(File.Exists(path)) File.Replace(temp,path,null);
                    else File.Move(temp,path);
                }
                finally { if(File.Exists(temp)) File.Delete(temp); }
            }
        }

        string PendingUpdatePath { get { return Path.Combine(home,"pending_update.json"); } }
        string CompletedUpdatePath { get { return Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"ProgressDesk.updated"); } }

        bool HasCompletedUpdate()
        {
            try
            {
                return File.Exists(CompletedUpdatePath) && File.ReadAllText(CompletedUpdatePath).Trim() == AppVersion.ToString();
            }
            catch(IOException) { return false; }
            catch(UnauthorizedAccessException) { return false; }
        }

        void NotifyCompletedUpdate()
        {
            if(HasCompletedUpdate() || Environment.GetCommandLineArgs().Contains("--update-complete"))
                Send(new { type = "update-complete", version = AppVersion.ToString(3), notes = Resource("release-notes.md") });
        }

        ReleaseUpdate LoadPendingUpdate()
        {
            string path = PendingUpdatePath;
            try
            {
                using(var guard = new FileStream(path + ".lock",FileMode.OpenOrCreate,FileAccess.Write,FileShare.None))
                {
                    if(!File.Exists(path)) return null;
                    var manifest = json.Deserialize<ReleaseManifest>(File.ReadAllText(path));
                    var release = updateChecker.RestorePending(manifest);
                    if(release == null) File.Delete(path);
                    return release;
                }
            }
            catch(Exception error)
            {
                if(!(error is IOException) && !(error is UnauthorizedAccessException) &&
                    !(error is ArgumentException) && !(error is InvalidOperationException)) throw;
                Send(new { type = "update-notice", message = "无法读取待更新记录，请重新检查更新。" });
                return null;
            }
        }

        ReleaseUpdate RequireDownloadableRelease(string tag)
        {
            var release = availableRelease != null && availableRelease.tag == tag ? availableRelease : pendingRelease;
            if(release == null || release.tag != tag || !release.has_installer)
                throw new InvalidOperationException("当前版本没有可下载的安装包，请重新检查更新。");
            return release;
        }

        void RequireActiveProject(Dictionary<string,object> message)
        {
            if(Value(message,"project_id") != activeProject)
                throw new InvalidOperationException("当前项目已切换，请重新打开任务。");
        }

        internal static void CreateDesktopShortcut(string desktop, string executable)
        {
            if(String.IsNullOrEmpty(desktop) || !Directory.Exists(desktop))
                throw new InvalidOperationException("无法找到桌面目录。");
            object shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell",true));
            object shortcut = null;
            try
            {
                string path = Path.Combine(desktop,"进度工作台.lnk");
                shortcut = shell.GetType().InvokeMember("CreateShortcut",BindingFlags.InvokeMethod,null,shell,new object[] { path });
                Type type = shortcut.GetType();
                type.InvokeMember("TargetPath",BindingFlags.SetProperty,null,shortcut,new object[] { executable });
                type.InvokeMember("WorkingDirectory",BindingFlags.SetProperty,null,shortcut,new object[] { Path.GetDirectoryName(executable) });
                type.InvokeMember("Description",BindingFlags.SetProperty,null,shortcut,new object[] { "进度工作台" });
                type.InvokeMember("IconLocation",BindingFlags.SetProperty,null,shortcut,new object[] { executable + ",0" });
                type.InvokeMember("Save",BindingFlags.InvokeMethod,null,shortcut,null);
            }
            finally
            {
                if(shortcut != null) Marshal.FinalReleaseComObject(shortcut);
                Marshal.FinalReleaseComObject(shell);
            }
        }

        async Task<ReleaseUpdate> CheckUpdates()
        {
            if(updateCheck == null || updateCheck.IsCompleted) updateCheck = updateChecker.CheckAsync();
            availableRelease = await updateCheck;
            return availableRelease;
        }

        async Task CheckAutomatically()
        {
            ReleaseUpdate release;
            try { release = await CheckUpdates(); }
            catch (Exception) { return; }
            if(!closing && release != null && (settings.startup_update || release.force_update))
                Send(new { type = "update-available", release = release });
        }

        async void Message(object sender,CoreWebView2WebMessageReceivedEventArgs args)
        {
            string request = "";
            try
            {
                var message = json.Deserialize<Dictionary<string,object>>(args.WebMessageAsJson);
                request = Value(message,"request"); string op = Value(message,"op");
                if(op == "ready")
                {
                    ready = true; ConfigureTimer(); Send(new { type = "state", state = State() });
                    bool previousUpdateFailed = Environment.GetCommandLineArgs().Contains("--skip-update-once");
                    if(!previousUpdateFailed) NotifyCompletedUpdate();
                    if(smoke) await Smoke();
                    else if(!inspect)
                    {
                        updateTimer.Start();
                        pendingRelease = LoadPendingUpdate();
                        if(previousUpdateFailed)
                            Send(new { type = "update-failed" });
                        else if(pendingRelease != null)
                        {
                            availableRelease = pendingRelease;
                            Send(new { type = "update-available", release = pendingRelease, scheduled = true });
                        }
                        else await CheckAutomatically();
                    }
                    return;
                }
                if(op == "closeReady") { closing = true; Close(); return; }
                if(op == "closeTest" && inspect) { Close(); return; }
                if(op == "acknowledgeUpdate")
                {
                    if(HasCompletedUpdate()) File.Delete(CompletedUpdatePath);
                    Send(new { type = "reply", request = request });
                    return;
                }
                if(op == "checkUpdates")
                {
                    ReleaseUpdate release;
                    try { release = await CheckUpdates(); }
                    catch (Exception ex)
                    {
                        throw new InvalidOperationException("暂时无法检查更新，请检查网络后重试。",ex);
                    }
                    if(!closing) Send(new { type = "reply", request = request, state = release });
                    return;
                }
                if(op == "scheduleUpdate")
                {
                    var release = RequireDownloadableRelease(Value(message,"tag"));
                    WriteJsonFile(PendingUpdatePath,release.ToManifest());
                    pendingRelease = release;
                    Send(new { type = "reply", request = request });
                    return;
                }
                if(op == "downloadUpdate")
                {
                    var release = RequireDownloadableRelease(Value(message,"tag"));
                    try
                    {
                        string directory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"ProgressDesk","Updates");
                        var progress = new Progress<long>(bytes => {
                            if(!closing) Send(new { type = "update-progress", tag = release.tag, bytes = bytes, total = release.InstallerSize });
                        });
                        downloadedInstaller = await updateChecker.DownloadAsync(release,directory,progress);
                        downloadedRelease = release;
                    }
                    catch(Exception ex)
                    {
                        throw new InvalidOperationException("安装包下载或校验失败，请重试。",ex);
                    }
                    if(!closing) Send(new { type = "reply", request = request });
                    return;
                }
                if(op == "installUpdate")
                {
                    var release = downloadedRelease;
                    string installer = downloadedInstaller;
                    string directory = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar);
                    if(release == null || release.tag != Value(message,"tag") ||
                        !await Task.Run(() => UpdateChecker.IsVerifiedInstaller(release,installer)))
                        throw new InvalidOperationException("安装包校验失败，请重新下载。");
                    if(!File.Exists(Path.Combine(directory,"进度工作台.exe")))
                        throw new InvalidOperationException("当前目录中找不到进度工作台，请使用安装包更新。");

                    int pid = System.Diagnostics.Process.GetCurrentProcess().Id;
                    System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(installer) {
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        Arguments = "/S /UPDATEPID=" + pid + " /WORKSPACE=\"" + home.TrimEnd(Path.DirectorySeparatorChar) + "\" /D=" + directory
                    });
                    Send(new { type = "reply", request = request });
                    return;
                }
                if(op == "load") { Send(new { type = "reply", request = request, state = State() }); return; }
                if(op == "update")
                {
                    RequireActiveProject(message);
                    string[] children = null;
                    if(message.ContainsKey("children") && message["children"] != null)
                        children = ((System.Collections.IEnumerable)message["children"]).Cast<object>().Select(Convert.ToString).ToArray();
                    store.Update(Value(message,"hash"),Value(message,"id"),Value(message,"status"),Value(message,"notes"),"用户手动确认 / 自动记录",children);
                }
                else if(op == "add")
                {
                    RequireActiveProject(message);
                    string[] checklist = Value(message,"checklist").Split(new[] { "\r\n", "\n", "\r" },StringSplitOptions.RemoveEmptyEntries);
                    store.Add(Value(message,"hash"),Value(message,"title"),Value(message,"module"),Value(message,"priority"),
                        Value(message,"description"),Value(message,"acceptance"),"用户新增",checklist);
                }
                else if(op == "createProject") SelectProject(catalog.Create(Value(message,"name")));
                else if(op == "switchProject") SelectProject(Value(message,"project_id"));
                else if(op == "renameProject")
                {
                    RequireActiveProject(message);
                    store.Rename(Value(message,"hash"),Value(message,"name"));
                }
                else if(op == "createModule" || op == "renameModule" || op == "deleteModule" || op == "moveTask")
                {
                    RequireActiveProject(message);
                    string hash = Value(message,"hash");
                    string name = Value(message,"name");
                    switch(op)
                    {
                        case "createModule": store.CreateModule(hash,name); break;
                        case "renameModule": store.RenameModule(hash,Value(message,"previous"),name); break;
                        case "deleteModule": store.DeleteModule(hash,name); break;
                        case "moveTask": store.MoveTask(hash,Value(message,"id"),name); break;
                    }
                    Send(new { type = "reply", request = request, state = State() }); return;
                }
                else if(op == "settings")
                {
                    var previous = settings;
                    settings = json.Deserialize<DesktopSettings>(json.Serialize(message["settings"]));
                    settings.active_project_id = activeProject;
                    try { SaveSettings(); }
                    catch { settings = previous; throw; }
                    Theme(); ConfigureTimer();
                    Send(new { type = "reply", request = request, state = new { settings = settings } }); return;
                }
                else if(op == "open")
                {
                    string target = Value(message,"target");
                    if(target == "tasks") System.Diagnostics.Process.Start("notepad.exe","\""+store.PathName+"\"");
                    else if(target == "folder") System.Diagnostics.Process.Start("explorer.exe","\""+Path.GetDirectoryName(store.PathName)+"\"");
                    else
                    {
                        string address;
                        switch(target)
                        {
                            case "gitee-repository": address = "https://gitee.com/myfsillyb/project-progress-tool"; break;
                            case "gitee-profile": address = "https://gitee.com/myfsillyb"; break;
                            case "github-repository": address = "https://github.com/MYFSillyBa/project-progress-tool"; break;
                            case "github-profile": address = "https://github.com/MYFSillyBa"; break;
                            default: throw new ArgumentException("未知打开目标。");
                        }
                        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(address) { UseShellExecute = true });
                    }
                }
                else if(op == "copyPath") Clipboard.SetText(store.PathName);
                else if(op == "createDesktopShortcut")
                    CreateDesktopShortcut(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),Assembly.GetExecutingAssembly().Location);
                else throw new ArgumentException("未知操作。");
                bool hasState = op == "update" || op == "add" || op == "createProject" || op == "switchProject" || op == "renameProject";
                Send(new { type = "reply", request = request, state = hasState ? State() : null });
            }
            catch(Exception error) { if(closing) return; if(String.IsNullOrEmpty(request)) Send(new { type = "error", error = error.Message }); else Send(new { type = "reply", request = request, error = error.Message }); }
        }
        void ConfigureTimer()
        {
            timer.Stop();
            if(!new[] { 1.5,3.0,5.0 }.Contains(settings.refresh_seconds)) settings.refresh_seconds = 1.5;
            timer.Interval = TimeSpan.FromSeconds(settings.refresh_seconds);
            if(settings.auto_refresh) timer.Start();
        }
        void Poll()
        {
            try { if(store.Load().Hash != lastHash) Send(new { type = "external", state = State() }); }
            catch(Exception error) { Send(new { type = "error", error = error.Message }); }
        }
        async Task Smoke()
        {
            Directory.CreateDirectory(output);
            for(int i = 0; i < 50; i++)
            {
                if(await browser.CoreWebView2.ExecuteScriptAsync("Boolean(window.taskApp && window.taskApp.getSnapshot())") == "true") break;
                await Task.Delay(100);
            }
            await browser.CoreWebView2.ExecuteScriptAsync("document.documentElement.dataset.theme='light'");
            await Task.Delay(150); await Shot("preview-web-light.png");
            await browser.CoreWebView2.ExecuteScriptAsync("document.documentElement.dataset.theme='dark'");
            await Task.Delay(150); await Shot("preview-web-dark.png");
            closing = true; Close(); Application.Current.Shutdown(0);
        }
        async Task Shot(string name)
        {
            using(var file = File.Create(Path.Combine(output,name)))
                await browser.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,file);
        }
        void Fail(Exception error)
        {
            File.WriteAllText(Path.Combine(home,"startup.log"),error.ToString());
            if(!smoke && !inspect) MessageBox.Show(error.Message,"工作台启动失败");
            closing = true; Application.Current.Shutdown(1);
        }
    }
    class DesktopProgram
    {
        [STAThread] static int Main(string[] args)
        {
            int at = Array.IndexOf(args,"--workspace");
            if(at == args.Length - 1 && at >= 0) return 2;
            string workspace = Path.GetFullPath(at >= 0 ? args[at+1] : ProjectCatalog.DefaultWorkspace());
            // 直接使用 csc 构建时仍交由 Windows 选择 TLS 版本。
            AppContext.SetSwitch("Switch.System.Net.DontEnableSchUseStrongCrypto", false);
            AppContext.SetSwitch("Switch.System.Net.DontEnableSystemDefaultTlsVersions", false);
            System.Net.ServicePointManager.SecurityProtocol = System.Net.SecurityProtocolType.SystemDefault;
            var app = new Application(); bool inspect = args.Contains("--ui-test");
            string tempRoot = Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            if(inspect && !workspace.StartsWith(tempRoot,StringComparison.OrdinalIgnoreCase)) return 2;
            return app.Run(new DesktopHost(workspace,args.Contains("--smoke-test"),inspect));
        }
    }
}
