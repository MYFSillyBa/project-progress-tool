using System;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

namespace ProgressDesk
{
    class ReleaseUpdate
    {
        public string version;
        public string tag;
        public string notes;
        public bool has_installer;
        public bool force_update;
        internal long InstallerSize;
        internal string InstallerDigest;
        internal bool PreferMirror;

        internal ReleaseManifest ToManifest()
        {
            return new ReleaseManifest {
                tag = tag, size = InstallerSize, sha256 = InstallerDigest.Substring("sha256:".Length),
                notes = notes, force_update = force_update, prefer_mirror = PreferMirror
            };
        }
    }

    class ReleaseManifest
    {
        public string tag { get; set; }
        public long size { get; set; }
        public string sha256 { get; set; }
        public string notes { get; set; }
        public bool force_update { get; set; }
        public bool prefer_mirror { get; set; }
    }

    class UpdateChecker
    {
        const string Repository = "MYFSillyBa/project-progress-tool";
        const string LatestRelease = "https://api.github.com/repos/" + Repository + "/releases/latest";
        const string MirrorRepository = "https://gitee.com/myfsillyb/project-progress-tool";
        const string MirrorManifest = MirrorRepository + "/raw/main/updates/latest.json";
        const string InstallerAsset = "ProgressDesk-Setup.exe";
        const string ForceUpdateMarker = "<!-- progressdesk:force-update -->";
        readonly HttpClient client;
        readonly Version installed;

        class GitHubRelease
        {
            public string tag_name { get; set; }
            public string body { get; set; }
            public bool draft { get; set; }
            public bool prerelease { get; set; }
            public GitHubAsset[] assets { get; set; }
        }

        class GitHubAsset
        {
            public string name { get; set; }
            public string state { get; set; }
            public long size { get; set; }
            public string digest { get; set; }
        }

        public UpdateChecker(Version version) : this(version, new HttpClientHandler { AllowAutoRedirect = false }) {}

        internal UpdateChecker(Version version, HttpMessageHandler handler)
        {
            installed = new Version(version.Major, version.Minor, version.Build);
            client = new HttpClient(handler);
            client.MaxResponseContentBufferSize = 512 * 1024;
            client.DefaultRequestHeaders.UserAgent.ParseAdd("ProgressDesk/" + installed);
        }

        public async Task<ReleaseUpdate> CheckAsync()
        {
            var mirror = await CheckMirrorAsync().ConfigureAwait(false);
            if(mirror != null) return mirror;
            using(var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(8)))
            using(var request = new HttpRequestMessage(HttpMethod.Get, LatestRelease))
            {
                request.Headers.Accept.ParseAdd("application/vnd.github+json");
                using(var response = await client.SendAsync(request, timeout.Token).ConfigureAwait(false))
                {
                    if(response.StatusCode == HttpStatusCode.NotFound) return null;
                    response.EnsureSuccessStatusCode();
                    var body = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
                    var release = new JavaScriptSerializer().Deserialize<GitHubRelease>(body);
                    if(release == null || release.draft || release.prerelease) return null;
                    string tag = release.tag_name ?? "";
                    Version version = NewerVersion(tag);
                    if(version == null) return null;
                    var installer = (release.assets ?? new GitHubAsset[0]).FirstOrDefault(asset =>
                        asset != null && asset.name == InstallerAsset && asset.state == "uploaded" && asset.size > 0 && ValidDigest(asset.digest));
                    var notes = (release.body ?? "").Split('\n');
                    return new ReleaseUpdate {
                        tag = tag, version = version.ToString(3), has_installer = installer != null,
                        notes = String.Join("\n",notes.Where(line => line.Trim() != ForceUpdateMarker)).Trim(),
                        force_update = notes.Any(line => line.Trim() == ForceUpdateMarker),
                        InstallerSize = installer == null ? 0 : installer.size,
                        InstallerDigest = installer == null ? null : installer.digest
                    };
                }
            }
        }

