# Build LifeLog browser-probe helper (MSVC, static CRT, UI Automation client)
# Usage: powershell -ExecutionPolicy Bypass -File native\browser-probe\build.ps1
# Output: native\browser-probe\bin\browser-probe.exe
$ErrorActionPreference = 'Stop'

$self = $PSCommandPath
if (-not $self) { $self = $MyInvocation.MyCommand.Path }
if (-not $self) { $self = Join-Path (Get-Location).Path 'native\browser-probe\build.ps1' }
$proj = Split-Path -Parent $self
$src = Join-Path $proj 'src\main.cpp'
$binDir = Join-Path $proj 'bin'
$out = Join-Path $binDir 'browser-probe.exe'

if (-not (Test-Path $src)) { throw "source not found: $src" }
New-Item -ItemType Directory -Force -Path $binDir | Out-Null

$vcvars = $null
$candidates = @(
  'C:\Program Files (x86)\Microsoft Visual Studio\18\BuildTools\VC\Auxiliary\Build\vcvars64.bat',
  'C:\Program Files\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat',
  'C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat'
)
foreach ($c in $candidates) { if (Test-Path $c) { $vcvars = $c; break } }
if (-not $vcvars) {
  $vswhere = 'C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe'
  if (Test-Path $vswhere) {
    $inst = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if ($inst) {
      $p = Join-Path $inst.Trim() 'VC\Auxiliary\Build\vcvars64.bat'
      if (Test-Path $p) { $vcvars = $p }
    }
  }
}
if (-not $vcvars) { throw 'vcvars64.bat not found; install Visual Studio C++ build tools first' }

Write-Host "vcvars: $vcvars"
$args2 = '/nologo /std:c++17 /EHsc /O2 /MT /W3 /utf-8 "{0}" /Fo:"{1}\\" /link /SUBSYSTEM:CONSOLE /OUT:"{2}" user32.lib ole32.lib oleaut32.lib uiautomationcore.lib oleacc.lib advapi32.lib' -f $src, $binDir, $out
Push-Location $proj
try {
  & cmd.exe /c ('"{0}" >nul && cl {1}' -f $vcvars, $args2)
  if ($LASTEXITCODE -ne 0) { throw "compile failed, exit $LASTEXITCODE" }
} finally {
  Pop-Location
}
Get-ChildItem $binDir -Filter '*.obj' -ErrorAction SilentlyContinue | Remove-Item -Force
if (-not (Test-Path $out)) { throw "not produced: $out" }

# IMPORTANT: the project folder carries a Low mandatory integrity label, so the exe inherits it
# and runs at Low IL. A Low-IL process cannot read UIA data from a Medium-IL browser (UIPI),
# which looks like "only Intermediate D3D Window is visible". Always lift the artifact to Medium.
& icacls.exe $out /setintegritylevel Medium | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Host "WARN: icacls /setintegritylevel failed - probe may run at Low integrity" }

$size = [math]::Round((Get-Item $out).Length / 1KB, 1)
Write-Host "built: $out ($size KB)"
