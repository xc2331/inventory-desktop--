# Build the .NET UIA test/sidecar with the in-box C# compiler (no PowerShell runtime dependency).
# ASCII only.
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$wpf = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\WPF'
$bin = Join-Path $here 'bin'
if (-not (Test-Path $bin)) { New-Item -ItemType Directory -Force -Path $bin | Out-Null }

$refs = @(
  (Join-Path $wpf 'UIAutomationClient.dll'),
  (Join-Path $wpf 'UIAutomationTypes.dll')
)
foreach ($r in $refs) { if (-not (Test-Path $r)) { throw "missing reference: $r" } }

$srcs = Get-ChildItem -Path $here -Filter *.cs | ForEach-Object { $_.FullName }
$args = @('/nologo', '/optimize+', '/platform:x64', ('/out:' + (Join-Path $bin 'uia-test.exe')))
$args += ('/win32manifest:' + (Join-Path $here 'uia-test.manifest'))
foreach ($r in $refs) { $args += ('/r:' + $r) }
$args += $srcs
& $csc $args
if ($LASTEXITCODE -ne 0) { throw "csc failed: $LASTEXITCODE" }
Write-Host ("built " + (Join-Path $bin 'uia-test.exe'))
