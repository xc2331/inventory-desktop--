# Task06 browser URL integration acceptance (real app + real Edge + real sqlite db).
# ASCII-only: PowerShell 5 reads BOM-less UTF-8 .ps1 as ANSI.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File lifelog\tests\task06-flow.ps1 -Mode dev-built
#   powershell -NoProfile -ExecutionPolicy Bypass -File lifelog\tests\task06-flow.ps1 -Mode packaged
#
# What it checks (dev-built):
#   app start -> browser-probe spawned -> Edge first URL -> tab switch -> navigation
#   -> second window -> InPrivate (url null) -> URL failure degrade (exe renamed)
#   -> recovery -> sidecar killed -> auto restart -> quit cleanup -> restart -> cleanup
# Packaged mode: same except the exe-rename degrade step (kept for dev to avoid touching the package).
param(
  [ValidateSet('dev-built', 'packaged')]
  [string]$Mode = 'dev-built',
  [string]$Root = '',
  [string]$Edge = ''
)

$ErrorActionPreference = 'Continue'
. "$PSScriptRoot\..\browser\tests\harness.ps1"
$ErrorActionPreference = 'Continue'  # harness sets Stop; this script is intentionally tolerant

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
$tag = "task06-flow-$Mode-$stamp"
$logPath = Join-Path $logs "$tag.log"
$summaryPath = Join-Path $logs "$tag.json"
$dbReportPath = Join-Path $logs "$tag-db.json"
$userData = Join-Path $logs "userdata-task06-$Mode"
$edgeProfile = Join-Path $Root ".tmp\edge-task06-$stamp"
$appLog = Join-Path $logs "$tag-app.log"
$appErr = Join-Path $logs "$tag-app.err.log"
$appLog2 = Join-Path $logs "$tag-app2.log"
$appErr2 = Join-Path $logs "$tag-app2.err.log"
$electronExe = Join-Path $Root 'node_modules\electron\dist\electron.exe'
$dbHelper = Join-Path $Root 'lifelog\tests\browser-db-report.js'

$script:issues = @()
$script:steps = @()
$script:edgePids = @()
$script:mainHwnd = 0
$script:firstHwnd = 0

function W([string]$m) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m
  Write-Host $line
  Add-Content -Path $logPath -Value $line -Encoding UTF8
}
function Issue([string]$m) { $script:issues += $m; W "ISSUE: $m" }
function Step([string]$name, [bool]$ok, [string]$detail) {
  $script:steps += [pscustomobject]@{ step = $name; ok = $ok; detail = $detail }
  if ($ok) { W "PASS $name :: $detail" } else { Issue "$name :: $detail" }
}

