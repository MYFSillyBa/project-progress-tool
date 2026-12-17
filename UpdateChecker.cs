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
        public bool has_installer;
        internal long InstallerSize;
        internal string InstallerDigest;
    }

    class UpdateChecker
    {
        const string Repository = "MYFSillyBa/project-progress-tool";
        const string LatestRelease = "https://api.github.com/repos/" + Repository + "/releases/latest";
        const string InstallerAsset = "ProgressDesk-Setup.exe";
        readonly HttpClient client;
        readonly Version installed;

        class GitHubRelease
        {
            public string tag_name { get; set; }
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
                    Version version;
                    if(!Regex.IsMatch(tag, @"\A[vV]?[0-9]+\.[0-9]+\.[0-9]+\z") ||
                        !Version.TryParse(tag.TrimStart('v','V'), out version) || version <= installed)
                        return null;
                    var installer = (release.assets ?? new GitHubAsset[0]).FirstOrDefault(asset =>
                        asset != null && asset.name == InstallerAsset && asset.state == "uploaded" && asset.size > 0);
                    return new ReleaseUpdate {
                        tag = tag, version = version.ToString(3), has_installer = installer != null,
                        InstallerSize = installer == null ? 0 : installer.size,
                        InstallerDigest = installer == null ? null : installer.digest
                    };
                }
            }
        }

        public async Task<string> DownloadAsync(ReleaseUpdate release, string directory, IProgress<int> progress)
        {
            directory = Path.Combine(directory, release.version);
            Directory.CreateDirectory(directory);
            string installer = Path.Combine(directory, InstallerAsset);
            string temporary = Path.Combine(directory, Guid.NewGuid().ToString("N") + ".part");
            var location = new Uri("https://github.com/" + Repository + "/releases/download/" + Uri.EscapeDataString(release.tag) + "/" + InstallerAsset);

            try
            {
                using(var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(3)))
                using(var response = await GetInstaller(location, timeout.Token).ConfigureAwait(false))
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
                        if(next != percent) { percent = next; progress.Report(percent); }
                    }
                    if(await source.ReadAsync(buffer, 0, 1, timeout.Token).ConfigureAwait(false) != 0)
                        throw new IOException("安装包大小与发布记录不符。");
                    sha256.TransformFinalBlock(buffer, 0, 0);
                    string digest = "sha256:" + BitConverter.ToString(sha256.Hash).Replace("-", "");
                    if(!String.IsNullOrEmpty(release.InstallerDigest) && !digest.Equals(release.InstallerDigest, StringComparison.OrdinalIgnoreCase))
                        throw new IOException("安装包校验失败。");
                }
                MarkAsDownloaded(temporary);
                if(File.Exists(installer)) File.Replace(temporary, installer, null);
                else File.Move(temporary, installer);
                return installer;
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

        async Task<HttpResponseMessage> GetInstaller(Uri location, CancellationToken token)
        {
            for(int redirects = 0; redirects <= 4; redirects++)
            {
                var response = await client.GetAsync(location, HttpCompletionOption.ResponseHeadersRead, token).ConfigureAwait(false);
                if(response.IsSuccessStatusCode) return response;
                using(response)
                {
                    if((int)response.StatusCode < 300 || (int)response.StatusCode >= 400)
                        response.EnsureSuccessStatusCode();
                    var next = response.Headers.Location;
                    if(next == null) throw new IOException("安装包下载地址缺失。");
                    location = new Uri(location, next);
                    if(location.Scheme != Uri.UriSchemeHttps || !location.IsDefaultPort || (
                        location.Host != "github.com" && location.Host != "release-assets.githubusercontent.com" &&
                        location.Host != "objects.githubusercontent.com"))
                        throw new IOException("安装包下载地址无效。");
                }
            }
            throw new IOException("安装包下载跳转太多。");
        }
    }
}
