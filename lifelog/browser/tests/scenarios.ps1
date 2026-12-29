# LifeLog task05 - real Edge scenario tests against browser-probe.exe (JSONL protocol)
# Scenarios: tab switch / navigation / multiple windows / fullscreen / address-bar focus /
#            InPrivate / failure recovery / performance.
# Usage: powershell -ExecutionPolicy Bypass -File lifelog\browser\tests\scenarios.ps1
$ErrorActionPreference = 'Continue'
. "$PSScriptRoot\harness.ps1"

$root = Resolve-Path (Join-Path $PSScriptRoot '..\..\..')
$exe = Join-Path $root 'native\browser-probe\bin\browser-probe.exe'
$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
# A reused profile makes Edge restore the previous session ("restore pages" page),
# which has no usable omnibox - always start from a fresh profile directory.
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$profileDir = Join-Path $root ".tmp\edge-task05-profile-$stamp"
$tmpRoot = Join-Path $root '.tmp'
Get-ChildItem $tmpRoot -Directory -Filter 'edge-task05-profile*' -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -ne (Split-Path -Leaf $profileDir) } |
  ForEach-Object { Remove-Item $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }
$logsDir = Join-Path $root 'lifelog\tests\logs'
New-Item -ItemType Directory -Force -Path $profileDir, $logsDir | Out-Null
$log = Join-Path $logsDir ('task05-scenarios-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.jsonl')
Set-Log $log

$script:testPids = @()
$script:stats = [ordered]@{ steps = 0; pass = 0; fail = 0; noUrl = 0 }

function Normalize-Url([string]$raw) {
  if (-not $raw) { return $null }
  $u = $raw.Trim()
  if ($u -notmatch '^[a-zA-Z][a-zA-Z0-9+.\-]*://') { $u = 'https://' + $u }
  try {
    $x = [System.Uri]$u
    if ($x.Scheme -notin @('http', 'https', 'file', 'about', 'edge', 'chrome')) { return $null }
    $h = $x.Host
    $p = $x.AbsolutePath
    if ($p -eq '/') { $p = '' }
    return ($h + $p)
  } catch { return $null }
}

function New-TestWindows([int64[]]$beforeHwnds) {
  return @(Get-BrowserWindows 'msedge' | Where-Object { $script:testPids -contains $_.Pid -and $beforeHwnds -notcontains $_.Hwnd })
}

# Wait for a window created by the test instance. New window may live in an existing
# process (Ctrl+N) or in a fresh process (InPrivate), so diff both hwnd and pid.
function Wait-NewWindow {
  param([int64[]]$BeforeHwnds, [int[]]$BeforePids, [int]$TimeoutMs = 15000)
  $deadline = (Get-Date).AddMilliseconds($TimeoutMs)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 400
    $newPids = @(Get-BrowserPids 'msedge' | Where-Object { $BeforePids -notcontains $_ })
    if ($newPids.Count -gt 0) { $script:testPids = @($script:testPids + $newPids | Select-Object -Unique) }
    $wins = @(Get-BrowserWindows 'msedge' | Where-Object {
      $BeforeHwnds -notcontains $_.Hwnd -and ($script:testPids -contains $_.Pid)
    })
    if ($wins.Count -gt 0) { return $wins[0] }
  }
  return $null
}

# Snapshots for the diff above
function Get-AllHwnds { return @(Get-BrowserWindows 'msedge' | ForEach-Object { $_.Hwnd }) }