function Kill-TestProcs {
  foreach ($n in @('electron', 'win-event', 'browser-probe', 'Family Inventory')) {
    Get-Process -Name $n -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 800
}

function Start-App([string]$outLog, [string]$errLog) {
  $env:LIFELOG_BROWSER_URL = '1'
  $env:LIFELOG_BROWSER_URL_LOG = '1'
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

function Wait-Log([string]$file, [string]$pattern, [int]$timeoutSec = 30) {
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

function Invoke-DbHelper([string]$Db, [bool]$Full) {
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
    # electron.exe is a GUI-subsystem binary: use file redirection instead of pipe capture.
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

function Find-Db([string]$dir, [int]$timeoutSec = 25) {
  $deadline = (Get-Date).AddSeconds($timeoutSec)
  while ((Get-Date) -lt $deadline) {
    $hit = Get-ChildItem -Path $dir -Recurse -Filter 'inventory.db' -File -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($hit) { return $hit.FullName }
    Start-Sleep -Milliseconds 500
  }
  return $null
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

function Get-EdgeWindows {
  return @(Get-BrowserWindows 'msedge' | Where-Object { $script:edgePids -contains [int]$_.Pid })
}

# SetForegroundWindow can be refused in some transitions; retry until the hwnd really is foreground.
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
    $all = @(Get-BrowserWindows 'msedge')
    foreach ($w in $all) {
      if ($script:edgePids -notcontains [int]$w.Pid) { $script:edgePids += [int]$w.Pid }
    }
    $new = @(Get-EdgeWindows | Where-Object { $BeforeHwnds -notcontains $_.Hwnd })
    if ($new.Count -gt 0) { return $new[0] }
  }
  return $null
}

function Open-Edge([string[]]$Extra) {
  $before = @(Get-BrowserPids 'msedge')
  $a = @("--user-data-dir=$edgeProfile", '--no-first-run', '--no-default-browser-check') + $Extra
  Start-Process -FilePath $Edge -ArgumentList $a | Out-Null
  Start-Sleep -Milliseconds 800
  foreach ($p in @(Get-BrowserPids 'msedge')) {
    if ($before -notcontains $p -and $script:edgePids -notcontains $p) { $script:edgePids += $p }
  }
}

function Get-ProbeCount { return @(Get-Process browser-probe -ErrorAction SilentlyContinue).Count }
function Get-HelperCount { return @(Get-Process win-event -ErrorAction SilentlyContinue).Count }

function Wait-ProcsGone([int]$timeoutSec = 10) {
  $deadline = (Get-Date).AddSeconds($timeoutSec)
  while ((Get-Date) -lt $deadline) {
    if ((Get-ProbeCount) -eq 0 -and (Get-HelperCount) -eq 0 -and @(Get-Process -Name electron, 'Family Inventory' -ErrorAction SilentlyContinue).Count -eq 0) {
      return $true
    }
    Start-Sleep -Milliseconds 200
  }
  return $false
}

# ---------------- main ----------------
W "=== task06 flow mode=$Mode root=$Root edge=$Edge"
W "app log -> $appLog"

Kill-TestProcs
if (Test-Path $userData) { Remove-Item -Recurse -Force $userData -ErrorAction SilentlyContinue }
New-Item -ItemType Directory -Force -Path $userData, (Join-Path $userData 'family-inventory'), $edgeProfile | Out-Null
$settingsJson = '{"closeAction":"quit","lifelogBrowserUrl":true}'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $userData 'settings.json'), $settingsJson, $utf8NoBom)
[System.IO.File]::WriteAllText((Join-Path $userData 'family-inventory\settings.json'), $settingsJson, $utf8NoBom)

$app = Start-App $appLog $appErr
W "app pid=$($app.Id)"
$started = Wait-Log $appLog '[browser-probe' 40
$probeCount = Get-ProbeCount
Step 'A1-app-start' (($probeCount -eq 1) -and (-not $app.HasExited)) "appAlive=$(-not $app.HasExited) browserProbe=$probeCount logReady=$started"

$db = Find-Db $userData
Step 'A2-db-created' ($null -ne $db) "db=$db"

# --- Edge window 1 + first URL ---
$beforeHwnds = @(Get-BrowserWindows 'msedge' | ForEach-Object { $_.Hwnd })
Open-Edge @('--new-window', 'https://example.com/')
$w1 = Wait-NewEdgeWindow $beforeHwnds 30
if (-not $w1) { Issue 'no Edge window'; }
else {
  $script:mainHwnd = $w1.Hwnd
  [void](Focus-Ensure $w1.Hwnd)
}
$r1 = Wait-Row $db { param($r) $r.domain -eq 'example.com' -and $r.status -eq 'ok' } 30 'first-example.com'
Step 'S1-first-url' ($null -ne $r1) ("hwnd=" + $(if ($r1) { $r1.hwnd } else { '-' }) + " url=" + $(if ($r1) { $r1.url } else { '-' }))
if ($r1) { $script:firstHwnd = $r1.hwnd; $script:mainHwnd = $r1.hwnd }

# --- S2 tab switch (new tab in same window via second launcher call) ---
[void](Focus-Ensure $script:mainHwnd)
Open-Edge @('https://www.bing.com/')
Start-Sleep -Milliseconds 1200
[void](Focus-Ensure $script:mainHwnd)
$r2 = Wait-Row $db { param($r) ($r.domain -like '*bing.com') -and $r.hwnd -eq $script:mainHwnd } 25 'bing-tab'
Step 'S2-tab-switch' ($null -ne $r2) ("hwnd=" + $(if ($r2) { $r2.hwnd } else { '-' }) + " domain=" + $(if ($r2) { $r2.domain } else { '-' }))

# --- S3 navigation with query + fragment (must be stripped) ---
Open-Edge @('https://example.org/page?utm_source=task06&id=42#frag')
Start-Sleep -Milliseconds 1200
[void](Focus-Ensure $script:mainHwnd)
$r3 = Wait-Row $db { param($r) $r.domain -eq 'example.org' -and $r.hwnd -eq $script:mainHwnd } 25 'example.org-nav'
$clean = $false
if ($r3 -and $r3.url) { $clean = ($r3.url -notmatch '[?#]') }
Step 'S3-navigation-query-stripped' ($null -ne $r3 -and $clean) ("url=" + $(if ($r3) { $r3.url } else { '-' }))

# --- S4 second Edge window, independent hwnd ---
$beforeW = @(Get-EdgeWindows | ForEach-Object { $_.Hwnd })
Open-Edge @('--new-window', 'https://example.net/')
$w2 = Wait-NewEdgeWindow $beforeW 30
if ($w2) { [void](Focus-Ensure $w2.Hwnd) }
$r4 = Wait-Row $db { param($r) $r.domain -eq 'example.net' -and $r.hwnd -ne $script:firstHwnd } 25 'second-window'
Step 'S4-multi-window' ($null -ne $r4) ("hwnd=" + $(if ($r4) { $r4.hwnd } else { '-' }) + " distinctFromFirst=" + $(if ($r4) { $r4.hwnd -ne $script:firstHwnd } else { 'n/a' }))

# --- S5 InPrivate: no URL ---
$beforeW = @(Get-EdgeWindows | ForEach-Object { $_.Hwnd })
Open-Edge @('--inprivate', 'https://example.org/private-check')
$w3 = Wait-NewEdgeWindow $beforeW 30
if ($w3) { [void](Focus-Ensure $w3.Hwnd) }
$r5 = Wait-Row $db { param($r) $r.status -eq 'private-window' } 25 'inprivate'
$privateOk = $false
if ($r5) { $privateOk = ($null -eq $r5.url) -and ($r5.private -eq 1) -and ($null -eq $r5.domain) }
Step 'S5-inprivate-no-url' ($null -ne $r5 -and $privateOk) ("status=" + $(if ($r5) { $r5.status } else { '-' }) + " url=" + $(if ($r5 -and $r5.url) { $r5.url } else { 'null' }) + " hwnd=" + $(if ($r5) { $r5.hwnd } else { '-' }))

# --- S6 URL read failure -> url null + title kept (dev only: rename sidecar exe) ---
if ($Mode -eq 'dev-built') {
  $probeExe = Join-Path $Root 'native\browser-probe\bin\browser-probe.exe'
  $probeBak = "$probeExe.bak"
  Get-Process browser-probe -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  $renamed = $false
  for ($i = 0; $i -lt 20; $i++) {
    Get-Process browser-probe -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    try {
      Rename-Item -Path $probeExe -NewName 'browser-probe.exe.bak' -ErrorAction Stop
      $renamed = $true
      break
    } catch {
      Start-Sleep -Milliseconds 120
    }
  }
  try {
    if (-not $renamed) { throw 'could not rename sidecar exe (still running?)' }
    $script:degradeAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $app.Refresh()
    if ($app.MainWindowHandle -ne 0) { [void](Focus-Ensure ([int64]$app.MainWindowHandle)) }
    Start-Sleep -Milliseconds 900
    [void](Focus-Ensure $script:mainHwnd)
    $r6 = Wait-Row $db { param($r) ($r.status -eq 'degraded' -or $r.status -eq 'backoff') -and ($null -eq $r.url) -and ($r.hwnd -eq $script:mainHwnd) } 20 'degrade'
    Step 'S6-url-failure-degrade' ($null -ne $r6) ("status=" + $(if ($r6) { $r6.status } else { '-' }) + " url=null")
  } catch {
    Step 'S6-url-failure-degrade' $false "rename failed: $($_.Exception.Message)"
  } finally {
    if ($renamed) { Rename-Item -Path $probeBak -NewName 'browser-probe.exe' -ErrorAction SilentlyContinue }
  }
  # --- S7 recovery after failure ---
  [void](Focus-Ensure $script:mainHwnd)
  $r7 = Wait-Row $db { param($r) $r.status -eq 'ok' -and $r.hwnd -eq $script:mainHwnd -and $r.probe_ok -eq 1 -and $r.ts -ge $script:degradeAt } 30 'recover-after-failure'
  Step 'S7-recover-after-failure' ($null -ne $r7) ("status=" + $(if ($r7) { $r7.status } else { '-' }) + " domain=" + $(if ($r7) { $r7.domain } else { '-' }))
}

# --- S8 sidecar killed -> auto restart -> collection resumes ---
$oldPid = 0
$p = Get-Process browser-probe -ErrorAction SilentlyContinue | Select-Object -First 1
if ($p) { $oldPid = $p.Id }
if ($oldPid -ne 0) { Stop-Process -Id $oldPid -Force -ErrorAction SilentlyContinue }
$restarted = $false
$newPid = 0
$deadline = (Get-Date).AddSeconds(25)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 500
  $np = Get-Process browser-probe -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $oldPid } | Select-Object -First 1
  if ($np) { $newPid = $np.Id; $restarted = $true; break }
}
$script:recoverAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
[void](Focus-Ensure $script:mainHwnd)
Open-Edge @('https://example.com/recover-' + $stamp)
Start-Sleep -Milliseconds 800
[void](Focus-Ensure $script:mainHwnd)
$r8 = Wait-Row $db { param($r) $r.domain -eq 'example.com' -and $r.ts -ge $script:recoverAt -and $r.probe_ok -eq 1 } 30 'recover-after-kill'
Step 'S8-sidecar-auto-restart' ($restarted -and $null -ne $r8) "oldPid=$oldPid newPid=$newPid resumedRow=$($null -ne $r8)"

