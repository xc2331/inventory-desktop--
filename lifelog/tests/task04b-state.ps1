# Task04-B acceptance: LifeLog activity-state gating on the REAL app.
# Phases: startup -> active->idle (AFK threshold 20s) -> idle->active -> silent soak -> quit -> restart -> quit.
# ASCII-only: PowerShell 5 reads BOM-less UTF-8 .ps1 as ANSI.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File lifelog\tests\task04b-state.ps1 -Mode dev-built -Minutes 10
param(
  [ValidateSet('dev-built', 'packaged')]
  [string]$Mode = 'dev-built',
  [int]$Minutes = 10,
  [string]$Root = '',
  [string]$ExePath = ''
)

$ErrorActionPreference = 'Continue'
if (-not $Root) { $Root = (Get-Location).Path }

$logs = Join-Path $Root 'lifelog\tests\logs'
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$tag = "task04b-$Mode-$stamp"
$logPath = Join-Path $logs "$tag.log"
$summaryPath = Join-Path $logs "$tag.json"
$stateReportPath = Join-Path $logs "$tag-state-db.json"
$userData = Join-Path $logs "userdata-task04b-$Mode"
$appLog = Join-Path $logs "$tag-app.log"
$appErr = Join-Path $logs "$tag-app.err.log"
$appLog2 = Join-Path $logs "$tag-app2.log"
$appErr2 = Join-Path $logs "$tag-app2.err.log"
$electronExe = Join-Path $Root 'node_modules\electron\dist\electron.exe'
$stateHelper = Join-Path $Root 'lifelog\tests\state-db-report.js'

$script:issues = @()
$script:phases = @()
$script:metrics = @()

function W([string]$m) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m
  Write-Host $line
  Add-Content -Path $logPath -Value $line -Encoding UTF8
}
function Issue([string]$m) {
  $script:issues += $m
  W "ISSUE: $m"
}
function Phase([string]$name, [bool]$pass, [string]$detail) {
  $script:phases += [pscustomobject]@{ name = $name; pass = $pass; detail = $detail }
  if ($pass) { W "PHASE PASS  $name  ($detail)" } else { Issue "PHASE FAIL  $name  ($detail)" }
}

