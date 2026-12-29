# Task06 short Edge session: continuous collection for ~1-2 minutes with real navigation.
# Verifies data correctness, resource cost while probing, sidecar recovery, sensitive-domain
# exclusion and what InPrivate rows actually keep. Uses the packaged build.
# ASCII-only: PowerShell 5 reads BOM-less UTF-8 .ps1 as ANSI.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File lifelog\tests\task06-edge-short.ps1
param(
  [string]$Root = '',
  [string]$Edge = ''
)

$ErrorActionPreference = 'Continue'
. "$PSScriptRoot\..\browser\tests\harness.ps1"
$ErrorActionPreference = 'Continue'

if (-not $Root) { $Root = (Get-Location).Path }
if (-not $Edge) {
  foreach ($c in @('C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe', 'C:\Program Files\Microsoft\Edge\Application\msedge.exe')) {
    if (Test-Path $c) { $Edge = $c; break }
  }
}
if (-not $Edge -or -not (Test-Path $Edge)) { Write-Host 'Edge not found'; exit 2 }

$logs = Join-Path $Root 'lifelog\tests\logs'
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$tag = "task06-edge-short-$stamp"
$logPath = Join-Path $logs "$tag.log"
$summaryPath = Join-Path $logs "$tag.json"
$dbReportPath = Join-Path $logs "$tag-db.json"
$userData = Join-Path $logs 'userdata-edge-short'
$edgeProfile = Join-Path $Root ".tmp\edge-short-$stamp"
$appLog = Join-Path $logs "$tag-app.log"
$appErr = Join-Path $logs "$tag-app.err.log"
$electronExe = Join-Path $Root 'node_modules\electron\dist\electron.exe'
$packagedExe = Join-Path $Root 'release-v206\win-unpacked\Family Inventory.exe'
$dbHelper = Join-Path $Root 'lifelog\tests\browser-db-report.js'

$script:steps = @()
$script:metrics = @()
$script:edgePids = @()
$script:lastCpu = 0.0
$script:lastProbeCpu = 0.0
$script:lastAt = $null
$script:cores = [Environment]::ProcessorCount
$script:app = $null

function W([string]$m) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m
  Write-Host $line
  Add-Content -Path $logPath -Value $line -Encoding UTF8
}

function Step([string]$name, [bool]$ok, [string]$detail) {
  $script:steps += [pscustomobject]@{ step = $name; ok = $ok; detail = $detail }
  if ($ok) { W "PASS $name :: $detail" } else { W "FAIL $name :: $detail" }
}

