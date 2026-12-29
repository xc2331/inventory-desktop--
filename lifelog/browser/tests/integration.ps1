# LifeLog task05 integration test: real JS collector -> browser-probe.exe -> real Edge window
# Launches a dedicated Edge instance, then runs tests\integration.js against that window.
# ASCII only (PS5 mis-parses BOM-less UTF-8).
$ErrorActionPreference = 'Continue'
. "$PSScriptRoot\harness.ps1"

$root = Resolve-Path (Join-Path $PSScriptRoot '..\..\..')
$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
# fresh profile each run: a reused one triggers Edge session restore and breaks navigation
$profileDir = Join-Path $root ".tmp\edge-task05-integration-$stamp"
$logsDir = Join-Path $root 'lifelog\tests\logs'
Get-ChildItem (Join-Path $root '.tmp') -Directory -Filter 'edge-task05-integration*' -ErrorAction SilentlyContinue |
  ForEach-Object { Remove-Item $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }
New-Item -ItemType Directory -Force -Path $profileDir, $logsDir | Out-Null
$log = Join-Path $logsDir "task05-integration-$stamp.jsonl"
Set-Log $log

$pidsBefore = Get-BrowserPids 'msedge'
Start-Process -FilePath $edge -ArgumentList @(
  "--user-data-dir=`"$profileDir`"", '--no-first-run', '--no-default-browser-check',
  '--disable-sync', '--new-window', 'https://example.org/') | Out-Null

$win = $null
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Milliseconds 400
  $nw = @(Get-WindowsOfNewPids $pidsBefore 'msedge')
  if ($nw.Count -gt 0) { $win = $nw[0]; break }
}
if (-not $win) { Write-Event 'abort' @{ reason = 'no-new-edge-instance' }; exit 1 }
$testPids = @(Get-BrowserPids 'msedge' | Where-Object { $pidsBefore -notcontains $_ })
Write-Event 'instance' @{ hwnd = $win.Hwnd; pid = $win.Pid; pids = $testPids }

for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 400
  if (([LLWin]::Title([IntPtr]$win.Hwnd)) -match 'Example|example') { break }
}
$title = [LLWin]::Title([IntPtr]$win.Hwnd)
Write-Event 'loaded' @{ title = $title }

$env:LL_HWND = "$($win.Hwnd)"
$env:LL_PID = "$($win.Pid)"
$env:LL_TITLE = $title
$env:LL_EXE = $edge

$out = & node (Join-Path $PSScriptRoot 'integration.js') 2>&1
$code = $LASTEXITCODE
foreach ($line in @($out)) {
  if ("$line" -match '^\s*\{') { Add-Content -Path $log -Value "$line" -Encoding UTF8 }
  Write-Host "$line"
}
Write-Event 'node-exit' @{ code = $code }

foreach ($tp in $testPids) { try { Stop-Process -Id $tp -Force -ErrorAction SilentlyContinue } catch { } }
Start-Sleep -Milliseconds 800
Remove-Item $profileDir -Recurse -Force -ErrorAction SilentlyContinue
Write-Event 'cleanup' @{ killed = $testPids; profileRemoved = $true }
Write-Host "`nLOG: $log"
exit $code