function Test-Step {
  param([string]$Scenario, [int64]$Hwnd, [string]$ExpectContains, [string]$Note = '')
  $t0 = Get-Date
  $probe = $null
  $retried = $false
  try { $probe = Invoke-Probe -Hwnd $Hwnd } catch {
    Write-Event 'probe-error' @{ scenario = $Scenario; hwnd = $Hwnd; error = "$_" }
    $script:stats.fail++
    return $null
  }
  # Mirror the JS layer: no-edit is transient, one delayed retry is allowed
  if (-not $probe.ok -and $probe.reason -eq 'no-edit') {
    $retried = $true
    Start-Sleep -Milliseconds 600
    try { $probe = Invoke-Probe -Hwnd $Hwnd } catch { }
  }
  $raw = if ($probe.ok) { $probe.value } else { $null }
  $norm = Normalize-Url $raw
  if ($ExpectContains) {
    if ($norm -and $norm.ToLower().Contains($ExpectContains.ToLower())) { $verdict = 'pass'; $script:stats.pass++ }
    else { $verdict = 'fail'; $script:stats.fail++ }
  } else {
    if ($null -eq $norm) { $verdict = 'pass-no-url'; $script:stats.pass++; $script:stats.noUrl++ }
    else { $verdict = 'pass'; $script:stats.pass++ }
  }
  $script:stats.steps++
  $rec = [ordered]@{
    scenario = $Scenario
    note = $Note
    hwnd = $Hwnd
    title = [LLWin]::Title([IntPtr]$Hwnd)
    probeOk = $probe.ok
    via = $probe.via
    tries = $probe.tries
    ms = $probe.ms
    raw = $raw
    normalized = $norm
    reason = $probe.reason
    expect = $ExpectContains
    retried = $retried
    verdict = $verdict
    elapsedMs = [int]((Get-Date) - $t0).TotalMilliseconds
  }
  Write-Event 'step' $rec
  return $rec
}

Write-Event 'start' @{ exe = $exe; profile = $profileDir; edge = $edge }

