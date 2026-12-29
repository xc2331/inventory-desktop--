# LifeLog task05 smoke test: launch a dedicated Edge profile, focus it, probe it.
# Usage: powershell -ExecutionPolicy Bypass -File lifelog\browser\tests\smoke.ps1 [-Keep]
param([switch]$Keep)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\harness.ps1"

$root = Resolve-Path (Join-Path $PSScriptRoot '..\..\..')
$profileDir = Join-Path $root '.tmp\edge-task05-profile'
$exe = Join-Path $root 'native\browser-probe\bin\browser-probe.exe'
if (-not (Test-Path $exe)) { throw "not built: $exe" }
New-Item -ItemType Directory -Force -Path $profileDir | Out-Null

$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
if (-not (Test-Path $edge)) { throw 'msedge.exe not found' }

$logsDir = Join-Path $root 'lifelog\tests\logs'
New-Item -ItemType Directory -Force -Path $logsDir | Out-Null
$log = Join-Path $logsDir ('task05-smoke-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.jsonl')
Set-Log $log

Write-Event 'start' @{ exe = $exe; profile = $profileDir }

# snapshot existing browser windows so we can identify the window we just opened
$before = @(Get-BrowserWindows 'msedge' | ForEach-Object { $_.Hwnd })

$proc = Start-Process -FilePath $edge -ArgumentList @("--user-data-dir=`"$profileDir`"", '--no-first-run', '--no-default-browser-check', 'https://example.com/') -PassThru

$target = $null
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 500
  $new = @(Get-BrowserWindows 'msedge' | Where-Object { $before -notcontains $_.Hwnd })
  $new = @($new | Where-Object { $_.Title -ne '' })
  if ($new.Count -gt 0) { $target = $new[0]; break }
}
if (-not $target) { throw 'no new Edge window appeared' }
Write-Event 'window' @{ hwnd = $target.Hwnd; pid = $target.Pid; title = $target.Title }

$ok = Focus-Window $target.Hwnd
$fg = Get-ForegroundInfo
Write-Event 'foreground' @{ requested = $target.Hwnd; focused = $ok; hwnd = $fg.Hwnd; title = $fg.Title }

Write-Host "`n=== --selftest #1 ==="
& $exe --selftest --hwnd $target.Hwnd
Write-Host "`n=== --dump #1 ==="
& $exe --dump --hwnd $target.Hwnd
Start-Sleep -Milliseconds 1200
Write-Host "`n=== --selftest #2 (after 1.2s) ==="
& $exe --selftest --hwnd $target.Hwnd

if (-not $Keep) {
  Get-Process msedge -ErrorAction SilentlyContinue | ForEach-Object {
    $p = $_
    try {
      if ($p.Id -ne $null -and $p.MainWindowTitle -ne $null) { }
    } catch { }
  }
  try { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue } catch { }
}
Write-Event 'done' @{ log = $log }
