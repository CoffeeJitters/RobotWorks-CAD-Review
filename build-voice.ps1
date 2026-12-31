# Optional Windows desktop voice helper; no microphone opened when building.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$csc = Join-Path $framework 'csc.exe'
if (-not (Test-Path $csc)) { throw 'Windows .NET Framework C# compiler not found; use Win+H manually.' }
$speech = Join-Path $framework 'WPF\System.Speech.dll'
if (-not (Test-Path $speech)) {
  $speech = Join-Path $framework 'System.Speech.dll'
}
if (-not (Test-Path $speech)) { throw 'System.Speech assembly not found; use Win+H manually.' }
& $csc /nologo /target:exe "/out:$root\VoiceHelper.exe" "/reference:$speech" /reference:System.Web.Extensions.dll "$root\VoiceHelper.cs"
if ($LASTEXITCODE -ne 0) { throw 'Voice helper compilation failed; use Win+H manually.' }