# --- S9 quit: child processes must disappear ---
$quitAt = Get-Date
[void]$app.CloseMainWindow()
$exited = $app.WaitForExit(20000)
$gone = Wait-ProcsGone 12
$quitMs = [int]((Get-Date) - $quitAt).TotalMilliseconds
Step 'S9-quit-cleanup' ($exited -and $gone) "exited=$exited childGone=$gone quitMs=$quitMs"

# --- S10 restart -> collect again -> quit clean ---
$app2 = Start-App $appLog2 $appErr2
$started2 = Wait-Log $appLog2 '[browser-probe' 40
$probeCount2 = Get-ProbeCount
$restartAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
[void](Focus-Ensure $script:mainHwnd)
Open-Edge @('https://example.org/restart-' + $stamp)
Start-Sleep -Milliseconds 800
[void](Focus-Ensure $script:mainHwnd)
$r10 = Wait-Row $db { param($r) $r.ts -ge $script:restartAt -and $r.domain -eq 'example.org' } 30 'restart-resume'
$quitAt2 = Get-Date
[void]$app2.CloseMainWindow()
$exited2 = $app2.WaitForExit(20000)
$gone2 = Wait-ProcsGone 12
$quitMs2 = [int]((Get-Date) - $quitAt2).TotalMilliseconds
Step 'S10-restart-and-cleanup' ($probeCount2 -eq 1 -and $null -ne $r10 -and $exited2 -and $gone2) "probe=$probeCount2 resumed=$($null -ne $r10) exited=$exited2 childGone=$gone2 quitMs=$quitMs2"