function Kill-TestProcs {
  foreach ($n in @('electron', 'win-event', 'browser-probe', 'Family Inventory')) {
    Get-Process -Name $n -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 800
}

function Get-ProbeCount { return @(Get-Process browser-probe -ErrorAction SilentlyContinue).Count }

function Wait-ProcsGone([int]$timeoutSec = 15) {
  $deadline = (Get-Date).AddSeconds($timeoutSec)
  while ((Get-Date) -lt $deadline) {
    $n = @(Get-Process -Name electron, 'Family Inventory', 'browser-probe', 'win-event' -ErrorAction SilentlyContinue).Count
    if ($n -eq 0) { return $true }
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

function Invoke-DbHelper([string]$Db, [bool]$Full) {
  if (-not $Db -or -not (Test-Path $Db)) { return $null }
  $stdoutFile = Join-Path $logs 'edge-db.stdout.json'
  $stderrFile = Join-Path $logs 'edge-db.stderr.log'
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
  $text = Get-Content $stdoutFile -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
  if (-not $text) { return $null }
  $idx = $text.IndexOf('{')
  if ($idx -lt 0) { return $null }
  try { return ($text.Substring($idx).Trim() | ConvertFrom-Json) } catch { return $null }
}

function Wait-Row([string]$Db, [scriptblock]$Pred, [int]$timeoutSec = 25, [string]$label = '') {
  $deadline = (Get-Date).AddSeconds($timeoutSec)
  while ((Get-Date) -lt $deadline) {
    $rep = Invoke-DbHelper $Db $false
    if ($rep -and $rep.ok) {
      foreach ($r in $rep.rows) {
        if (& $Pred $r) { return $r }
      }
    }
    Start-Sleep -Milliseconds 700
  }
  W "WAIT TIMEOUT: $label"
  return $null
}

function Get-BrowserWindowsHere { return @(Get-BrowserWindows 'msedge' | Where-Object { $script:edgePids -contains [int]$_.Pid }) }

function Focus-Ensure([int64]$hwnd, [int]$tries = 6) {
  for ($i = 0; $i -lt $tries; $i++) {
    if (Focus-Window $hwnd) {
      Start-Sleep -Milliseconds 250
      if ((Get-ForegroundInfo).Hwnd -eq $hwnd) { return $true }
    }
    Start-Sleep -Milliseconds 400
  }
  return $false
}

function Wait-NewEdgeWindow([int64[]]$BeforeHwnds, [int]$timeoutSec = 30) {
  $deadline = (Get-Date).AddSeconds($timeoutSec)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
    foreach ($w in @(Get-BrowserWindows 'msedge')) {
      if ($script:edgePids -notcontains [int]$w.Pid) { $script:edgePids += [int]$w.Pid }
    }
    $new = @(Get-BrowserWindowsHere | Where-Object { $BeforeHwnds -notcontains $_.Hwnd })
    if ($new.Count -gt 0) { return $new[0] }
  }
  return $null
}

function Open-Edge([string[]]$Extra) {
  $before = @(Get-BrowserPids 'msedge')
  $a = @("--user-data-dir=$edgeProfile", '--no-first-run', '--no-default-browser-check') + $Extra
  Start-Process -FilePath $Edge -ArgumentList $a | Out-Null
  Start-Sleep -Milliseconds 900
  foreach ($p in @(Get-BrowserPids 'msedge')) {
    if ($before -notcontains $p -and $script:edgePids -notcontains $p) { $script:edgePids += $p }
  }
}

# CPU% is normalised over all cores (same convention as the soak report)
function Sample-Metric([string]$label) {
  if (-not $script:app) { return }
  $now = Get-Date
  if ($null -eq $script:lastAt) {
    $script:lastAt = $now
    try { $script:app.Refresh(); $script:lastCpu = $script:app.TotalProcessorTime.TotalSeconds } catch { }
    $script:lastProbeCpu = 0.0
    foreach ($p in @(Get-Process browser-probe -ErrorAction SilentlyContinue)) { try { $script:lastProbeCpu += $p.TotalProcessorTime.TotalSeconds } catch { } }
    return
  }
  $elapsed = ($now - $script:lastAt).TotalSeconds
  if ($elapsed -lt 1) { return }
  $script:lastAt = $now
  try { $script:app.Refresh() } catch { }
  $cpuNow = 0.0
  try { $cpuNow = $script:app.TotalProcessorTime.TotalSeconds } catch { }
  $mainPct = [math]::Round(((($cpuNow - $script:lastCpu) / $elapsed) / $script:cores) * 100, 3)
  $script:lastCpu = $cpuNow
  $probes = @(Get-Process browser-probe -ErrorAction SilentlyContinue)
  $probeCpu = 0.0
  $probeMem = 0
  foreach ($p in $probes) { try { $probeCpu += $p.TotalProcessorTime.TotalSeconds } catch { }; $probeMem += $p.WorkingSet64 }
  $probePct = [math]::Round(((($probeCpu - $script:lastProbeCpu) / $elapsed) * 100), 3)
  if ($probePct -lt 0) { $probePct = 0 } # sidecar restart resets the baseline
  $script:lastProbeCpu = $probeCpu
  $m = [pscustomobject]@{
    phase = $label
    windowSec = [math]::Round($elapsed, 1)
    mainCpuPct = $mainPct
    mainMemMB = [math]::Round($script:app.WorkingSet64 / 1MB, 1)
    probeCpuPct = $probePct
    probeMemMB = [math]::Round($probeMem / 1MB, 1)
    probeCount = $probes.Count
  }
  $script:metrics += $m
  W ("METRIC {0}: win={1}s mainCpu={2}% mainMem={3}MB probeCpu={4}% probeMem={5}MB probe={6}" -f `
    $m.phase, $m.windowSec, $m.mainCpuPct, $m.mainMemMB, $m.probeCpuPct, $m.probeMemMB, $m.probeCount)
}

# ---------------- main ----------------
W "=== task06 edge short session (packaged) root=$Root edge=$Edge"
Kill-TestProcs
if (Test-Path $userData) { Remove-Item -Recurse -Force $userData -ErrorAction SilentlyContinue }
if (Test-Path $edgeProfile) { Remove-Item -Recurse -Force $edgeProfile -ErrorAction SilentlyContinue }
New-Item -ItemType Directory -Force -Path $userData, (Join-Path $userData 'family-inventory'), $edgeProfile | Out-Null
# Opt-in + a sensitive-domain rule so exclusion can be proven on a real visit
$settingsJson = '{"closeAction":"quit","lifelogBrowserUrl":true,"lifelogSensitiveDomains":["example.net"]}'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $userData 'settings.json'), $settingsJson, $utf8NoBom)
[System.IO.File]::WriteAllText((Join-Path $userData 'family-inventory\settings.json'), $settingsJson, $utf8NoBom)

if (-not (Test-Path $packagedExe)) { W "packaged exe not found: $packagedExe"; exit 2 }
$app = Start-Process -FilePath $packagedExe -ArgumentList '--no-sandbox', "--user-data-dir=$userData" -PassThru `
  -RedirectStandardOutput $appLog -RedirectStandardError $appErr
$script:app = $app
W "app pid=$($app.Id)"

$db = $null
$deadline = (Get-Date).AddSeconds(30)
while ((Get-Date) -lt $deadline -and -not $db) {
  Start-Sleep -Milliseconds 700
  $db = Find-Db $userData 1
}
$probeCount = 0
$deadline = (Get-Date).AddSeconds(20)
while ((Get-Date) -lt $deadline) {
  $probeCount = Get-ProbeCount
  if ($probeCount -eq 1) { break }
  Start-Sleep -Milliseconds 500
}
Step 'E0-app-start' (($probeCount -eq 1) -and (-not $app.HasExited) -and $null -ne $db) "probe=$probeCount appAlive=$(-not $app.HasExited) db=$db"
if ($null -eq $db) { W 'no db, aborting'; exit 1 }

Sample-Metric 'startup'

# --- E1: first URL ---
$beforeHwnds = @(Get-BrowserWindows 'msedge' | ForEach-Object { $_.Hwnd })
Open-Edge @('--new-window', 'https://example.com/')
$w1 = Wait-NewEdgeWindow $beforeHwnds 30
$mainHwnd = 0
if ($w1) { $mainHwnd = $w1.Hwnd; [void](Focus-Ensure $mainHwnd) }
$r1 = Wait-Row $db { param($r) $r.domain -eq 'example.com' -and $r.status -eq 'ok' } 30 'first-url'
$urlOk = $false
if ($r1 -and $r1.url) { $urlOk = $r1.url -like 'https://example.com*' }
Step 'E1-first-url' ($null -ne $r1 -and $urlOk) ("hwnd=" + $(if ($r1) { $r1.hwnd } else { '-' }) + " url=" + $(if ($r1) { $r1.url } else { '-' }) + " ms=" + $(if ($r1) { $r1.probe_ms } else { '-' }))
if ($r1) { $mainHwnd = $r1.hwnd }
Sample-Metric 'first-url'

# --- E2: navigation with query + fragment -> stripped, still captured ---
$e2At = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
[void](Focus-Ensure $mainHwnd)
Open-Edge @('https://example.org/page?utm=task06&id=42#frag')
Start-Sleep -Milliseconds 1200
[void](Focus-Ensure $mainHwnd)
$r2 = Wait-Row $db { param($r) $r.domain -eq 'example.org' -and $r.hwnd -eq $mainHwnd -and $r.ts -ge $e2At } 25 'nav-query'
$clean = $false
if ($r2 -and $r2.url) { $clean = ($r2.url -notmatch '[?#]') }
Step 'E2-nav-query-stripped' ($null -ne $r2 -and $clean) ("url=" + $(if ($r2) { $r2.url } else { '-' }))
Sample-Metric 'nav-query'

# --- E3: sensitive domain -> url + domain blanked, status recorded ---
$e3At = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
[void](Focus-Ensure $mainHwnd)
Open-Edge @('https://example.net/secret?token=abc')
Start-Sleep -Milliseconds 1200
[void](Focus-Ensure $mainHwnd)
$r3 = Wait-Row $db { param($r) $r.status -eq 'sensitive-domain' -and $r.ts -ge $e3At } 25 'sensitive-domain'
Step 'E3-sensitive-blanked' ($null -ne $r3 -and $null -eq $r3.url -and $null -eq $r3.domain) ("status=" + $(if ($r3) { $r3.status } else { '-' }) + " url=" + $(if ($r3 -and $r3.url) { $r3.url } else { 'null' }) + " domain=" + $(if ($r3 -and $r3.domain) { $r3.domain } else { 'null' }))
Sample-Metric 'sensitive-domain'

# --- E4: InPrivate -> no url/domain; capture what the row still keeps ---
$beforeW = @(Get-BrowserWindowsHere | ForEach-Object { $_.Hwnd })
$e4At = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
Open-Edge @('--inprivate', 'https://example.org/private-title-check')
$w4 = Wait-NewEdgeWindow $beforeW 30
if ($w4) { [void](Focus-Ensure $w4.Hwnd) }
$r4 = Wait-Row $db { param($r) $r.status -eq 'private-window' -and $r.ts -ge $e4At } 25 'inprivate'
Step 'E4-inprivate-no-url' ($null -ne $r4 -and $null -eq $r4.url -and $null -eq $r4.domain -and $r4.private -eq 1) ("status=" + $(if ($r4) { $r4.status } else { '-' }) + " url=" + $(if ($r4 -and $r4.url) { $r4.url } else { 'null' }) + " private=" + $(if ($r4) { $r4.private } else { '-' }))
# keep InPrivate in front so the page title finishes loading: shows whether a later private row keeps a title
if ($w4) { [void](Focus-Ensure $w4.Hwnd) }
Start-Sleep -Seconds 6
Sample-Metric 'inprivate'

# --- E5: sidecar killed -> auto restart -> collection resumes ---
$oldPid = 0
$p = Get-Process browser-probe -ErrorAction SilentlyContinue | Select-Object -First 1
if ($p) { $oldPid = $p.Id }
if ($oldPid -ne 0) { Stop-Process -Id $oldPid -Force -ErrorAction SilentlyContinue }
$newPid = 0
$deadline = (Get-Date).AddSeconds(25)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 500
  $np = Get-Process browser-probe -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $oldPid } | Select-Object -First 1
  if ($np) { $newPid = $np.Id; break }
}
$recoverAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
# navigate inside the already-focused normal window: launching msedge again can land in the
# InPrivate window, which would produce no change for the normal window and no new row
if ($mainHwnd -ne 0) { [void](Focus-Ensure $mainHwnd) }
Send-Keys '^l' 400
Send-Keys ('https://example.com/recover-' + $stamp) 300
Send-Keys '{ENTER}' 1800
if ($mainHwnd -ne 0) { [void](Focus-Ensure $mainHwnd) }
$r5 = Wait-Row $db { param($r) $r.domain -eq 'example.com' -and $r.ts -ge $recoverAt -and $r.probe_ok -eq 1 } 45 'recover'
$mediumHits = 0
if (Test-Path $appLog) { $mediumHits = @(Select-String -Path $appLog -Pattern 'integrity=medium' -SimpleMatch -ErrorAction SilentlyContinue).Count }
Step 'E5-sidecar-recovery' ($newPid -ne 0 -and $null -ne $r5 -and $mediumHits -ge 2) "oldPid=$oldPid newPid=$newPid resumed=$($null -ne $r5) mediumHello=$mediumHits"
Sample-Metric 'recovery'

# --- E6: still responsive and exactly one sidecar before quit ---
$app.Refresh()
Step 'E6-app-healthy' ((-not $app.HasExited) -and $app.Responding -and (Get-ProbeCount) -eq 1) "responding=$($app.Responding) probe=$(Get-ProbeCount)"

# --- resource summary over the whole active session ---
$n = $script:metrics.Count
if ($n -gt 0) {
  $mainAvg = [math]::Round(($script:metrics | Measure-Object mainCpuPct -Average).Average, 3)
  $mainMax = [math]::Round(($script:metrics | Measure-Object mainCpuPct -Maximum).Maximum, 3)
  $probeAvg = [math]::Round(($script:metrics | Measure-Object probeCpuPct -Average).Average, 3)
  $probeMax = [math]::Round(($script:metrics | Measure-Object probeCpuPct -Maximum).Maximum, 3)
  $mainMemMax = [math]::Round(($script:metrics | Measure-Object mainMemMB -Maximum).Maximum, 1)
  $probeMemMax = [math]::Round(($script:metrics | Measure-Object probeMemMB -Maximum).Maximum, 1)
} else {
  $mainAvg = $mainMax = $probeAvg = $probeMax = $mainMemMax = $probeMemMax = -1
}
W ("RESOURCE samples={0} mainCpuAvg={1}% mainCpuMax={2}% mainMemMax={3}MB probeCpuAvg={4}% probeCpuMax={5}% probeMemMax={6}MB" -f `
  $n, $mainAvg, $mainMax, $mainMemMax, $probeAvg, $probeMax, $probeMemMax)

# --- DB hygiene + private-row content inspection ---
$report = Invoke-DbHelper $db $true
$dup = if ($report -and $null -ne $report.duplicates) { [int]$report.duplicates } else { -1 }
$qleak = if ($report -and $null -ne $report.urlWithQueryOrFragment) { [int]$report.urlWithQueryOrFragment } else { -1 }
$sleak = if ($report -and $null -ne $report.sensitiveDomainLeak) { [int]$report.sensitiveDomainLeak } else { -1 }
Step 'E7-no-duplicates' ($dup -eq 0) "duplicates=$dup"
Step 'E8-no-query-fragment' ($qleak -eq 0) "urlWithQueryOrFragment=$qleak"
Step 'E9-no-sensitive-leak' ($sleak -eq 0) "sensitiveDomainLeak=$sleak"
if ($report) {
  W ("DB total={0} byStatus={1} probeMs p50={2} p95={3} max={4}" -f $report.total, ($report.byStatus | ConvertTo-Json -Compress), $report.probeMs.p50, $report.probeMs.p95, $report.probeMs.max)
  foreach ($row in @($report.rows)) {
    if ($row.status -eq 'private-window') {
      W ("PRIVATE-ROW id={0} window_title='{1}' page_title='{2}' url={3}" -f $row.id, $row.window_title, $row.page_title, $(if ($row.url) { $row.url } else { 'null' }))
    }
  }
  foreach ($row in @($report.rows)) {
    if ($row.status -eq 'sensitive-domain') {
      W ("SENSITIVE-ROW id={0} window_title='{1}' page_title='{2}' url={3} domain={4}" -f $row.id, $row.window_title, $row.page_title, $(if ($row.url) { $row.url } else { 'null' }), $(if ($row.domain) { $row.domain } else { 'null' }))
    }
  }
  # Privacy rule is "no URL"; titles are a separate question worth showing explicitly
  $privateRows = @($report.rows | Where-Object { $_.status -eq 'private-window' })
  $privateUrlLeak = @($privateRows | Where-Object { $_.url }).Count
  $titleSample = if ($privateRows.Count -gt 0) { $privateRows[0].page_title } else { '-' }
  Step 'E4b-private-rows-no-url' ($privateRows.Count -gt 0 -and $privateUrlLeak -eq 0) "privateRows=$($privateRows.Count) urlLeak=$privateUrlLeak titleSample='$titleSample'"
}

# --- quit: sidecars must follow ---
$quitAt = Get-Date
[void]$app.CloseMainWindow()
$exited = $app.WaitForExit(20000)
$gone = Wait-ProcsGone 15
$quitMs = [int]((Get-Date) - $quitAt).TotalMilliseconds
Step 'E10-quit-clean' ($exited -and $gone) "exited=$exited childGone=$gone quitMs=$quitMs"

# --- cleanup: only the Edge processes started here ---
foreach ($pid_ in $script:edgePids) {
  Get-Process -Id $pid_ -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Milliseconds 600
if ($db -and (Test-Path $db)) {
  Copy-Item $db (Join-Path $logs "$tag-inventory.db") -Force -ErrorAction SilentlyContinue
  foreach ($ext in @('-wal', '-shm')) {
    if (Test-Path "$db$ext") { Copy-Item "$db$ext" (Join-Path $logs "$tag-inventory.db$ext") -Force -ErrorAction SilentlyContinue }
  }
}
Remove-Item -Recurse -Force $userData -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force $edgeProfile -ErrorAction SilentlyContinue

$passed = @($script:steps | Where-Object { $_.ok }).Count
$summary = [pscustomobject]@{
  stamp = $stamp
  passed = $passed
  total = $script:steps.Count
  steps = $script:steps
  resource = [pscustomobject]@{
    samples = $n
    mainCpuAvgPct = $mainAvg
    mainCpuMaxPct = $mainMax
    mainMemMaxMB = $mainMemMax
    probeCpuAvgPct = $probeAvg
    probeCpuMaxPct = $probeMax
    probeMemMaxMB = $probeMemMax
  }
  metrics = $script:metrics
  dbReport = $dbReportPath
  dbCopy = (Join-Path $logs "$tag-inventory.db")
  log = $logPath
}
$summary | ConvertTo-Json -Depth 6 | Set-Content -Path $summaryPath -Encoding UTF8
W "=== SUMMARY passed=$passed/$($script:steps.Count) ==="
W ($summary | ConvertTo-Json -Depth 6)