        async Task<ReleaseUpdate> CheckMirrorAsync()
        {
            try
            {
                using(var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3)))
                using(var response = await GetWithRedirects(new Uri(MirrorManifest), HttpCompletionOption.ResponseContentRead, timeout.Token).ConfigureAwait(false))
                {
                    var text = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
                    var manifest = new JavaScriptSerializer().Deserialize<ReleaseManifest>(text);
                    return FromManifest(manifest,true);
                }
            }
            catch (Exception error)
            {
                if(error is HttpRequestException || error is OperationCanceledException || error is IOException ||
                    error is ArgumentException || error is InvalidOperationException) return null;
                throw;
            }
        }

        internal ReleaseUpdate RestorePending(ReleaseManifest manifest)
        {
            return manifest == null ? null : FromManifest(manifest,manifest.prefer_mirror);
        }

        ReleaseUpdate FromManifest(ReleaseManifest manifest, bool preferMirror)
        {
            if(manifest == null) return null;
            Version version = NewerVersion(manifest.tag);
            string digest = "sha256:" + manifest.sha256;
            if(version == null || manifest.size <= 0 || !ValidDigest(digest)) return null;
            return new ReleaseUpdate {
                tag = manifest.tag, version = version.ToString(3), notes = manifest.notes ?? "",
                force_update = manifest.force_update, has_installer = true, InstallerSize = manifest.size,
                InstallerDigest = digest, PreferMirror = preferMirror
            };
        }

        Version NewerVersion(string tag)
        {
            Version version;
            return !String.IsNullOrEmpty(tag) && Regex.IsMatch(tag, @"\A[vV]?[0-9]+\.[0-9]+\.[0-9]+\z") &&
                Version.TryParse(tag.TrimStart('v','V'), out version) && version > installed ? version : null;
        }

        static bool ValidDigest(string digest)
        {
            return digest != null && Regex.IsMatch(digest, @"\Asha256:[a-fA-F0-9]{64}\z");
        }

        public static bool IsVerifiedInstaller(ReleaseUpdate release, string path)
        {
            if(path == null || !ValidDigest(release.InstallerDigest)) return false;
            try
            {
                using(var file = File.OpenRead(path))
                using(var sha256 = SHA256.Create())
                {
                    if(file.Length != release.InstallerSize) return false;
                    return MatchesDigest(release,sha256.ComputeHash(file));
                }
            }
            catch(IOException) { return false; }
            catch(UnauthorizedAccessException) { return false; }
        }

        static bool MatchesDigest(ReleaseUpdate release, byte[] hash)
        {
            string digest = "sha256:" + BitConverter.ToString(hash).Replace("-", "");
            return digest.Equals(release.InstallerDigest, StringComparison.OrdinalIgnoreCase);
        }

        public async Task<string> DownloadAsync(ReleaseUpdate release, string directory, IProgress<long> progress)
        {
            directory = Path.Combine(directory, release.version);
            Directory.CreateDirectory(directory);
            string installer = Path.Combine(directory, InstallerAsset);
            if(await Task.Run(() => IsVerifiedInstaller(release,installer)).ConfigureAwait(false))
            {
                progress.Report(release.InstallerSize);
                return installer;
            }

            string path = "/releases/download/" + Uri.EscapeDataString(release.tag) + "/" + InstallerAsset;
            if(release.PreferMirror)
            {
                try
                {
                    await FetchInstaller(release,new Uri(MirrorRepository + path),installer,progress,TimeSpan.FromSeconds(6)).ConfigureAwait(false);
                    return installer;
                }
                catch(Exception error)
                {
                    if(!(error is HttpRequestException) && !(error is OperationCanceledException) && !(error is IOException)) throw;
                    progress.Report(0);
                }
            }
            await FetchInstaller(release,new Uri("https://github.com/" + Repository + path),installer,progress,TimeSpan.FromSeconds(15)).ConfigureAwait(false);
            return installer;
        }

        async Task FetchInstaller(ReleaseUpdate release, Uri location, string installer, IProgress<long> progress, TimeSpan connectTimeout)
        {
            string temporary = Path.Combine(Path.GetDirectoryName(installer),Guid.NewGuid().ToString("N") + ".part");
            try
            {
                using(var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(3)))
                using(var connect = CancellationTokenSource.CreateLinkedTokenSource(timeout.Token))
                {
                    connect.CancelAfter(connectTimeout);
                    using(var response = await GetWithRedirects(location, HttpCompletionOption.ResponseHeadersRead, connect.Token).ConfigureAwait(false))
                    using(var source = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
                    using(var target = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, true))
                    using(var sha256 = SHA256.Create())
                    {
                        var buffer = new byte[81920];
                        long downloaded = 0;
                        int percent = 0;
                        while(downloaded < release.InstallerSize)
                        {
                            int length = await source.ReadAsync(buffer, 0, (int)Math.Min(buffer.Length, release.InstallerSize - downloaded), timeout.Token).ConfigureAwait(false);
                            if(length == 0) throw new IOException("安装包下载不完整。");
                            sha256.TransformBlock(buffer, 0, length, buffer, 0);
                            await target.WriteAsync(buffer, 0, length, timeout.Token).ConfigureAwait(false);
                            downloaded += length;
                            int next = (int)(downloaded * 100.0 / release.InstallerSize);
                            if(next != percent) { percent = next; progress.Report(downloaded); }
                        }
                        if(await source.ReadAsync(buffer, 0, 1, timeout.Token).ConfigureAwait(false) != 0)
                            throw new IOException("安装包大小与发布记录不符。");
                        sha256.TransformFinalBlock(buffer, 0, 0);
                        if(!MatchesDigest(release,sha256.Hash)) throw new IOException("安装包校验失败。");
                    }
                }
                MarkAsDownloaded(temporary);
                if(File.Exists(installer)) File.Replace(temporary, installer, null);
                else File.Move(temporary, installer);
            }
            finally
            {
                if(File.Exists(temporary)) File.Delete(temporary);
            }
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security,
            uint mode, uint flags, IntPtr template);

        // 通过 Windows 的区域标记保留下载文件的来源信息。
        static void MarkAsDownloaded(string path)
        {
            using(var handle = CreateFile(path + ":Zone.Identifier", 0x40000000, 0, IntPtr.Zero, 2, 0, IntPtr.Zero))
            {
                if(handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
                using(var stream = new FileStream(handle, FileAccess.Write))
                {
                    var bytes = Encoding.ASCII.GetBytes("[ZoneTransfer]\r\nZoneId=3\r\n");
                    stream.Write(bytes, 0, bytes.Length);
                }
            }
        }

        async Task<HttpResponseMessage> GetWithRedirects(Uri location, HttpCompletionOption completion, CancellationToken token)
        {
            for(int redirects = 0; redirects <= 4; redirects++)
            {
                var response = await client.GetAsync(location, completion, token).ConfigureAwait(false);
                if(response.IsSuccessStatusCode) return response;
                using(response)
                {
                    if((int)response.StatusCode < 300 || (int)response.StatusCode >= 400)
                        response.EnsureSuccessStatusCode();
                    var next = response.Headers.Location;
                    if(next == null) throw new IOException("更新跳转地址缺失。");
                    location = new Uri(location, next);
                    if(location.Scheme != Uri.UriSchemeHttps || !location.IsDefaultPort || (
                        location.Host != "github.com" && location.Host != "release-assets.githubusercontent.com" &&
                        location.Host != "objects.githubusercontent.com" && location.Host != "gitee.com" &&
                        location.Host != "foruda.gitee.com" &&
                        !location.Host.EndsWith(".giteeusercontent.com", StringComparison.Ordinal) && location.Host != "giteeusercontent.com"))
                        throw new IOException("更新跳转地址无效。");
                }
            }
            throw new IOException("更新跳转次数过多。");
        }
    }
}
