# Simulate real user activity for the LifeLog capture test.
# Phase 1: cycle the foreground window among running apps.
# Phase 2: create a window-title change (notepad + SendKeys) to exercise EVENT_OBJECT_NAMECHANGE.
# ASCII-only on purpose: Windows PowerShell 5 reads .ps1 as ANSI without BOM.
param(
  [int]$Cycles = 3,
  [int]$IntervalMs = 1200,
  [string]$Names = 'msedge,Code,Cherry Studio,TRAE SOLO CN,SystemSettings,explorer'
)

$ErrorActionPreference = 'Continue'

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class LifelogFg {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, int dwFlags, int dwExtraInfo);
}
"@

function Activate-Window([IntPtr]$h) {
  if ($h -eq [IntPtr]::Zero) { return $false }
  # ALT tap: grants foreground rights to the calling process
  [LifelogFg]::keybd_event(0x12, 0, 0, 0)
  [LifelogFg]::keybd_event(0x12, 0, 2, 0)
  if ([LifelogFg]::IsIconic($h)) { [LifelogFg]::ShowWindow($h, 9) | Out-Null }
  $ok = [LifelogFg]::SetForegroundWindow($h)
  Start-Sleep -Milliseconds 60
  return $ok
}

$targets = $Names.Split(',') | ForEach-Object { $_.Trim() }
$list = @()
foreach ($t in $targets) {
  $procs = Get-Process -Name $t -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }
  foreach ($p in $procs) { $list += [pscustomobject]@{ Name = $p.ProcessName; Id = $p.Id; Handle = $p.MainWindowHandle; Title = $p.MainWindowTitle } }
}
if ($list.Count -eq 0) { Write-Host 'no target windows found'; exit 1 }
Write-Host ("targets: " + (($list | ForEach-Object { "$($_.Name)#$($_.Id)" }) -join ', '))

for ($c = 1; $c -le $Cycles; $c++) {
  foreach ($w in $list) {
    $ok = Activate-Window $w.Handle
    $fgTitle = (Get-Process -Id (Get-Process | Where-Object { $_.MainWindowHandle -eq [LifelogFg]::GetForegroundWindow() } | Select-Object -First 1 -ExpandProperty Id) -ErrorAction SilentlyContinue).MainWindowTitle
    Write-Host ("cycle $c -> $($w.Name) switch=$ok fg=$fgTitle")
    Start-Sleep -Milliseconds $IntervalMs
  }
}

# Phase 2: title change test. A helper console window changes its own title repeatedly,
# which is a real EVENT_OBJECT_NAMECHANGE on the foreground window.
try {
  $tickerScript = Join-Path $PSScriptRoot 'title-ticker.ps1'
  $ticker = Start-Process powershell.exe -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $tickerScript -PassThru
  Start-Sleep -Milliseconds 1500
  $tw = Get-Process -Id $ticker.Id -ErrorAction SilentlyContinue
  if ($tw -and $tw.MainWindowHandle -ne 0) {
    [void](Activate-Window $tw.MainWindowHandle)
    Write-Host ("ticker window: " + $tw.MainWindowTitle)
  } else {
    Write-Host 'ticker window not found'
  }
  Start-Sleep -Milliseconds 6000
  Write-Host ("ticker title now: " + (Get-Process -Id $ticker.Id -ErrorAction SilentlyContinue).MainWindowTitle)
  Stop-Process -Id $ticker.Id -Force -ErrorAction SilentlyContinue
  Write-Host 'ticker closed'
} catch {
  Write-Host ("title test failed: " + $_.Exception.Message)
}

# Leave the original foreground restored to VS Code when possible
$back = $list | Where-Object { $_.Name -eq 'Code' } | Select-Object -First 1
if ($back) { [void](Activate-Window $back.Handle) }
Write-Host 'done'
