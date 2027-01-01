param([string]$SdkRoot)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$cache = Join-Path $root '.desktop-sdk'
if (-not $SdkRoot) {
    $SdkRoot = Join-Path $cache 'sdk'
    if (-not (Test-Path (Join-Path $SdkRoot 'lib\net462\Microsoft.Web.WebView2.Core.dll'))) {
        New-Item -ItemType Directory -Path $cache -Force | Out-Null
        $zip = Join-Path $cache 'webview2-sdk.zip'
        # Fetch the pinned, official Microsoft SDK package only when requested to build.
        Invoke-WebRequest -UseBasicParsing -Uri 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.2903.40/microsoft.web.webview2.1.0.2903.40.nupkg' -OutFile $zip
        Expand-Archive -LiteralPath $zip -DestinationPath $SdkRoot -Force
    }
}
$libs = Join-Path $SdkRoot 'lib\net462'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw '64-bit .NET Framework C# compiler not found.' }
$out = Join-Path $root 'RobotWorks.exe'
& $csc /nologo /target:winexe /platform:x64 /reference:System.Windows.Forms.dll /reference:System.Drawing.dll "/reference:$libs\Microsoft.Web.WebView2.Core.dll" "/reference:$libs\Microsoft.Web.WebView2.WinForms.dll" "/win32icon:$root\RobotWorks.ico" "/out:$out" "$root\NativeDesktopHost.cs"
if ($LASTEXITCODE -ne 0) { throw 'Desktop host compilation failed.' }
Copy-Item -LiteralPath (Join-Path $libs 'Microsoft.Web.WebView2.Core.dll') -Destination $root -Force
Copy-Item -LiteralPath (Join-Path $libs 'Microsoft.Web.WebView2.WinForms.dll') -Destination $root -Force
Copy-Item -LiteralPath (Join-Path $SdkRoot 'runtimes\win-x64\native\WebView2Loader.dll') -Destination $root -Force
Write-Output 'Built RobotWorks.exe. Set ROBOTWORKS_PYTHON to your Python 3.12 environment, generate/import a local model, then open RobotWorks.exe. The native Windows WebView2 runtime must be installed.'
