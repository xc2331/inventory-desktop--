# Task06 silent soak: run the real app for N minutes WITHOUT touching the foreground window.
# Verifies stability, no duplicate rows, no leftover helper processes and performance.
# ASCII-only: PowerShell 5 reads BOM-less UTF-8 .ps1 as ANSI.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File lifelog\tests\task06-soak.ps1 -Mode dev-built -Minutes 10
param(
  [ValidateSet('dev-built', 'packaged')]
  [string]$Mode = 'dev-built',
  [int]$Minutes = 10,
  [string]$Root = ''
)

$ErrorActionPreference = 'Continue'
if (-not $Root) { $Root = (Get-Location).Path }

$logs = Join-Path $Root 'lifelog\tests\logs'
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$tag = "task06-soak-$Mode-$stamp"
$logPath = Join-Path $logs "$tag.log"
$summaryPath = Join-Path $logs "$tag.json"
$dbReportPath = Join-Path $logs "$tag-db.json"
$userData = Join-Path $logs "userdata-task06-soak-$Mode"
$appLog = Join-Path $logs "$tag-app.log"
$appErr = Join-Path $logs "$tag-app.err.log"
$appLog2 = Join-Path $logs "$tag-app2.log"
$appErr2 = Join-Path $logs "$tag-app2.err.log"
$electronExe = Join-Path $Root 'node_modules\electron\dist\electron.exe'
$dbHelper = Join-Path $Root 'lifelog\tests\browser-db-report.js'

$script:issues = @()
$script:metrics = @()

function W([string]$m) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m
  Write-Host $line
  Add-Content -Path $logPath -Value $line -Encoding UTF8
}
function Issue([string]$m) { $script:issues += $m; W "ISSUE: $m" }

