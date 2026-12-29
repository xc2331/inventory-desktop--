# LifeLog integration acceptance harness.
# Launches the real GUI app, switches real foreground windows, records metrics,
# verifies graceful shutdown / restart / no leftover helper process.
# ASCII-only: Windows PowerShell 5 reads .ps1 as ANSI without BOM.
param(
  [ValidateSet('dev-built', 'packaged', 'vite-dev')]
  [string]$Mode = 'dev-built',
  [int]$Minutes = 10,
  [int]$SwitchMs = 2500,
  [string]$Root = '',
  # Silent mode: never call SetForegroundWindow, never launch target apps.
  # Only observes the foreground window the user produces naturally.
  [switch]$Silent
)

$ErrorActionPreference = 'Continue'
if (-not $Root) { $Root = (Get-Location).Path }
$outDir = Join-Path $Root 'lifelog\tests\logs'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$logPath = Join-Path $outDir "acceptance-$Mode-$stamp.log"
$appLog = Join-Path $outDir "app-$Mode-$stamp.log"
$appErr = Join-Path $outDir "app-$Mode-$stamp.err.log"
$appLog2 = Join-Path $outDir "app2-$Mode-$stamp.log"
$appErr2 = Join-Path $outDir "app2-$Mode-$stamp.err.log"
$summaryPath = Join-Path $outDir "acceptance-$Mode-$stamp.json"
$userData = Join-Path $outDir "userdata-$Mode"

$script:issues = @()
function W([string]$msg) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $msg
  Write-Host $line
  Add-Content -Path $logPath -Value $line -Encoding UTF8
}
function Issue([string]$msg) { $script:issues += $msg; W "ISSUE: $msg" }

Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class AccFg {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, int dwFlags, int dwExtraInfo);
}
"@

function Activate([IntPtr]$h) {
  if ($h -eq [IntPtr]::Zero) { return $false }
  [AccFg]::keybd_event(0x12, 0, 0, 0)
  [AccFg]::keybd_event(0x12, 0, 2, 0)
  if ([AccFg]::IsIconic($h)) { [void][AccFg]::ShowWindow($h, 9) }
  $ok = [AccFg]::SetForegroundWindow($h)
  Start-Sleep -Milliseconds 40
  return $ok
}

function Get-ExplorerWindows {
  $script:expHandles = @()
  $cb = [AccFg+EnumProc] {
    param($h, $l)
    if ([AccFg]::IsWindowVisible($h)) {
      $sb = New-Object System.Text.StringBuilder 256
      [void][AccFg]::GetClassName($h, $sb, 256)
      if ($sb.ToString() -eq 'CabinetWClass') { $script:expHandles += $h }
    }
    return $true
  }
  [void][AccFg]::EnumWindows($cb, [IntPtr]::Zero)
  return $script:expHandles
}

function Get-WindowTitle([IntPtr]$h) {
  $sb = New-Object System.Text.StringBuilder 512
  [void][AccFg]::GetWindowText($h, $sb, 512)
  return $sb.ToString()
}

