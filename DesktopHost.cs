using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace ProgressDesk
{
    class DesktopSettings
    {
        public bool light = false;
        public bool auto_refresh = true;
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
        readonly Grid caption = new Grid();
        DesktopSettings settings = new DesktopSettings();
        string lastHash;
        bool ready, closing;

        public DesktopHost(string workspace,bool test,bool uiTest)
        {
            home = workspace; catalog = new ProjectCatalog(home); smoke = test; output = home; inspect = uiTest;
            Title = "进度工作台"; Width = 1480; Height = 940; MinWidth = 1060; MinHeight = 740;
            WindowStartupLocation = WindowStartupLocation.CenterScreen; WindowStyle = WindowStyle.None;
            System.Windows.Shell.WindowChrome.SetWindowChrome(this,new System.Windows.Shell.WindowChrome {
                CaptionHeight = 0, ResizeBorderThickness = new Thickness(6), GlassFrameThickness = new Thickness(0) });
            var root = new Grid(); root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(28) }); root.RowDefinitions.Add(new RowDefinition());
            Content = root; root.Children.Add(caption); caption.Height = 28;
            var label = new TextBlock { Text = "进度工作台", FontSize = 10, Margin = new Thickness(20,0,0,0), VerticalAlignment = VerticalAlignment.Center };
            caption.Children.Add(label);
            caption.MouseLeftButtonDown += (sender,args) => { if(args.ClickCount == 2) WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized; else DragMove(); };
            var controls = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right };
            caption.Children.Add(controls);
            string[] marks = { "—", "□", "×" };
            for(int i = 0; i < 3; i++)
            {
                int action = i;
                var button = new Button { Content = marks[i], Width = 43, Height = 28, BorderThickness = new Thickness(0), Background = Brushes.Transparent, FontSize = 13 };
                button.Click += (sender,args) => { if(action == 0) WindowState = WindowState.Minimized; else if(action == 1) WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized; else Close(); };
                controls.Children.Add(button);
            }
            Grid.SetRow(browser,1); root.Children.Add(browser);
            Loaded += async (sender,args) => { try { await Start(); } catch(Exception error) { Fail(error); } };
            Closing += (sender,args) => { if(!closing && ready) { args.Cancel = true; Send(new { type = "close-request" }); } };
            Closed += (sender,args) => { timer.Stop(); browser.Dispose(); };
            timer.Tick += (sender,args) => Poll();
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
            Theme();
            string cache = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"ProgressDesk","WebView2");
            var options = new CoreWebView2EnvironmentOptions();
            if(inspect) { options.AdditionalBrowserArguments = "--remote-debugging-port=9237"; cache = Path.Combine(home,"webview-cache"); }
            var environment = await CoreWebView2Environment.CreateAsync(null,cache,options);
            await browser.EnsureCoreWebView2Async(environment);
            browser.DefaultBackgroundColor = settings.light ? System.Drawing.Color.FromArgb(242,246,253) : System.Drawing.Color.FromArgb(7,19,33);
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
            var background = (Brush)new BrushConverter().ConvertFromString(settings.light ? "#F2F6FD" : "#071321");
            var foreground = (Brush)new BrushConverter().ConvertFromString(settings.light ? "#526B88" : "#A3BAD5");
            Background = caption.Background = background;
            foreach(var element in caption.Children)
            {
                var text = element as TextBlock; if(text != null) text.Foreground = foreground;
                var buttons = element as StackPanel; if(buttons != null) foreach(Button button in buttons.Children) button.Foreground = foreground;
            }
        }
        void Send(object data) { browser.CoreWebView2.PostWebMessageAsJson(json.Serialize(data)); }
        object State()
        {
            var snapshot = store.Load(); lastHash = snapshot.Hash;
            return new { doc = snapshot.Data, hash = snapshot.Hash, settings = settings, file = store.PathName,
                project_id = activeProject, projects = catalog.List() };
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
            string path = Path.Combine(home,"ui_settings.json");
            using(var guard = new FileStream(path + ".lock", FileMode.OpenOrCreate, FileAccess.Write, FileShare.None))
            {
                string temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
                try
                {
                    File.WriteAllText(temp,json.Serialize(settings));
                    if(File.Exists(path)) File.Replace(temp,path,null);
                    else File.Move(temp,path);
                }
                finally { if(File.Exists(temp)) File.Delete(temp); }
            }
        }

        void RequireActiveProject(Dictionary<string,object> message)
        {
            if(Value(message,"project_id") != activeProject)
                throw new InvalidOperationException("当前项目已切换，请重新打开任务。");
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
                    if(smoke) await Smoke(); return;
                }
                if(op == "closeReady") { closing = true; Close(); return; }
                if(op == "closeTest" && inspect) { Close(); return; }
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
                else if(op == "settings")
                {
                    settings = json.Deserialize<DesktopSettings>(json.Serialize(message["settings"]));
                    settings.active_project_id = activeProject;
                    SaveSettings(); Theme(); ConfigureTimer();
                    Send(new { type = "reply", request = request, state = new { settings = settings } }); return;
                }
                else if(op == "open")
                {
                    string target = Value(message,"target");
                    if(target == "tasks") System.Diagnostics.Process.Start("notepad.exe","\""+store.PathName+"\"");
                    if(target == "folder") System.Diagnostics.Process.Start("explorer.exe","\""+Path.GetDirectoryName(store.PathName)+"\"");
                }
                else if(op == "copyPath") Clipboard.SetText(store.PathName);
                else throw new ArgumentException("未知操作。");
                bool hasState = op == "update" || op == "add" || op == "createProject" || op == "switchProject" || op == "renameProject";
                Send(new { type = "reply", request = request, state = hasState ? State() : null });
            }
            catch(Exception error) { if(String.IsNullOrEmpty(request)) Send(new { type = "error", error = error.Message }); else Send(new { type = "reply", request = request, error = error.Message }); }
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
            await Task.Delay(600); Directory.CreateDirectory(output);
            await Shot("preview-startup.png");
            for(int i = 0; i < 50; i++) {
                if(await browser.CoreWebView2.ExecuteScriptAsync("document.getElementById('startup-splash').hidden") == "true") break;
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
            var app = new Application(); bool inspect = args.Contains("--ui-test");
            string tempRoot = Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            if(inspect && !workspace.StartsWith(tempRoot,StringComparison.OrdinalIgnoreCase)) return 2;
            return app.Run(new DesktopHost(workspace,args.Contains("--smoke-test"),inspect));
        }
    }
}