function Kill-TestProcs {
  foreach ($n in @('electron', 'win-event', 'browser-probe', 'Family Inventory')) {
    Get-Process -Name $n -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 800
}

function Start-App([string]$outLog, [string]$errLog) {
  $env:LIFELOG_BROWSER_URL = '1'
  $env:LIFELOG_BROWSER_URL_LOG = '0'
  $env:LIFELOG_SAMPLE_LOG = '1'
  if ($Mode -eq 'dev-built') {
    return Start-Process -FilePath $electronExe `
      -ArgumentList '.', '--no-sandbox', "--user-data-dir=$userData" `
      -WorkingDirectory $Root -PassThru `
      -RedirectStandardOutput $outLog -RedirectStandardError $errLog
  }
  $exe = Join-Path $Root 'release-v206\win-unpacked\Family Inventory.exe'
  if (-not (Test-Path $exe)) { throw "packaged exe not found: $exe" }
  return Start-Process -FilePath $exe -ArgumentList '--no-sandbox', "--user-data-dir=$userData" -PassThru `
    -RedirectStandardOutput $outLog -RedirectStandardError $errLog
}

function Wait-Log([string]$file, [string]$pattern, [int]$timeoutSec = 40) {
  $deadline = (Get-Date).AddSeconds($timeoutSec)
  while ((Get-Date) -lt $deadline) {
    if (Test-Path $file) {
      $hit = Select-String -Path $file -Pattern $pattern -SimpleMatch -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($hit) { return $true }
    }
    Start-Sleep -Milliseconds 500
  }
  return $false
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

function Invoke-DbReport([string]$Db, [bool]$Full) {
  if (-not $Db -or -not (Test-Path $Db)) { return $null }
  $stdoutFile = Join-Path $logs 'db-query.stdout.json'
  $stderrFile = Join-Path $logs 'db-query.stderr.log'
  Remove-Item $stdoutFile, $stderrFile -Force -ErrorAction SilentlyContinue
  if ($Full) {
    $cliArgs = @($dbHelper, '--db', $Db, '--rows', '200', '--out', $dbReportPath)
  } else {
    $cliArgs = @($dbHelper, '--db', $Db, '--compact', '--rows', '200')
  }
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

# ---------------- main ----------------
W "=== task06 soak mode=$Mode minutes=$Minutes (SILENT: never touches foreground)"
Kill-TestProcs
if (Test-Path $userData) { Remove-Item -Recurse -Force $userData -ErrorAction SilentlyContinue }
New-Item -ItemType Directory -Force -Path $userData, (Join-Path $userData 'family-inventory') | Out-Null
$settingsJson = '{"closeAction":"quit","lifelogBrowserUrl":true}'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $userData 'settings.json'), $settingsJson, $utf8NoBom)
[System.IO.File]::WriteAllText((Join-Path $userData 'family-inventory\settings.json'), $settingsJson, $utf8NoBom)

$app = Start-App $appLog $appErr
W "app pid=$($app.Id)"
$logReady = Wait-Log $appLog '[browser-probe' 45
W "browser integration log ready=$logReady (stdout is buffered; process check below is authoritative)"

$db = Find-Db $userData
W "db=$db"
if (-not $db) { Issue 'inventory.db not found' }

$initialProbe = @(Get-ProbeProcs)
$initialWe = @(Get-WinEventProcs)
W ("initial: browser-probe={0} win-event={1}" -f $initialProbe.Count, $initialWe.Count)
if ($initialProbe.Count -ne 1) { Issue "browser-probe count on start = $($initialProbe.Count) (expected 1)" }
if ($initialWe.Count -ne 1) { Issue "win-event count on start = $($initialWe.Count) (expected 1)" }
$initialProbeIds = @($initialProbe | ForEach-Object { $_.Id })

$cores = [Environment]::ProcessorCount
$cpuPrev = $app.TotalProcessorTime.TotalSeconds
$prevAt = Get-Date
$probeCpuPrev = 0.0
$initialProbe | ForEach-Object { try { $probeCpuPrev += $_.TotalProcessorTime.TotalSeconds } catch { } }
$probeRestarts = 0
$notResponding = 0
$soakStart = Get-Date
$endAt = $soakStart.AddMinutes($Minutes)

while ((Get-Date) -lt $endAt) {
  Start-Sleep -Seconds 2
  if (((Get-Date) - $prevAt).TotalSeconds -lt 30) { continue }
  $now = Get-Date
  $elapsed = ($now - $prevAt).TotalSeconds
  $prevAt = $now
  try { $app.Refresh() } catch { }
  if ($app.HasExited) { Issue "app exited during soak (exit=$($app.ExitCode))"; break }
  $responding = $true
  try { $responding = $app.Responding } catch { }
  if (-not $responding) { $notResponding++ }
  $cpuNow = $app.TotalProcessorTime.TotalSeconds
  $mainPct = [math]::Round((($cpuNow - $cpuPrev) / $elapsed) / $cores * 100, 3)
  $cpuPrev = $cpuNow
  $probes = @(Get-ProbeProcs)
  $we = @(Get-WinEventProcs)
  $probeCpu = 0.0
  $probeMem = 0
  foreach ($pp in $probes) {
    try { $probeCpu += $pp.TotalProcessorTime.TotalSeconds } catch { }
    $probeMem += $pp.WorkingSet64
  }
  $probePct = [math]::Round((($probeCpu - $probeCpuPrev) / $elapsed) * 100, 3)
  $probeCpuPrev = $probeCpu
  $ids = @($probes | ForEach-Object { $_.Id })
  if ($ids.Count -gt 0 -and (@($ids | Where-Object { $initialProbeIds -notcontains $_ }).Count -gt 0)) {
    $probeRestarts++
    $initialProbeIds = $ids
  }
  $weMem = 0
  foreach ($wp in $we) { $weMem += $wp.WorkingSet64 }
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
    winEventMemMB = [math]::Round($weMem / 1MB, 1)
    responding = $responding
    lifelogSamples = if (Test-Path $appLog) { @(Select-String -Path $appLog -Pattern '[lifelog-sample]' -SimpleMatch -ErrorAction SilentlyContinue).Count } else { 0 }
  }
  $script:metrics += $m
  W ("METRIC t+{0}s mainCpu={1}% mainMem={2}MB probeCpu={3}% probeMem={4}MB probe={5} win-event={6} responding={7} samples={8}" -f `
    $m.t, $m.mainCpuPct, $m.mainMemMB, $m.probeCpuPct, $m.probeMemMB, $m.probeCount, $m.winEventCount, $m.responding, $m.lifelogSamples)
}

$soakEnd = Get-Date
$dbReport = Invoke-DbReport $db $true
$dup = if ($dbReport -and $null -ne $dbReport.duplicates) { [int]$dbReport.duplicates } else { -1 }
if ($dup -ne 0) { Issue "duplicate DB rows=$dup" }
W ("DB after soak: total={0} duplicates={1} byStatus={2}" -f $(if ($dbReport) { $dbReport.total } else { 'n/a' }), $dup, $(if ($dbReport) { $dbReport.byStatus | ConvertTo-Json -Compress } else { '-' }))

# graceful quit 1
$quitAt = Get-Date
[void]$app.CloseMainWindow()
$exited = $app.WaitForExit(20000)
$gone = Wait-ProcsGone 12
$quitMs = [int]((Get-Date) - $quitAt).TotalMilliseconds
if (-not $exited) { Issue 'app did not exit within 20s' }
if (-not $gone) {
  $left = @()
  $left += @((Get-ProbeProcs) | ForEach-Object { "browser-probe#$($_.Id)" })
  $left += @((Get-WinEventProcs) | ForEach-Object { "win-event#$($_.Id)" })
  $left += @((Get-AppProcs) | ForEach-Object { "$($_.ProcessName)#$($_.Id)" })
  Issue ("leftover after quit: " + ($left -join ','))
}
W "quit: exited=$exited quitMs=$quitMs childGone=$gone"

# restart + quit 2
$app2 = Start-App $appLog2 $appErr2
$started2 = Wait-Log $appLog2 '[browser-probe' 45
Start-Sleep -Seconds 3
$probe2 = @(Get-ProbeProcs)
W "restart: probe=$($probe2.Count) logReady=$started2"
if ($probe2.Count -ne 1) { Issue "restart browser-probe count=$($probe2.Count)" }
$quitAt2 = Get-Date
[void]$app2.CloseMainWindow()
$exited2 = $app2.WaitForExit(20000)
$gone2 = Wait-ProcsGone 12
$quitMs2 = [int]((Get-Date) - $quitAt2).TotalMilliseconds
if (-not $exited2) { Issue 'restart: app did not exit within 20s' }
if (-not $gone2) { Issue 'restart: leftover helper processes' }
W "second quit: exited=$exited2 quitMs=$quitMs2 childGone=$gone2"

$mainCp = @($script:metrics | ForEach-Object { $_.mainCpuPct })
$probeCp = @($script:metrics | ForEach-Object { $_.probeCpuPct })
$mainMem = @($script:metrics | ForEach-Object { $_.mainMemMB })
$probeMem = @($script:metrics | ForEach-Object { $_.probeMemMB })
function Avg($a) { if ($a.Count -eq 0) { return $null }; return [math]::Round((($a | Measure-Object -Average).Average), 3) }
function MaxV($a) { if ($a.Count -eq 0) { return $null }; return ($a | Measure-Object -Maximum).Maximum }

$summary = [pscustomobject]@{
  mode = $Mode
  stamp = $stamp
  minutes = $Minutes
  silent = $true
  appStarted = ($initialProbe.Count -eq 1)
  soakSeconds = [int](($soakEnd - $soakStart).TotalSeconds)
  metricSamples = $script:metrics.Count
  mainCpuAvgPct = Avg $mainCp
  mainCpuMaxPct = MaxV $mainCp
  mainMemMaxMB = MaxV $mainMem
  probeCpuAvgPct = Avg $probeCp
  probeMemMaxMB = MaxV $probeMem
  probeRestarts = $probeRestarts
  notRespondingTicks = $notResponding
  quitMs = $quitMs
  childGoneAfterQuit = $gone
  restartProbeCount = $probe2.Count
  quitMs2 = $quitMs2
  childGoneAfterQuit2 = $gone2
  dbTotal = if ($dbReport) { $dbReport.total } else { -1 }
  dbDuplicates = $dup
  dbReport = $dbReportPath
  issues = $script:issues
  metrics = $script:metrics
  log = $logPath
}
$summary | ConvertTo-Json -Depth 6 | Set-Content -Path $summaryPath -Encoding UTF8
W "=== SUMMARY ==="
W ($summary | ConvertTo-Json -Depth 4)
W "=== issues: $($script:issues.Count) ==="

if ($db -and (Test-Path $db) -and $gone2) {
  Copy-Item $db (Join-Path $logs "$tag-inventory.db") -Force -ErrorAction SilentlyContinue
}
Remove-Item -Recurse -Force $userData -ErrorAction SilentlyContinue
if ($script:issues.Count -gt 0) { exit 1 }
exit 0
