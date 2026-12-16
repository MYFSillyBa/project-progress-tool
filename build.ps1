param([switch]$TestStore)
$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    New-Item -ItemType Directory -Path bin -Force | Out-Null
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    if($TestStore) {
        & $compiler /nologo /utf8output /codepage:65001 /target:exe /out:bin/StoreTests.exe /r:System.Web.Extensions.dll TaskStore.cs StoreTests.cs
        if($LASTEXITCODE -ne 0) { throw 'Store tests compile failed' }
        & ./bin/StoreTests.exe
        if($LASTEXITCODE -ne 0) { throw 'Store tests failed' }
    }
    & ./build_web.ps1
    & $compiler /nologo /utf8output /codepage:65001 /target:exe /out:bin/TaskCli.exe /r:System.Web.Extensions.dll TaskStore.cs ProjectCatalog.cs TaskCli.cs
    if($LASTEXITCODE -ne 0) { throw 'Task CLI build failed' }
} finally { Pop-Location }