function Ensure-Targets {
  $targets = @()
  # Edge
  if (-not (Get-Process msedge -ErrorAction SilentlyContinue)) {
    W 'starting Edge'
    Start-Process 'msedge.exe' -ArgumentList 'about:blank' -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 4
  }
  foreach ($p in (Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })) {
    $targets += [pscustomobject]@{ Name = 'Edge'; Handle = $p.MainWindowHandle }
  }
  # Chrome (may not be installed)
  $chrome = @(@('C:\Program Files\Google\Chrome\Application\chrome.exe', 'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe') | Where-Object { Test-Path $_ })
  if ($chrome.Count -gt 0) {
    if (-not (Get-Process chrome -ErrorAction SilentlyContinue)) {
      W 'starting Chrome'
      Start-Process $chrome[0] -ArgumentList 'about:blank' -ErrorAction SilentlyContinue
      Start-Sleep -Seconds 5
    }
    foreach ($p in (Get-Process chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })) {
      $targets += [pscustomobject]@{ Name = 'Chrome'; Handle = $p.MainWindowHandle }
    }
  } else {
    Issue 'Chrome 未安装，跳过（不影响其它应用验收）'
  }
  # VS Code
  $codeExe = "$env:LOCALAPPDATA\Programs\Microsoft VS Code\Code.exe"
  if (Test-Path $codeExe) {
    if (-not (Get-Process Code -ErrorAction SilentlyContinue)) {
      W 'starting VS Code'
      Start-Process $codeExe -ArgumentList $Root
      Start-Sleep -Seconds 6
    }
    foreach ($p in (Get-Process Code -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })) {
      $targets += [pscustomobject]@{ Name = 'VS Code'; Handle = $p.MainWindowHandle }
    }
  } else {
    Issue 'VS Code 未安装，跳过'
  }
  # Office Word
  $wordExe = 'C:\Program Files\Microsoft Office\root\Office16\WINWORD.EXE'
  if (Test-Path $wordExe) {
    if (-not (Get-Process WINWORD -ErrorAction SilentlyContinue)) {
      W 'starting Word'
      Start-Process $wordExe -ArgumentList '/n' -ErrorAction SilentlyContinue
      Start-Sleep -Seconds 8
    }
    foreach ($p in (Get-Process WINWORD -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })) {
      $targets += [pscustomobject]@{ Name = 'Word'; Handle = $p.MainWindowHandle }
    }
  } else {
    Issue 'Word 未安装，跳过'
  }
  # Explorer
  try {
    $shell = New-Object -ComObject Shell.Application
    $shell.Open($Root)
    Start-Sleep -Seconds 2
  } catch { W "explorer open failed: $($_.Exception.Message)" }
  foreach ($h in (Get-ExplorerWindows)) {
    $targets += [pscustomobject]@{ Name = 'Explorer'; Handle = $h }
  }
  return $targets
}