function Kill-TestProcs {
  foreach ($n in @('electron', 'win-event', 'browser-probe', 'Family Inventory')) {
    Get-Process -Name $n -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 800
}

function Start-App([string]$outLog, [string]$errLog) {
  $env:LIFELOG_IDLE_THRESHOLD = '20'
  $env:LIFELOG_BROWSER_URL = '1'
  $env:LIFELOG_BROWSER_URL_LOG = '0'
  $env:LIFELOG_SAMPLE_LOG = '1'
  if ($Mode -eq 'dev-built') {
    return Start-Process -FilePath $electronExe `
      -ArgumentList '.', '--no-sandbox', "--user-data-dir=$userData" `
      -WorkingDirectory $Root -PassThru `
      -RedirectStandardOutput $outLog -RedirectStandardError $errLog
  }
  $exe = $ExePath
  if (-not $exe) { $exe = Join-Path $Root 'release-v206\win-unpacked\Family Inventory.exe' }
  if (-not (Test-Path $exe)) { throw "packaged exe not found: $exe" }
  W "packaged exe=$exe"
  return Start-Process -FilePath $exe -ArgumentList '--no-sandbox', "--user-data-dir=$userData" -PassThru `
    -RedirectStandardOutput $outLog -RedirectStandardError $errLog
}

function Get-ProbeProcs { return @(Get-Process browser-probe -ErrorAction SilentlyContinue) }
function Get-WinEventProcs { return @(Get-Process win-event -ErrorAction SilentlyContinue) }
function Get-AppProcs { return @(Get-Process -Name electron, 'Family Inventory' -ErrorAction SilentlyContinue) }

function Wait-ProcsGone([int]$timeoutSec = 12) {
  $deadline = (Get-Date).AddSeconds($timeoutSec)
  while ((Get-Date) -lt $deadline) {
    if ((Get-ProbeProcs).Count -eq 0 -and (Get-WinEventProcs).Count -eq 0 -and (Get-AppProcs).Count -eq 0) { return $true }
    Start-Sleep -Milliseconds 200
  }
  return $false
}

function Find-Db([string]$dir, [int]$timeoutSec = 25) {
  $deadline = (Get-Date).AddSeconds($timeoutSec)
  while ((Get-Date) -lt $deadline) {
    $hit = Get-ChildItem -Path $dir -Recurse -Filter 'inventory.db' -File -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($hit) { return $hit.FullName }
    Start-Sleep -Milliseconds 500
  }
  return $null
}

function Invoke-StateReport([string]$Db, [string]$OutFile) {
  if (-not $Db -or -not (Test-Path $Db)) { return $null }
  $stdoutFile = Join-Path $logs 'state-query.stdout.json'
  $stderrFile = Join-Path $logs 'state-query.stderr.log'
  Remove-Item $stdoutFile, $stderrFile -Force -ErrorAction SilentlyContinue
  $cliArgs = @($stateHelper, '--db', $Db, '--rows', '200')
  if ($OutFile) { $cliArgs += @('--out', $OutFile) }
  $old = $env:ELECTRON_RUN_AS_NODE
  $env:ELECTRON_RUN_AS_NODE = '1'
  try {
    Start-Process -FilePath $electronExe -ArgumentList $cliArgs -NoNewWindow -Wait `
      -RedirectStandardOutput $stdoutFile -RedirectStandardError $stderrFile | Out-Null
  } finally {
    if ($null -eq $old) { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
    else { $env:ELECTRON_RUN_AS_NODE = $old }
  }
  if (-not (Test-Path $stdoutFile)) { return $null }
  $text = Get-Content $stdoutFile -Raw -ErrorAction SilentlyContinue
  if (-not $text) { return $null }
  $idx = $text.IndexOf('{')
  if ($idx -lt 0) { return $null }
  try { return ($text.Substring($idx).Trim() | ConvertFrom-Json) } catch { return $null }
}

function Wait-StateRow([string]$Db, [string]$State, [int]$timeoutSec) {
  $deadline = (Get-Date).AddSeconds($timeoutSec)
  while ((Get-Date) -lt $deadline) {
    $rep = Invoke-StateReport $Db $null
    if ($rep -and $rep.rows.Count -gt 0) {
      $last = $rep.rows[$rep.rows.Count - 1]
      if ($last.state -eq $State) { return $true }
    }
    Start-Sleep -Milliseconds 800
  }
  return $false
}

function Get-SampleCount([string]$file) {
  if (-not (Test-Path $file)) { return 0 }
  return @(Select-String -Path $file -Pattern '[lifelog-sample]' -SimpleMatch -ErrorAction SilentlyContinue).Count
}

# Real OS input (GetLastInputInfo resets) without touching any window content.
function Nudge-Input([int]$times = 6) {
  if (-not ('Win32.Cursor' -as [type])) {
    Add-Type -Namespace Win32 -Name Cursor -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool SetCursorPos(int X, int Y);
'@
  }
  for ($i = 0; $i -lt $times; $i++) {
    [void][Win32.Cursor]::SetCursorPos(400 + ($i % 2) * 40, 400)
    Start-Sleep -Milliseconds 250
  }
}

# ---------------- main ----------------
W "=== task04b mode=$Mode minutes=$Minutes threshold=20s"
Kill-TestProcs
if (Test-Path $userData) { Remove-Item -Recurse -Force $userData -ErrorAction SilentlyContinue }
New-Item -ItemType Directory -Force -Path $userData, (Join-Path $userData 'family-inventory') | Out-Null
$settingsJson = '{"closeAction":"quit","lifelogBrowserUrl":true}'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $userData 'settings.json'), $settingsJson, $utf8NoBom)
[System.IO.File]::WriteAllText((Join-Path $userData 'family-inventory\settings.json'), $settingsJson, $utf8NoBom)

Nudge-Input 4
$app = Start-App $appLog $appErr
W "app pid=$($app.Id)"
$db = Find-Db $userData 40
W "db=$db"
if (-not $db) { Issue 'inventory.db not found' }

Start-Sleep -Seconds 4
$probeAtStart = (Get-ProbeProcs).Count
$weAtStart = (Get-WinEventProcs).Count
W "helpers at start: browser-probe=$probeAtStart win-event=$weAtStart"

# --- phase 1: startup writes an initial state row
$rep = Invoke-StateReport $db $null
$initialOk = ($rep -and $rep.exists -and $rep.total -ge 1)
Phase 'startup-initial-state' $initialOk ("total={0} last={1}" -f $(if ($rep) { $rep.total } else { -1 }), $(if ($rep -and $rep.rows.Count) { $rep.rows[$rep.rows.Count - 1].state } else { '-' }))

# --- phase 2: active -> idle (threshold 20s, no input)
$idleOk = Wait-StateRow $db 'idle' 300
Phase 'active-to-idle' $idleOk 'no input for >=20s'

# --- phase 3: idle -> active (real cursor input)
$samplesBeforeResume = Get-SampleCount $appLog
Nudge-Input 8
$activeOk = Wait-StateRow $db 'active' 60
Start-Sleep -Seconds 4
$samplesAfterResume = Get-SampleCount $appLog
$collectResumed = ($samplesAfterResume -gt $samplesBeforeResume)
Phase 'idle-to-active' $activeOk 'cursor moved (real OS input)'
Phase 'window-collection-resumed' $collectResumed ("samples {0} -> {1}" -f $samplesBeforeResume, $samplesAfterResume)

# --- phase 4: helpers must not be restarted while resuming
$probeAfter = (Get-ProbeProcs).Count
$weAfter = (Get-WinEventProcs).Count
Phase 'no-native-restart' ($probeAfter -eq 1 -and $weAfter -eq 1) ("probe=$probeAfter win-event=$weAfter")

# --- phase 5: silent soak
$cores = [Environment]::ProcessorCount
$cpuPrev = $app.TotalProcessorTime.TotalSeconds
$prevAt = Get-Date
$probeCpuPrev = 0.0
Get-ProbeProcs | ForEach-Object { try { $probeCpuPrev += $_.TotalProcessorTime.TotalSeconds } catch { } }
$notResponding = 0
$soakStart = Get-Date
$endAt = $soakStart.AddMinutes($Minutes)
W "soak start: $Minutes min silent"
while ((Get-Date) -lt $endAt) {
  Start-Sleep -Seconds 2
  if (((Get-Date) - $prevAt).TotalSeconds -lt 30) { continue }
  $now = Get-Date
  $elapsed = ($now - $prevAt).TotalSeconds
  $prevAt = $now
  try { $app.Refresh() } catch { }
  if ($app.HasExited) { Issue "app exited during soak"; break }
  $responding = $true
  try { $responding = $app.Responding } catch { }
  if (-not $responding) { $notResponding++ }
  $cpuNow = $app.TotalProcessorTime.TotalSeconds
  $mainPct = [math]::Round((($cpuNow - $cpuPrev) / $elapsed) / $cores * 100, 3)
  $cpuPrev = $cpuNow
  $probes = @(Get-ProbeProcs)
  $probeCpu = 0.0
  $probeMem = 0
  foreach ($pp in $probes) {
    try { $probeCpu += $pp.TotalProcessorTime.TotalSeconds } catch { }
    $probeMem += $pp.WorkingSet64
  }
  $probePct = [math]::Round((($probeCpu - $probeCpuPrev) / $elapsed) * 100, 3)
  $probeCpuPrev = $probeCpu
  $we = @(Get-WinEventProcs)
  if ($probes.Count -ne 1) { Issue "browser-probe count=$($probes.Count) at $([int](($now - $soakStart).TotalSeconds))s" }
  if ($we.Count -ne 1) { Issue "win-event count=$($we.Count) at $([int](($now - $soakStart).TotalSeconds))s" }
  $m = [pscustomobject]@{
    t = [int](($now - $soakStart).TotalSeconds)
    mainCpuPct = $mainPct
    mainMemMB = [math]::Round($app.WorkingSet64 / 1MB, 1)
    probeCpuPct = $probePct
    probeMemMB = [math]::Round($probeMem / 1MB, 1)
    probeCount = $probes.Count
    winEventCount = $we.Count
    responding = $responding
    samples = Get-SampleCount $appLog
  }
  $script:metrics += $m
  W ("METRIC t+{0}s cpu={1}% mem={2}MB probeCpu={3}% probeMem={4}MB probe={5} we={6} responding={7} samples={8}" -f `
    $m.t, $m.mainCpuPct, $m.mainMemMB, $m.probeCpuPct, $m.probeMemMB, $m.probeCount, $m.winEventCount, $m.responding, $m.samples)
}
$soakEnd = Get-Date

# --- phase 6: graceful quit
$quitAt = Get-Date
[void]$app.CloseMainWindow()
$exited = $app.WaitForExit(20000)
$gone = Wait-ProcsGone 12
$quitMs = [int]((Get-Date) - $quitAt).TotalMilliseconds
Phase 'graceful-quit' ($exited -and $gone) ("exit={0} ms={1} childrenGone={2}" -f $exited, $quitMs, $gone)

$repBeforeRestart = Invoke-StateReport $db $null
$rowsBeforeRestart = if ($repBeforeRestart) { $repBeforeRestart.total } else { -1 }

# --- phase 7: restart writes a new initial state row
$app2 = Start-App $appLog2 $appErr2
$restartOk = $false
$deadline = (Get-Date).AddSeconds(45)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 1
  $r = Invoke-StateReport $db $null
  if ($r -and $r.total -gt $rowsBeforeRestart) { $restartOk = $true; break }
}
Phase 'restart-initial-state' $restartOk ("rows {0} -> {1}" -f $rowsBeforeRestart, $(if ($r) { $r.total } else { -1 }))

$quitAt2 = Get-Date
[void]$app2.CloseMainWindow()
$exited2 = $app2.WaitForExit(20000)
$gone2 = Wait-ProcsGone 12
$quitMs2 = [int]((Get-Date) - $quitAt2).TotalMilliseconds
Phase 'second-quit' ($exited2 -and $gone2) ("exit={0} ms={1} childrenGone={2}" -f $exited2, $quitMs2, $gone2)

# --- phase 8: DB audit (overlap / negative / ts regress / unknown isolation)
$finalRep = Invoke-StateReport $db $stateReportPath
Phase 'db-audit' ($finalRep -and $finalRep.ok) ("rows={0} overlap={1} negative={2} tsRegress={3} unknownMs={4}" -f `
  $(if ($finalRep) { $finalRep.total } else { -1 }), `
  $(if ($finalRep) { $finalRep.overlapCount } else { -1 }), `
  $(if ($finalRep) { $finalRep.negativeCount } else { -1 }), `
  $(if ($finalRep) { $finalRep.tsRegressCount } else { -1 }), `
  $(if ($finalRep) { $finalRep.unknownMs } else { -1 }))

$cpuList = @($script:metrics | ForEach-Object { $_.mainCpuPct })
$memList = @($script:metrics | ForEach-Object { $_.mainMemMB })
function Avg($a) { if ($a.Count -eq 0) { return $null }; return [math]::Round((($a | Measure-Object -Average).Average), 3) }
function MaxV($a) { if ($a.Count -eq 0) { return $null }; return ($a | Measure-Object -Maximum).Maximum }

$passedPhases = @($script:phases | Where-Object { $_.pass }).Count
$summary = [pscustomobject]@{
  mode = $Mode
  stamp = $stamp
  minutes = $Minutes
  thresholdSeconds = 20
  phasesTotal = $script:phases.Count
  phasesPassed = $passedPhases
  phases = $script:phases
  soakSeconds = [int](($soakEnd - $soakStart).TotalSeconds)
  metricSamples = $script:metrics.Count
  mainCpuAvgPct = Avg $cpuList
  mainCpuMaxPct = MaxV $cpuList
  mainMemMaxMB = MaxV $memList
  notRespondingTicks = $notResponding
  quitMs = $quitMs
  quitMs2 = $quitMs2
  stateRows = if ($finalRep) { $finalRep.total } else { -1 }
  stateDurationsMs = if ($finalRep) { $finalRep.durations } else { $null }
  unknownMs = if ($finalRep) { $finalRep.unknownMs } else { -1 }
  stateReport = $stateReportPath
  issues = $script:issues
  metrics = $script:metrics
  log = $logPath
}
$summary | ConvertTo-Json -Depth 6 | Set-Content -Path $summaryPath -Encoding UTF8
W "=== SUMMARY ==="
W ($summary | ConvertTo-Json -Depth 4)
W ("=== phases: {0}/{1} passed, issues: {2} ===" -f $passedPhases, $script:phases.Count, $script:issues.Count)

if ($db -and (Test-Path $db) -and $gone2) {
  Copy-Item $db (Join-Path $logs "$tag-inventory.db") -Force -ErrorAction SilentlyContinue
}
Remove-Item -Recurse -Force $userData -ErrorAction SilentlyContinue
if ($script:issues.Count -gt 0) { exit 1 }
exit 0