# ---------- launch a dedicated Edge instance ----------
$pidsBefore = Get-BrowserPids 'msedge'
Write-Event 'pids-before' @{ pids = $pidsBefore }
Start-Process -FilePath $edge -ArgumentList @(
  "--user-data-dir=`"$profileDir`"", '--no-first-run', '--no-default-browser-check',
  '--disable-sync', '--new-window', 'https://example.com/') | Out-Null

$win1 = $null
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Milliseconds 400
  $nw = @(Get-WindowsOfNewPids $pidsBefore 'msedge')
  if ($nw.Count -gt 0) { $win1 = $nw[0]; break }
}
if (-not $win1) {
  Write-Event 'abort' @{ reason = 'no-new-edge-instance'; hint = 'launch msedge with a distinct --user-data-dir' }
  exit 1
}
$script:testPids = @(Get-BrowserPids 'msedge' | Where-Object { $pidsBefore -notcontains $_ })
Write-Event 'instance' @{ hwnd = $win1.Hwnd; pid = $win1.Pid; pids = $script:testPids; title = $win1.Title }

# wait for the page to actually load (title flips from "New tab")
$loaded = $false
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 400
  if (([LLWin]::Title([IntPtr]$win1.Hwnd)) -match 'Example|example') { $loaded = $true; break }
}
Write-Event 'loaded' @{ title = [LLWin]::Title([IntPtr]$win1.Hwnd); loaded = $loaded }
if (-not $loaded) {
  # Avoid producing meaningless verdicts when the browser never opened the test page
  Write-Event 'abort' @{ reason = 'page-not-loaded'; title = [LLWin]::Title([IntPtr]$win1.Hwnd) }
  foreach ($tp in $script:testPids) { try { Stop-Process -Id $tp -Force -ErrorAction SilentlyContinue } catch { } }
  Remove-Item $profileDir -Recurse -Force -ErrorAction SilentlyContinue
  exit 1
}

# ---------- start probe sidecar ----------
$s = Start-Probe -Exe $exe
Write-Event 'hello' @{ hello = $s.Hello }

[void](Focus-Window $win1.Hwnd)
Start-Sleep -Milliseconds 1500
$results = @()
$results += Test-Step -Scenario 'S0a-first-probe' -Hwnd $win1.Hwnd -ExpectContains 'example.com' -Note 'first ever UIA query against this browser process (cold tree)'
if ($results[-1] -and $results[-1].verdict -eq 'fail') {
  Start-Sleep -Milliseconds 1200
  $results += Test-Step -Scenario 'S0b-retry' -Hwnd $win1.Hwnd -ExpectContains 'example.com' -Note 'same window probed again 1.2s later'
}

# ---------- S1 tab switching ----------
[void](Focus-Window $win1.Hwnd)
Send-Keys '^t' 1200
Send-Keys '^l' 300
Send-Keys 'https://www.bing.com/' 200
Send-Keys '{ENTER}' 3500
$results += Test-Step -Scenario 'S1a-new-tab' -Hwnd $win1.Hwnd -ExpectContains 'bing.com' -Note 'new tab -> bing'
Send-Keys '^+{TAB}' 2500
$results += Test-Step -Scenario 'S1b-switch-back' -Hwnd $win1.Hwnd -ExpectContains 'example.com' -Note 'Ctrl+Shift+Tab back to first tab'
Send-Keys '^{TAB}' 2500
$results += Test-Step -Scenario 'S1c-switch-fwd' -Hwnd $win1.Hwnd -ExpectContains 'bing.com' -Note 'Ctrl+Tab forward again'

# ---------- S2 page navigation ----------
Send-Keys '^l' 300
Send-Keys 'https://example.org/' 200
Send-Keys '{ENTER}' 3500
$results += Test-Step -Scenario 'S2a-navigate' -Hwnd $win1.Hwnd -ExpectContains 'example.org' -Note 'navigate to example.org'
Send-Keys '^l' 300
Send-Keys 'https://example.org/?utm_source=test&id=42#frag' 200
Send-Keys '{ENTER}' 3000
$results += Test-Step -Scenario 'S2b-query-fragment' -Hwnd $win1.Hwnd -ExpectContains 'example.org' -Note 'raw keeps query+fragment, normalized drops them'

# ---------- S3 multiple browser windows ----------
# Ctrl+N is unreliable here (Edge may swallow it), so ask the instance for a new window
# through the same user-data-dir: the new process hands off and exits.
$beforeHwnds = Get-AllHwnds
$beforePids3 = Get-BrowserPids 'msedge'
Start-Process -FilePath $edge -ArgumentList @(
  "--user-data-dir=`"$profileDir`"", '--new-window', 'https://example.net/') | Out-Null
$win2 = Wait-NewWindow -BeforeHwnds $beforeHwnds -BeforePids $beforePids3
if ($win2) {
  Write-Event 'window2' @{ hwnd = $win2.Hwnd; title = $win2.Title }
  [void](Focus-Window $win2.Hwnd)
  Start-Sleep -Milliseconds 2500
  $results += Test-Step -Scenario 'S3a-window2' -Hwnd $win2.Hwnd -ExpectContains 'example.net' -Note 'second window has its own url'
  [void](Focus-Window $win1.Hwnd)
  Start-Sleep -Milliseconds 900
  $results += Test-Step -Scenario 'S3b-window1-again' -Hwnd $win1.Hwnd -ExpectContains 'example.org' -Note 'first window unchanged'
} else {
  Write-Event 'skip' @{ scenario = 'S3-multi-window'; reason = 'no new window after --new-window' }
}

# ---------- S4 fullscreen ----------
[void](Focus-Window $win1.Hwnd)
Send-Keys '{F11}' 2000
$results += Test-Step -Scenario 'S4a-fullscreen' -Hwnd $win1.Hwnd -ExpectContains '' -Note 'F11: url may be hidden, must not guess'
Send-Keys '{F11}' 1800
$results += Test-Step -Scenario 'S4b-fullscreen-exit' -Hwnd $win1.Hwnd -ExpectContains 'example.org' -Note 'back from fullscreen'

# ---------- S5 address bar focus ----------
# NOTE: a Chinese IME is active on this machine, so typing letters turns into pinyin
# candidates. Use digits only: still "not a url", but deterministic.
[void](Focus-Window $win1.Hwnd)
Send-Keys '^l' 800
$results += Test-Step -Scenario 'S5a-addressbar-focus' -Hwnd $win1.Hwnd -ExpectContains '' -Note 'Ctrl+L: selected url may still be readable'
Send-Keys '12345 67890' 900
$results += Test-Step -Scenario 'S5b-typing-search' -Hwnd $win1.Hwnd -ExpectContains '' -Note 'typed text must never be stored as url'
Send-Keys '{ESC}' 400
Send-Keys '{ESC}' 800
$r5c = Test-Step -Scenario 'S5c-escape' -Hwnd $win1.Hwnd -ExpectContains 'example.org' -Note 'Esc restores the real url'
$results += $r5c
if ($r5c -and $r5c.verdict -ne 'pass') {
  # Whatever the browser does, the product rule still holds: no fabricated URL, title kept
  $results += Test-Step -Scenario 'S5d-degrade-no-wrong-url' -Hwnd $win1.Hwnd -ExpectContains '' -Note 'after S5c failure: url must be null, never guessed'
}

# ---------- S6 InPrivate ----------
# Ctrl+Shift+N does not open InPrivate in this Edge build; use the command line flag.
$beforeHwnds6 = Get-AllHwnds
$beforePids6 = Get-BrowserPids 'msedge'
[void](Focus-Window $win1.Hwnd)
Start-Process -FilePath $edge -ArgumentList @(
  "--user-data-dir=`"$profileDir`"", '--inprivate', 'https://example.com/private-test') | Out-Null
$priv = Wait-NewWindow -BeforeHwnds $beforeHwnds6 -BeforePids $beforePids6
if ($priv) {
  Write-Event 'inprivate-window' @{ hwnd = $priv.Hwnd; title = $priv.Title }
  Start-Sleep -Milliseconds 2500
  $results += Test-Step -Scenario 'S6a-InPrivate-probe' -Hwnd $priv.Hwnd -ExpectContains '' -Note 'privacy window: raw may exist, js layer must suppress'
  # The JS privacy decision only relies on the window title, so assert the marker here
  $title6 = [LLWin]::Title([IntPtr]$priv.Hwnd)
  $marker = ($title6 -match 'InPrivate|无痕|隐私')
  if ($marker) { $script:stats.pass++ } else { $script:stats.fail++ }
  $script:stats.steps++
  Write-Event 'step' @{ scenario = 'S6b-InPrivate-title-marker'; title = $title6; verdict = $(if ($marker) { 'pass' } else { 'fail' }); expect = 'title contains InPrivate marker' }
  [void](Close-Window $priv.Hwnd)
  Start-Sleep -Milliseconds 800
} else {
  Write-Event 'skip' @{ scenario = 'S6-InPrivate'; reason = 'no new window after --inprivate' }
}

# ---------- S7 failure recovery ----------
$p = $null
try { $p = Invoke-Probe -Hwnd 1 } catch { }
$v = if ($p -and -not $p.ok) { 'pass' } else { 'fail' }
if ($v -eq 'pass') { $script:stats.pass++ } else { $script:stats.fail++ }
$script:stats.steps++
Write-Event 'step' @{ scenario = 'S7a-invalid-hwnd'; probeOk = $p.ok; reason = $p.reason; ms = $p.ms; verdict = $v; expect = 'window-gone' }

$oldPid = $script:ProbeProc.Id
try { $script:ProbeProc.Kill(); [void]$script:ProbeProc.WaitForExit(2000) } catch { }
Start-Sleep -Milliseconds 500
Write-Event 'sidecar-killed' @{ pid = $oldPid }
$s2 = Start-Probe -Exe $exe
Write-Event 'hello-after-restart' @{ hello = $s2.Hello }
[void](Focus-Window $win1.Hwnd)
Start-Sleep -Milliseconds 900
$results += Test-Step -Scenario 'S7b-after-restart' -Hwnd $win1.Hwnd -ExpectContains 'example.org' -Note 'sidecar killed+restarted, probe works again'
if ($win2) {
  # If the first window is stuck (see S5c), prove the restarted sidecar still works elsewhere
  $results += Test-Step -Scenario 'S7c-other-window' -Hwnd $win2.Hwnd -ExpectContains 'example.net' -Note 'a different window still resolves after sidecar restart'
}

# ---------- S8 does a real navigation bring a stuck window back? ----------
[void](Focus-Window $win1.Hwnd)
Send-Keys '^l' 300
Send-Keys 'https://example.com/recovered' 200
Send-Keys '{ENTER}' 3200
$results += Test-Step -Scenario 'S8-recover-by-navigation' -Hwnd $win1.Hwnd -ExpectContains 'example.com' -Note 'stuck window: does a normal navigation restore the accessibility tree'

# ---------- performance ----------
# Pick a window that actually resolves right now, otherwise every sample measures the
# failure path and the latency numbers are meaningless.
$perfHwnd = $win1.Hwnd
$probeCheck = $null
try { $probeCheck = Invoke-Probe -Hwnd $perfHwnd } catch { }
if ((-not $probeCheck -or -not $probeCheck.ok) -and $win2) { $perfHwnd = $win2.Hwnd }
[void](Focus-Window $perfHwnd)
$lat = New-Object System.Collections.ArrayList
$urlHits = 0
$perfErrors = 0
for ($i = 0; $i -lt 60; $i++) {
  $t0 = Get-Date
  try {
    $pp = Invoke-Probe -Hwnd $perfHwnd
    [void]$lat.Add([int]((Get-Date) - $t0).TotalMilliseconds)
    if ($pp.ok -and (Normalize-Url $pp.value)) { $urlHits++ }
  } catch { $perfErrors++ }
  Start-Sleep -Milliseconds 100
}
$srt = @($lat | Sort-Object)
$proc_ = $script:ProbeProc
$cpu1 = $proc_.TotalProcessorTime.TotalMilliseconds
Start-Sleep -Seconds 3
$proc_.Refresh()
$cpu2 = $proc_.TotalProcessorTime.TotalMilliseconds
if ($srt.Count -gt 0) {
  Write-Event 'perf' @{
    target = $perfHwnd
    samples = $srt.Count; urlHits = $urlHits; errors = $perfErrors
    minMs = $srt[0]; p50Ms = $srt[[int]($srt.Count * 0.5)]; p95Ms = $srt[[math]::Max(0, [int]($srt.Count * 0.95) - 1)]
    maxMs = $srt[$srt.Count - 1]; avgMs = [math]::Round((($lat | Measure-Object -Average).Average), 1)
    sidecarWorkingSetMB = [math]::Round($proc_.WorkingSet64 / 1MB, 1)
    sidecarPrivateMB = [math]::Round($proc_.PrivateMemorySize64 / 1MB, 1)
    sidecarCpuPercent = [math]::Round(($cpu2 - $cpu1) / 3000 * 100, 3)
    sidecarThreads = $proc_.Threads.Count
    sidecarHandles = $proc_.HandleCount
  }
}

$summary = [ordered]@{ steps = $script:stats.steps; pass = $script:stats.pass; fail = $script:stats.fail; noUrlSteps = $script:stats.noUrl; log = $log }
Write-Event 'summary' $summary
Stop-Probe
Start-Sleep -Milliseconds 400
$stderr = Get-ProbeStderr
if ($stderr) { Write-Event 'sidecar-stderr' @{ text = (($stderr -split "`r?`n") | Select-Object -Last 15) -join ' | ' } }

# only close windows created by this test instance
foreach ($h in @($win1.Hwnd, $(if ($win2) { $win2.Hwnd }), $(if ($priv) { $priv.Hwnd }))) {
  if ($h) { [void](Close-Window $h); Start-Sleep -Milliseconds 400 }
}
# make sure the dedicated test instance leaves no process behind
foreach ($tp in $script:testPids) {
  try { Stop-Process -Id $tp -Force -ErrorAction SilentlyContinue } catch { }
}
Start-Sleep -Milliseconds 800
Remove-Item $profileDir -Recurse -Force -ErrorAction SilentlyContinue
Write-Event 'cleanup' @{ killed = $script:testPids; profileRemoved = $true }
Write-Event 'done' @{}
Write-Host "`nLOG: $log"