function Start-App {
  param([string]$LogOut = '', [string]$LogErr = '')
  if (-not $LogOut) { $LogOut = $appLog }
  if (-not $LogErr) { $LogErr = $appErr }
  $env:LIFELOG_SAMPLE_LOG = '1'
  switch ($Mode) {
    'dev-built' {
      return Start-Process -FilePath (Join-Path $Root 'node_modules\electron\dist\electron.exe') `
        -ArgumentList '.', '--no-sandbox', "--user-data-dir=$userData" `
        -WorkingDirectory $Root -PassThru `
        -RedirectStandardOutput $LogOut -RedirectStandardError $LogErr
    }
    'packaged' {
      $exe = Join-Path $Root 'release-v206\win-unpacked\Family Inventory.exe'
      if (-not (Test-Path $exe)) { throw "packaged exe not found: $exe" }
      return Start-Process -FilePath $exe -ArgumentList '--no-sandbox', "--user-data-dir=$userData" -PassThru `
        -RedirectStandardOutput $LogOut -RedirectStandardError $LogErr
    }
    'vite-dev' {
      $env:DEV = 'true'
      return Start-Process -FilePath (Join-Path $Root 'node_modules\electron\dist\electron.exe') `
        -ArgumentList '.', '--no-sandbox', "--user-data-dir=$userData" `
        -WorkingDirectory $Root -PassThru `
        -RedirectStandardOutput $LogOut -RedirectStandardError $LogErr
    }
  }
}

function Count-Log($pattern, $file = '') {
  if (-not $file) { $file = $appLog }
  if (-not (Test-Path $file)) { return 0 }
  return (Select-String -Path $file -Pattern $pattern -SimpleMatch -ErrorAction SilentlyContinue | Measure-Object).Count
}

function Get-AllAppProcs {
  # electron (dev/vite) + packaged product exe + helper
  return @(Get-Process -Name electron, win-event, 'Family Inventory' -ErrorAction SilentlyContinue)
}

function Get-HelperProcs {
  return @(Get-Process win-event -ErrorAction SilentlyContinue)
}

function Get-ElectronTree([int]$mainPid) {
  $all = Get-CimInstance Win32_Process -Filter "Name='electron.exe'" -ErrorAction SilentlyContinue
  if (-not $all) { return @() }
  $ids = @($mainPid)
  for ($i = 0; $i -lt 3; $i++) {
    foreach ($p in $all) {
      if ($ids -contains [int]$p.ParentProcessId -and -not ($ids -contains [int]$p.ProcessId)) { $ids += [int]$p.ProcessId }
    }
  }
  return $ids
}

# ---------------- main ----------------
W "=== acceptance mode=$Mode minutes=$Minutes switchMs=$SwitchMs root=$Root"
W "app stdout -> $appLog"

# Pre-flight: this harness must own the machine exclusively, otherwise
# leftover processes from a previous run corrupt every leftover/restart metric.
$stale = Get-AllAppProcs
if ($stale.Count -gt 0) {
  W ("pre-flight: killing stale processes: " + (($stale | ForEach-Object { "$($_.ProcessName)#$($_.Id)" }) -join ','))
  $stale | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 3
}
$stale2 = Get-AllAppProcs
if ($stale2.Count -gt 0) { Issue ("预清理后仍存在进程: " + (($stale2 | ForEach-Object { "$($_.ProcessName)#$($_.Id)" }) -join ',')) }
else { W 'pre-flight: no electron/win-event process running' }

$targets = @()
if ($Silent) {
  W 'SILENT: 不启动目标程序、不抢占前台窗口，仅采集自然产生的窗口事件'
} else {
  $targets = Ensure-Targets
  if ($targets.Count -eq 0) { Issue '没有可用目标窗口，切换测试无效' }
  W ("targets: " + (($targets | ForEach-Object { "$($_.Name)@$($_.Handle)" }) -join ', '))
}

# Pre-seed settings so that closing the main window really quits (real user "quit" flow),
# otherwise the app hides to tray or shows a confirm dialog.
New-Item -ItemType Directory -Force -Path $userData | Out-Null
$settingsJson = '{"closeAction":"quit"}'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $userData 'settings.json'), $settingsJson, $utf8NoBom)
$appNameDir = Join-Path $userData 'family-inventory'
New-Item -ItemType Directory -Force -Path $appNameDir | Out-Null
[System.IO.File]::WriteAllText((Join-Path $appNameDir 'settings.json'), $settingsJson, $utf8NoBom)
# remove any stale Chromium singleton lock left by a previous interrupted run
foreach ($f in @('SingletonLock', 'SingletonCookie', 'SingletonSocket')) {
  $p = Join-Path $userData $f
  if (Test-Path $p) { Remove-Item -Force $p -ErrorAction SilentlyContinue }
}

$vite = $null
$script:viteStart = $null
if ($Mode -eq 'vite-dev') {
  $script:viteStart = Get-Date
  $viteLog = Join-Path $outDir "vite-$stamp.log"
  $vite = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "npx vite > `"$viteLog`" 2>&1" -PassThru -WindowStyle Hidden -WorkingDirectory $Root
  $ready = $false
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 500
    try { $r = Invoke-WebRequest -Uri 'http://localhost:5173' -TimeoutSec 2 -UseBasicParsing; if ($r.StatusCode -eq 200) { $ready = $true; break } } catch { }
  }
  W "vite dev server ready=$ready"
  if (-not $ready) { Issue 'vite dev server 未就绪' }
}

$app = Start-App
W "app pid=$($app.Id)"
$startOk = $false
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 500
  $lc = Count-Log '[lifelog]'
  if ($lc -gt 0) { $startOk = $true; break }
  if ($app.HasExited) { break }
}
W "app started=$(-not $app.HasExited) lifelog-lines=$(Count-Log '[lifelog]') sample-lines=$(Count-Log '[lifelog-sample]')"
if (-not $startOk) { Issue '未观察到 LifeLog 启动日志' }
$exeProc = Get-HelperProcs
W ("win-event children: " + (($exeProc | ForEach-Object { "$($_.Id)($([math]::Round($_.WorkingSet64/1MB,1))MB)" }) -join ','))
if ($exeProc.Count -eq 0) { Issue '未见 win-event.exe 辅助进程' }
if ($exeProc.Count -ne 1) { Issue "启动后 win-event 进程数异常(应为1): $($exeProc.Count)" }

# soak
$soakStart = Get-Date
$endAt = $soakStart.AddMinutes($Minutes)
$samplesAtSoakStart = Count-Log '[lifelog-sample]'
$iter = 0
$mainCpuPrev = $app.TotalProcessorTime.TotalSeconds
$exeCpuPrev = 0
$exeProc | ForEach-Object { $exeCpuPrev += $_.TotalProcessorTime.TotalSeconds }
$prevMetricAt = Get-Date
$cores = [Environment]::ProcessorCount
$notResponding = 0
$exeRestartDetected = 0
$initialExeIds = @($exeProc | ForEach-Object { $_.Id })

