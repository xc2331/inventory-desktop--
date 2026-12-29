# Task06 feature-gate acceptance: the collector must stay OFF unless the user explicitly opts in.
# ASCII-only: PowerShell 5 reads BOM-less UTF-8 .ps1 as ANSI, so Chinese literals are built from code points.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File lifelog\tests\task06-flag-gate.ps1 -Group dev
#   powershell -NoProfile -ExecutionPolicy Bypass -File lifelog\tests\task06-flag-gate.ps1 -Group packaged
#   powershell -NoProfile -ExecutionPolicy Bypass -File lifelog\tests\task06-flag-gate.ps1 -Group all
#
# Cases:
#   dev-default-off      no settings key, no env        -> no browser-probe, no rows, win-event still runs
#   dev-setting-on       settings=true, no env          -> user opt-in, probe must start
#   dev-env-hard-off     settings=true, env=0           -> env wins, still off
#   dev-env-on           no settings key, env=1         -> positive control, probe must start
#   packaged-default-off packaged exe, no settings key  -> off, and clean exit
param(
  [string]$Root = '',
  [ValidateSet('all', 'dev', 'packaged')]
  [string]$Group = 'all'
)

$ErrorActionPreference = 'Continue'
. "$PSScriptRoot\..\browser\tests\harness.ps1"
$ErrorActionPreference = 'Continue'

if (-not $Root) { $Root = (Get-Location).Path }

$logs = Join-Path $Root 'lifelog\tests\logs'
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$tag = "task06-flag-gate-$stamp"
$logPath = Join-Path $logs "$tag.log"
$summaryPath = Join-Path $logs "$tag.json"
$electronExe = Join-Path $Root 'node_modules\electron\dist\electron.exe'
$packagedExe = Join-Path $Root 'release-v206\win-unpacked\Family Inventory.exe'
$dbHelper = Join-Path $Root 'lifelog\tests\browser-db-report.js'

# "enabled" / "not enabled" markers in main.js log (built from code points to keep this file ASCII)
$markEnabled = -join ([char]0x5DF2, [char]0x542F, [char]0x7528)
$markDisabled = -join ([char]0x672A, [char]0x542F, [char]0x7528)

$script:steps = @()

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
function Get-HelperCount { return @(Get-Process win-event -ErrorAction SilentlyContinue).Count }

function Wait-ProcsGone([int]$timeoutSec = 12) {
  $deadline = (Get-Date).AddSeconds($timeoutSec)
  while ((Get-Date) -lt $deadline) {
    $others = @(Get-Process -Name electron, 'Family Inventory', 'browser-probe', 'win-event' -ErrorAction SilentlyContinue).Count
    if ($others -eq 0) { return $true }
    Start-Sleep -Milliseconds 200
  }
  return $false
}

