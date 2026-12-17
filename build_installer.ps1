param([string]$Makensis, [switch]$QaBuild)
$ErrorActionPreference = 'Stop'

if (!$Makensis) {
    $Makensis = Join-Path $PSScriptRoot 'deps/nsis/nsis-3.11/makensis.exe'
    if (!(Test-Path -LiteralPath $Makensis)) {
        $existing = Get-Command makensis.exe -ErrorAction SilentlyContinue
        if ($existing) {
            $Makensis = $existing.Source
        } else {
            $archive = Join-Path ([IO.Path]::GetTempPath()) ('ProgressDesk-nsis-' + [guid]::NewGuid().ToString('N') + '.zip')
            try {
                Invoke-WebRequest -UseBasicParsing -Uri 'https://downloads.sourceforge.net/project/nsis/NSIS%203/3.11/nsis-3.11.zip' -OutFile $archive
                $sha256 = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash
                if ($sha256 -ne 'C7D27F780DDB6CFFB4730138CD1591E841F4B7EDB155856901CDF5F214394FA1') {
                    throw 'The NSIS archive did not match the expected SHA-256.'
                }
                Expand-Archive -LiteralPath $archive -DestinationPath (Join-Path $PSScriptRoot 'deps/nsis') -Force
            } finally {
                if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive }
            }
        }
    }
}
if (!(Test-Path -LiteralPath $Makensis -PathType Leaf)) { throw "Missing NSIS compiler: $Makensis" }
$Makensis = (Resolve-Path -LiteralPath $Makensis).ProviderPath

$webview = Join-Path $PSScriptRoot 'deps/MicrosoftEdgeWebview2Setup.exe'
if (!(Test-Path -LiteralPath $webview)) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $webview) -Force | Out-Null
    Invoke-WebRequest -UseBasicParsing -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $webview
}
$signature = Get-AuthenticodeSignature -LiteralPath $webview
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(?:^|, )O=Microsoft Corporation(?:,|$)') {
    throw 'The WebView2 bootstrapper must have a valid Microsoft signature.'
}

& (Join-Path $PSScriptRoot 'build_web.ps1') -OutputFolder dist -ExeName '进度工作台.exe'
$appBinary = Join-Path $PSScriptRoot 'dist/进度工作台.exe'
$appVersion = [version]([Diagnostics.FileVersionInfo]::GetVersionInfo($appBinary).FileVersion)
$compilerArgs = @('/V2', '/WX', "/DPRODUCT_VERSION=$($appVersion.ToString(3))", "/DPRODUCT_VERSION_FULL=$appVersion")
if ($QaBuild) {
    New-Item -ItemType Directory -Path (Join-Path $PSScriptRoot 'bin') -Force | Out-Null
    $compilerArgs += '/DQA_BUILD'
}
Push-Location $PSScriptRoot
try {
    & $Makensis @compilerArgs ProgressDesk.nsi
    if ($LASTEXITCODE -ne 0) { throw 'NSIS compilation failed.' }
    if ($QaBuild) {
        Get-Item -LiteralPath 'bin/ProgressDesk-InstallerQA.exe'
    } else {
        Get-Item -LiteralPath 'dist/进度工作台-安装包.exe'
    }
} finally {
    Pop-Location
}