while ((Get-Date) -lt $endAt) {
  if (-not $Silent -and $targets.Count -gt 0) {
    $t = $targets[$iter % $targets.Count]
    [void](Activate $t.Handle)
  }
  $iter++
  Start-Sleep -Milliseconds $SwitchMs

  if (((Get-Date) - $prevMetricAt).TotalSeconds -ge 30) {
    $prevMetricAt = Get-Date
    try { $app.Refresh() } catch { }
    $alive = -not $app.HasExited
    if (-not $alive) { Issue "主进程已退出 (exit=$($app.ExitCode))"; break }
    $responding = $true
    try { $responding = $app.Responding } catch { }
    if (-not $responding) { $notResponding++ }
    $cur = $app.TotalProcessorTime.TotalSeconds
    $mainPct = [math]::Round((($cur - $mainCpuPrev) / 30) / $cores * 100, 2)
    $mainCpuPrev = $cur
    $helpers = Get-HelperProcs
    $exeCpu = 0
    foreach ($hp in $helpers) { try { $exeCpu += $hp.TotalProcessorTime.TotalSeconds } catch { } }
    $exePct = [math]::Round((($exeCpu - $exeCpuPrev) / 30) * 100, 2)
    $exeCpuPrev = $exeCpu
    if ($helpers.Count -gt 0) {
      $newIds = @($helpers | Where-Object { $initialExeIds -notcontains $_.Id })
      if ($newIds.Count -gt 0) { $exeRestartDetected++; $initialExeIds = @($helpers | ForEach-Object { $_.Id }) }
    }
    $exeMem = 0
    foreach ($hp in $helpers) { $exeMem += $hp.WorkingSet64 }
    $tree = Get-ElectronTree $app.Id
    W ("METRIC t+{0}s mainCpu={1}% mainMem={2}MB exeCpu={3}% exeMem={4}MB exeCount={5} electronProcs={6} responding={7} samples={8} changes={9} fg={10}" -f `
      [int]((Get-Date) - $soakStart).TotalSeconds, $mainPct, [math]::Round($app.WorkingSet64/1MB,1), $exePct, [math]::Round($exeMem/1MB,1), $helpers.Count, $tree.Count, $responding, (Count-Log '[lifelog-sample]'), (Count-Log '[lifelog]'), (Get-WindowTitle ([AccFg]::GetForegroundWindow())))
  }
}

$soakSamples = Count-Log '[lifelog-sample]'
$soakChanges = Count-Log '[lifelog]'
$soakSamplesNew = $soakSamples - $samplesAtSoakStart
$expectedPolls = [int][math]::Floor($Minutes * 60 / 2)  # pollIntervalMs = 2000
$errLines = 0
if (Test-Path $appErr) { $errLines = @(Get-Content $appErr -ErrorAction SilentlyContinue).Count }
W "soak done: samples=$soakSamples (+$soakSamplesNew in soak) changes=$soakChanges notRespondingTicks=$notResponding exeRestartTicks=$exeRestartDetected switches=$iter expectedPolls=$expectedPolls appErrLines=$errLines"

# graceful stop
$exeBeforeQuit = @(Get-HelperProcs)
$quitAt = Get-Date
[void]$app.CloseMainWindow()
$exited = $app.WaitForExit(20000)
$quitMs = [int]((Get-Date) - $quitAt).TotalMilliseconds
W "graceful quit: exited=$exited code=$($app.ExitCode) in ${quitMs}ms"
if (-not $exited) { Issue '关闭主窗口后进程 20s 内未退出' }
# helper exits asynchronously: poll up to 8s instead of a fixed 1.5s sleep
$exeAfterQuit = @()
$helperGoneMs = -1
for ($i = 0; $i -lt 80; $i++) {
  $exeAfterQuit = @(Get-HelperProcs)
  if ($exeAfterQuit.Count -eq 0) { $helperGoneMs = [int]((Get-Date) - $quitAt).TotalMilliseconds; break }
  Start-Sleep -Milliseconds 100
}
W ("win-event before quit={0} after quit={1} helperGoneMs={2}" -f $exeBeforeQuit.Count, $exeAfterQuit.Count, $helperGoneMs)
if ($exeAfterQuit.Count -gt 0) { Issue ("退出后残留 win-event 进程: " + ($exeAfterQuit.Id -join ',')) }
$electronLeft = @(Get-Process -Name electron, 'Family Inventory' -ErrorAction SilentlyContinue)
W "leftover electron/app processes: $($electronLeft.Count)"
if ($electronLeft.Count -gt 0) { Issue ("退出后残留 electron 进程: " + ($electronLeft.Id -join ',')) }

# restart + resume (separate log file: redirect to the same file would truncate run 1)
$appLogLen = (Get-Item $appLog).Length
$app2 = Start-App -LogOut $appLog2 -LogErr $appErr2
W "restart pid=$($app2.Id)"
$resumed = $false
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 500
  $rs = Count-Log '[lifelog-sample]' $appLog2
  if ($rs -gt 0) { $resumed = $true; break }
}
$restartSamples = Count-Log '[lifelog-sample]' $appLog2
W "restart resume samples=$restartSamples"
if (-not $resumed) { Issue '重启后未恢复采集' }
$exe1 = @(Get-HelperProcs)
W ("restart win-event count=$($exe1.Count) ids=" + (($exe1 | ForEach-Object { $_.Id }) -join ','))
if ($exe1.Count -ne 1) { Issue "重启后 win-event 进程数异常: $($exe1.Count)" }
[void]$app2.CloseMainWindow()
$exited2 = $app2.WaitForExit(20000)
$exeAfter2 = @()
for ($i = 0; $i -lt 80; $i++) {
  $exeAfter2 = @(Get-HelperProcs)
  if ($exeAfter2.Count -eq 0) { break }
  Start-Sleep -Milliseconds 100
}
W "second quit: exited=$exited2 leftoverWinEvent=$($exeAfter2.Count)"
if ($exeAfter2.Count -gt 0) { Issue '二次退出后仍有 win-event 残留' }

if ($vite) { try { Stop-Process -Id $vite.Id -Force -ErrorAction SilentlyContinue } catch { } }
if ($script:viteStart) {
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*vite*' -and $_.CreationDate -gt $script:viteStart } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch { } }
}
# close Word / explorer windows opened by this harness
foreach ($t in $targets) {
  if ($t.Name -eq 'Word') { Get-Process WINWORD -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -eq $t.Handle } | ForEach-Object { try { [void]$_.CloseMainWindow() } catch { } } }
}

# analyze sample log with node
$analysis = Join-Path $outDir "analysis-$Mode-$stamp.json"
& node (Join-Path $Root 'lifelog\tests\analyze-samples.js') $appLog $analysis 2>&1 | ForEach-Object { W "ANALYZE $_" }

$summary = [pscustomobject]@{
  mode = $Mode
  silent = [bool]$Silent
  minutes = $Minutes
  switchMs = $SwitchMs
  targets = @($targets | ForEach-Object { $_.Name })
  expectedPolls = $expectedPolls
  soakSamplesNew = $soakSamplesNew
  appErrLines = $errLines
  appExitCode = $app.ExitCode
  gracefulQuitMs = $quitMs
  soakSamples = $soakSamples
  soakChanges = $soakChanges
  switches = $iter
  notRespondingTicks = $notResponding
  exeRestartTicks = $exeRestartDetected
  leftoverWinEventAfterQuit = $exeAfterQuit.Count
  leftoverElectronAfterQuit = $electronLeft.Count
  restartResumedSamples = $restartSamples
  issues = $script:issues
  appLog = $appLog
  acceptanceLog = $logPath
  analysisFile = $analysis
}
$summary | ConvertTo-Json -Depth 5 | Set-Content -Path $summaryPath -Encoding UTF8
W "=== SUMMARY ==="
W ($summary | ConvertTo-Json -Depth 5)
W "=== issues: $($script:issues.Count) ==="

# remove the throwaway userData (Chromium cache) to keep the workspace small
try { Remove-Item -Recurse -Force $userData -ErrorAction SilentlyContinue } catch { }
W "cleaned userData: $userData"
