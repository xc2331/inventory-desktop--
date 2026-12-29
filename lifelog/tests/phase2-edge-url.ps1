param(
  [int]$Seconds = 120,
  [int]$TickSec = 10,
  [int]$MaxProbe = 3
)

# Phase2: packaged Edge URL diagnostic (diagnose only, no source change)
$ErrorActionPreference = 'Continue'
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$exe = Join-Path $root 'release-04b\win-unpacked\Family Inventory.exe'
$ud = Join-Path $root 'lifelog\tests\logs\userdata-04b-phase2'
$tl = Join-Path $root 'lifelog\tests\logs\phase2-timeline.txt'
$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

function W($msg) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $msg
  Write-Host $line
  Add-Content -Path $tl -Value $line -Encoding UTF8
}

if (Test-Path $tl) { Remove-Item $tl -Force }
if (Test-Path $ud) { Remove-Item $ud -Recurse -Force -ErrorAction SilentlyContinue }
# 独立 userData 默认不开启浏览器采集，必须先写 settings.json
New-Item -ItemType Directory -Force -Path $ud | Out-Null
Set-Content -Path (Join-Path $ud 'settings.json') -Value '{"lifelogBrowserUrl":true}' -Encoding UTF8
W "prepared settings.json (lifelogBrowserUrl=true)"

$probe = @(Get-Process browser-probe -ErrorAction SilentlyContinue)
$apps = @(Get-Process -Name 'Family Inventory' -ErrorAction SilentlyContinue)
W "precheck probe=$($probe.Count) appProcs=$($apps.Count) exeExists=$(Test-Path $exe)"
if ($probe.Count -gt 0 -or $apps.Count -gt 0) { W 'ABORT: leftover processes, manual check needed'; exit 2 }

$env:LIFELOG_SAMPLE_LOG = '1'
$env:LIFELOG_IDLE_THRESHOLD = '180'
$outLog = Join-Path $root "lifelog\tests\logs\phase2-$stamp-app.log"
$errLog = Join-Path $root "lifelog\tests\logs\phase2-$stamp-app.err.log"

W "start app userData=$ud"
$app = Start-Process -FilePath $exe -ArgumentList "--user-data-dir=$ud", '--disable-gpu' -PassThru `
  -RedirectStandardOutput $outLog -RedirectStandardError $errLog
W "app pid=$($app.Id) log=$outLog"

$db = Join-Path $ud 'inventory.db'
$t0 = Get-Date
while (-not (Test-Path $db) -and ((Get-Date) - $t0).TotalSeconds -lt 25) { Start-Sleep -Milliseconds 500 }
W "db ready=$(Test-Path $db) after=$([int]((Get-Date) - $t0).TotalSeconds)s"

# OPEN NEW WINDOWS ONLY. Never touch existing Edge windows or tabs.
$urls = @('https://example.com/', 'https://www.bing.com/', 'https://example.org/')
foreach ($u in $urls) {
  Start-Process -FilePath $edge -ArgumentList '--new-window', $u | Out-Null
  W "edge new-window $u"
  Start-Sleep -Seconds 5
}

$aborted = $false
$ticks = [math]::Floor($Seconds / $TickSec)
for ($i = 1; $i -le $ticks; $i++) {
  Start-Sleep -Seconds $TickSec
  $p = @(Get-Process browser-probe -ErrorAction SilentlyContinue)
  $mem = 0
  if ($p.Count -gt 0) { $mem = [math]::Round(($p | Measure-Object WorkingSet64 -Sum).Sum / 1MB, 1) }
  $appAlive = -not $app.HasExited
  W "tick t+$($i * $TickSec)s probe=$($p.Count) probeMem=${mem}MB appAlive=$appAlive"
  if ($p.Count -gt $MaxProbe) {
    W "ABORT: probe=$($p.Count) > $MaxProbe, stop test and keep evidence"
    $p | ForEach-Object { W "  probe pid=$($_.Id) start=$($_.StartTime) mem=$([math]::Round($_.WorkingSet64 / 1MB, 1))MB" }
    $aborted = $true
    break
  }
}

W 'graceful quit: CloseMainWindow'
try { $app.CloseMainWindow() | Out-Null } catch { W "close error: $($_.Exception.Message)" }
$waited = 0
while (-not $app.HasExited -and $waited -lt 8) { Start-Sleep -Milliseconds 500; $waited += 0.5 }
W "quit exited=$($app.HasExited) waited=${waited}s"
Start-Sleep -Seconds 2
$pLeft = @(Get-Process browser-probe -ErrorAction SilentlyContinue)
$wLeft = @(Get-Process win-event -ErrorAction SilentlyContinue)
$aLeft = @(Get-Process -Name 'Family Inventory' -ErrorAction SilentlyContinue)
W "after quit: probe=$($pLeft.Count) win-event=$($wLeft.Count) appProcs=$($aLeft.Count)"

W "DB=$db aborted=$aborted"
W "appLog=$outLog"
W "errLog=$errLog"
exit 0
