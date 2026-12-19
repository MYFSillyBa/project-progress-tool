param([string]$OutputFolder = 'bin', [string]$ExeName = 'ProgressDesk.exe')
$ErrorActionPreference = 'Stop'
$sdk = Join-Path $PSScriptRoot 'deps/webview2'
$version = '1.0.4314.35'
if(!(Test-Path -LiteralPath (Join-Path $sdk 'lib/net462/Microsoft.Web.WebView2.Wpf.dll'))) {
    $archive = Join-Path $env:TEMP "progressdesk-webview2-$version.zip"
    Invoke-WebRequest -Uri "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg" -OutFile $archive
    Expand-Archive -LiteralPath $archive -DestinationPath $sdk -Force
}
$target = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot $OutputFolder))
if(!$target.StartsWith([IO.Path]::GetFullPath($PSScriptRoot) + [IO.Path]::DirectorySeparatorChar)) { throw 'Output must stay inside the ProgressDesk project.' }
New-Item -ItemType Directory -Path $target -Force | Out-Null
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$wpf = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/WPF'
Push-Location $PSScriptRoot
try {
    & $compiler /nologo /utf8output /codepage:65001 /target:winexe /platform:x64 /main:ProgressDesk.DesktopProgram "/out:$target/$ExeName" /win32icon:App.ico "/r:$wpf/PresentationFramework.dll" "/r:$wpf/PresentationCore.dll" "/r:$wpf/WindowsBase.dll" /r:System.Xaml.dll /r:System.Web.Extensions.dll /r:System.Net.Http.dll /r:System.Drawing.dll "/r:$sdk/lib/net462/Microsoft.Web.WebView2.Core.dll" "/r:$sdk/lib/net462/Microsoft.Web.WebView2.Wpf.dll" /resource:ui/index.html,ProgressDesk.Web.index.html /resource:ui/app.css,ProgressDesk.Web.app.css /resource:ui/app.js,ProgressDesk.Web.app.js /resource:ReleaseNotes.md,ProgressDesk.Web.release-notes.md TaskStore.cs ProjectCatalog.cs DesktopHost.cs UpdateChecker.cs AssemblyInfo.cs
    if($LASTEXITCODE -ne 0) { throw 'Web desktop build failed.' }
    foreach($library in 'Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.Wpf.dll') {
        $source = Join-Path $sdk "lib/net462/$library"
        $destination = Join-Path $target $library
        if(!(Test-Path -LiteralPath $destination) -or (Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $destination).Hash) {
            Copy-Item -LiteralPath $source -Destination $destination -Force
        }
    }
    $source = Join-Path $sdk 'runtimes/win-x64/native/WebView2Loader.dll'
    $destination = Join-Path $target 'WebView2Loader.dll'
    if(!(Test-Path -LiteralPath $destination) -or (Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $destination).Hash) {
        Copy-Item -LiteralPath $source -Destination $destination -Force
    }
    Copy-Item -LiteralPath (Join-Path $sdk 'LICENSE.txt') -Destination (Join-Path $target 'WebView2-LICENSE.txt') -Force
    Copy-Item -LiteralPath (Join-Path $sdk 'NOTICE.txt') -Destination (Join-Path $target 'WebView2-NOTICE.txt') -Force
    Write-Output (Join-Path $target $ExeName)
} finally { Pop-Location }