# --- DB summary + hygiene ---
$report = Invoke-DbHelper $db $true
$dup = if ($report -and $null -ne $report.duplicates) { [int]$report.duplicates } else { -1 }
$qleak = if ($report -and $null -ne $report.urlWithQueryOrFragment) { [int]$report.urlWithQueryOrFragment } else { -1 }
$sleak = if ($report -and $null -ne $report.sensitiveDomainLeak) { [int]$report.sensitiveDomainLeak } else { -1 }
Step 'D1-no-duplicate-rows' ($dup -eq 0) "duplicates=$dup"
Step 'D2-no-query-fragment' ($qleak -eq 0) "urlWithQueryOrFragment=$qleak"
Step 'D3-no-sensitive-leak' ($sleak -eq 0) "sensitiveDomainLeak=$sleak"
if ($report) {
  W ("DB total={0} byStatus={1} probeMs p50={2} p95={3} max={4}" -f $report.total, ($report.byStatus | ConvertTo-Json -Compress), $report.probeMs.p50, $report.probeMs.p95, $report.probeMs.max)
}

# --- cleanup: test Edge processes, profile, userData (keep db copy + report) ---
foreach ($pid_ in $script:edgePids) {
  Get-Process -Id $pid_ -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Milliseconds 800
if ($db -and (Test-Path $db)) {
  Copy-Item $db (Join-Path $logs "$tag-inventory.db") -Force -ErrorAction SilentlyContinue
  foreach ($ext in @('-wal', '-shm')) {
    $src = "$db$ext"
    if (Test-Path $src) { Copy-Item $src (Join-Path $logs "$tag-inventory.db$ext") -Force -ErrorAction SilentlyContinue }
  }
}
Remove-Item -Recurse -Force $userData -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force $edgeProfile -ErrorAction SilentlyContinue

$passed = @($script:steps | Where-Object { $_.ok }).Count
$summary = [pscustomobject]@{
  mode = $Mode
  stamp = $stamp
  steps = $script:steps
  passed = $passed
  total = $script:steps.Count
  issues = $script:issues
  dbReport = $dbReportPath
  dbCopy = (Join-Path $logs "$tag-inventory.db")
  appLog = $appLog
  appLog2 = $appLog2
  log = $logPath
}
$summary | ConvertTo-Json -Depth 6 | Set-Content -Path $summaryPath -Encoding UTF8
W "=== SUMMARY passed=$passed/$($script:steps.Count) issues=$($script:issues.Count) ==="
W ($summary | ConvertTo-Json -Depth 6)
if ($script:issues.Count -gt 0) { exit 1 }
exit 0