function Wait-Log([string]$file, [string]$pattern, [int]$timeoutSec = 40) {
  $deadline = (Get-Date).AddSeconds($timeoutSec)
  while ((Get-Date) -lt $deadline) {
    if (Test-Path $file) {
      $hit = Select-String -Path $file -Pattern $pattern -SimpleMatch -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($hit) { return $true }
    }
    Start-Sleep -Milliseconds 400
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

function Invoke-DbHelper([string]$Db) {
  if (-not $Db -or -not (Test-Path $Db)) { return $null }
  $stdoutFile = Join-Path $logs 'flag-db.stdout.json'
  $stderrFile = Join-Path $logs 'flag-db.stderr.log'
  Remove-Item $stdoutFile, $stderrFile -Force -ErrorAction SilentlyContinue
  $old = $env:ELECTRON_RUN_AS_NODE
  $env:ELECTRON_RUN_AS_NODE = '1'
  try {
    # electron.exe is GUI-subsystem: redirect to file instead of capturing the pipe
    Start-Process -FilePath $electronExe -ArgumentList @($dbHelper, '--db', $Db, '--compact', '--rows', '200') `
      -NoNewWindow -Wait -RedirectStandardOutput $stdoutFile -RedirectStandardError $stderrFile | Out-Null
  } finally {
    if ($null -eq $old) { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
    else { $env:ELECTRON_RUN_AS_NODE = $old }
  }
  if (-not (Test-Path $stdoutFile)) { return $null }
  # UTF8: the helper prints UTF-8 JSON; PS5 defaults to ANSI for BOM-less files
  $text = Get-Content $stdoutFile -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
  if (-not $text) { return $null }
  $idx = $text.IndexOf('{')
  if ($idx -lt 0) { return $null }
  try { return ($text.Substring($idx).Trim() | ConvertFrom-Json) } catch { return $null }
}

function Start-CaseApp([string]$Mode, [string]$UserData, [string]$OutLog, [string]$ErrLog) {
  if ($Mode -eq 'dev') {
    return Start-Process -FilePath $electronExe `
      -ArgumentList '.', '--no-sandbox', "--user-data-dir=$UserData" `
      -WorkingDirectory $Root -PassThru -RedirectStandardOutput $OutLog -RedirectStandardError $ErrLog
  }
  if (-not (Test-Path $packagedExe)) { throw "packaged exe not found: $packagedExe" }
  return Start-Process -FilePath $packagedExe -ArgumentList '--no-sandbox', "--user-data-dir=$UserData" -PassThru `
    -RedirectStandardOutput $OutLog -RedirectStandardError $ErrLog
}

function Run-Case {
  param(
    [string]$Name,
    [ValidateSet('dev', 'packaged')]
    [string]$Mode,
    [bool]$SettingOn,
    [string]$EnvFlag,
    [bool]$ExpectEnabled
  )
  W "--- CASE $Name mode=$Mode settingOn=$SettingOn env='$EnvFlag' expectEnabled=$ExpectEnabled"
  $userData = Join-Path $logs "userdata-flag-$Name"
  $appLog = Join-Path $logs "$tag-$Name-app.log"
  $appErr = Join-Path $logs "$tag-$Name-app.err.log"

  Kill-TestProcs
  if (Test-Path $userData) { Remove-Item -Recurse -Force $userData -ErrorAction SilentlyContinue }
  New-Item -ItemType Directory -Force -Path $userData, (Join-Path $userData 'family-inventory') | Out-Null
  $settingsJson = if ($SettingOn) { '{"closeAction":"quit","lifelogBrowserUrl":true}' } else { '{"closeAction":"quit"}' }
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText((Join-Path $userData 'settings.json'), $settingsJson, $utf8NoBom)
  [System.IO.File]::WriteAllText((Join-Path $userData 'family-inventory\settings.json'), $settingsJson, $utf8NoBom)

  $oldFlag = $env:LIFELOG_BROWSER_URL
  if ($EnvFlag -eq '') { Remove-Item Env:LIFELOG_BROWSER_URL -ErrorAction SilentlyContinue }
  else { $env:LIFELOG_BROWSER_URL = $EnvFlag }

  $app = $null
  try {
    $app = Start-CaseApp $Mode $userData $appLog $appErr
    W "app pid=$($app.Id) log=$appLog"
    $gateLogged = Wait-Log $appLog '[browser-url]' 45

    # sample probe count for 12s: a late spawn must not be missed
    $probeMax = 0
    $helperMax = 0
    for ($i = 0; $i -lt 12; $i++) {
      $pc = Get-ProbeCount
      $hc = Get-HelperCount
      if ($pc -gt $probeMax) { $probeMax = $pc }
      if ($hc -gt $helperMax) { $helperMax = $hc }
      Start-Sleep -Milliseconds 1000
    }
    $appAlive = -not $app.HasExited
    $text = ''
    # stdout is redirected from a Node process: UTF-8 without BOM, must be read as UTF8
    if (Test-Path $appLog) { $text = Get-Content $appLog -Raw -Encoding UTF8 -ErrorAction SilentlyContinue }
    if ($null -eq $text) { $text = '' }
    $hasEnabled = $text.Contains($markEnabled)
    $hasDisabled = $text.Contains($markDisabled)
    $mentionsProbe = $text.Contains('browser-probe')

    Step "$Name-gate-log" $gateLogged "$( 'gateLine=' + $gateLogged + ' enabledMark=' + $hasEnabled + ' disabledMark=' + $hasDisabled )"
    Step "$Name-core-alive" ($appAlive -and $helperMax -ge 1) "appAlive=$appAlive win-event=$helperMax"

    if ($ExpectEnabled) {
      Step "$Name-collector-on" ($probeMax -eq 1 -and $hasEnabled -and $mentionsProbe -and -not $hasDisabled) "probeMax=$probeMax enabledMark=$hasEnabled disabledMark=$hasDisabled probeMention=$mentionsProbe"
    } else {
      Step "$Name-collector-off" ($probeMax -eq 0 -and -not $hasEnabled -and $hasDisabled -and -not $mentionsProbe) "probeMax=$probeMax enabledMark=$hasEnabled disabledMark=$hasDisabled probeMention=$mentionsProbe"
    }

    $db = Find-Db $userData 15
    if (-not $ExpectEnabled) {
      $rep = Invoke-DbHelper $db
      $rows = if ($rep -and $null -ne $rep.total) { [int]$rep.total } else { -1 }
      Step "$Name-no-rows" ($null -ne $db -and $rows -eq 0) "db=$db browserRows=$rows"
    } else {
      Step "$Name-db-exists" ($null -ne $db) "db=$db"
    }

    # clean quit: window close must take the sidecars with it
    $quitAt = Get-Date
    [void]$app.CloseMainWindow()
    $exited = $app.WaitForExit(20000)
    $gone = Wait-ProcsGone 15
    $quitMs = [int]((Get-Date) - $quitAt).TotalMilliseconds
    Step "$Name-quit-clean" ($exited -and $gone) "exited=$exited childGone=$gone quitMs=$quitMs"
  } catch {
    Step "$Name-exception" $false ("{0}" -f $_.Exception.Message)
  } finally {
    if ($null -eq $oldFlag) { Remove-Item Env:LIFELOG_BROWSER_URL -ErrorAction SilentlyContinue }
    else { $env:LIFELOG_BROWSER_URL = $oldFlag }
    if ($app -and -not $app.HasExited) { try { $app.Kill() } catch { } }
    Kill-TestProcs
    Remove-Item -Recurse -Force $userData -ErrorAction SilentlyContinue
  }
}

# ---------------- main ----------------
W "=== task06 feature gate group=$Group root=$Root"
Kill-TestProcs

if ($Group -eq 'all' -or $Group -eq 'dev') {
  Run-Case -Name 'dev-default-off' -Mode 'dev' -SettingOn $false -EnvFlag '' -ExpectEnabled $false
  Run-Case -Name 'dev-setting-on' -Mode 'dev' -SettingOn $true -EnvFlag '' -ExpectEnabled $true
  Run-Case -Name 'dev-env-hard-off' -Mode 'dev' -SettingOn $true -EnvFlag '0' -ExpectEnabled $false
  Run-Case -Name 'dev-env-on' -Mode 'dev' -SettingOn $false -EnvFlag '1' -ExpectEnabled $true
}
if ($Group -eq 'all' -or $Group -eq 'packaged') {
  Run-Case -Name 'packaged-default-off' -Mode 'packaged' -SettingOn $false -EnvFlag '' -ExpectEnabled $false
}

$passed = @($script:steps | Where-Object { $_.ok }).Count
$summary = [pscustomobject]@{
  group = $Group
  stamp = $stamp
  passed = $passed
  total = $script:steps.Count
  steps = $script:steps
  log = $logPath
}
$summary | ConvertTo-Json -Depth 6 | Set-Content -Path $summaryPath -Encoding UTF8
W "=== SUMMARY passed=$passed/$($script:steps.Count) ==="
W ($summary | ConvertTo-Json -Depth 6)
