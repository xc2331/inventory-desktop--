# LifeLog task05 test harness - shared helpers (ASCII only: PS5 mis-parses BOM-less UTF-8)
# Dot-source: . "$PSScriptRoot\harness.ps1"
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms

if (-not ([System.Management.Automation.PSTypeName]'LLWin').Type) {
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class LLWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();

  public static string Title(IntPtr h) {
    var sb = new StringBuilder(512);
    GetWindowText(h, sb, 512);
    return sb.ToString();
  }
  public static uint Pid(IntPtr h) { uint p = 0; GetWindowThreadProcessId(h, out p); return p; }

  public static List<IntPtr> WindowsOf(uint pid, bool requireTitle) {
    var list = new List<IntPtr>();
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p == pid && IsWindowVisible(h)) {
        if (!requireTitle || Title(h).Length > 0) list.Add(h);
      }
      return true;
    }, IntPtr.Zero);
    return list;
  }

  // AttachThreadInput trick: SetForegroundWindow is rejected for non-foreground callers
  public static bool ForceForeground(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9);
    ShowWindow(h, 5);
    IntPtr fg = GetForegroundWindow();
    uint pidFg;
    uint tidFg = GetWindowThreadProcessId(fg, out pidFg);
    uint tidMe = GetCurrentThreadId();
    AttachThreadInput(tidMe, tidFg, true);
    try {
      BringWindowToTop(h);
      SetForegroundWindow(h);
    } finally {
      AttachThreadInput(tidMe, tidFg, false);
    }
    System.Threading.Thread.Sleep(250);
    return GetForegroundWindow() == h;
  }
}
"@
}

function Get-ForegroundInfo {
  $h = [LLWin]::GetForegroundWindow()
  $pid_ = [LLWin]::Pid($h)
  [pscustomobject]@{ Hwnd = [int64]$h; Pid = [int64]$pid_; Title = [LLWin]::Title($h) }
}

function Focus-Window([int64]$hwnd) {
  return [LLWin]::ForceForeground([IntPtr]$hwnd)
}

function Close-Window([int64]$hwnd) {
  # WM_CLOSE = 0x0010: ask politely instead of killing the browser process
  return [LLWin]::PostMessage([IntPtr]$hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
}

function Send-Keys([string]$keys, [int]$settleMs = 700) {
  [System.Windows.Forms.SendKeys]::SendWait($keys)
  Start-Sleep -Milliseconds $settleMs
}

function Get-BrowserWindows([string]$procName = 'msedge') {
  $procs = Get-Process -Name $procName -ErrorAction SilentlyContinue
  $out = @()
  foreach ($p in $procs) {
    foreach ($h in [LLWin]::WindowsOf([uint32]$p.Id, $true)) {
      $t = [LLWin]::Title($h)
      if ($t -eq '') { continue }
      $out += [pscustomobject]@{ Hwnd = [int64]$h; Pid = [int64]$p.Id; Title = $t; Class = '' }
    }
  }
  return $out
}

function Get-BrowserPids([string]$procName = 'msedge') {
  return @(Get-Process -Name $procName -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.Id })
}

# Only windows owned by processes that appeared after the snapshot: isolates the test instance
function Get-WindowsOfNewPids([int[]]$beforePids, [string]$procName = 'msedge') {
  $out = @()
  foreach ($p in (Get-Process -Name $procName -ErrorAction SilentlyContinue)) {
    if ($beforePids -contains [int]$p.Id) { continue }
    foreach ($h in [LLWin]::WindowsOf([uint32]$p.Id, $true)) {
      $t = [LLWin]::Title($h)
      if ($t -eq '') { continue }
      $out += [pscustomobject]@{ Hwnd = [int64]$h; Pid = [int64]$p.Id; Title = $t }
    }
  }
  return $out
}

# ---------- browser-probe process (JSONL over stdin/stdout) ----------

function Start-Probe {
  param([string]$Exe = (Join-Path $PSScriptRoot '..\..\..\native\browser-probe\bin\browser-probe.exe'))
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = (Resolve-Path $Exe).Path
  $psi.Arguments = '--verbose'
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $p = [System.Diagnostics.Process]::Start($psi)
  $script:ProbeProc = $p
  $script:ProbeSeq = 0
  $hello = Read-ProbeLine -TimeoutMs 5000
  return [pscustomobject]@{ Proc = $p; Hello = $hello }
}

function Read-ProbeLine {
  param([int]$TimeoutMs = 5000)
  $task = $script:ProbeProc.StandardOutput.ReadLineAsync()
  if (-not $task.Wait($TimeoutMs)) { throw "probe stdout timeout (${TimeoutMs}ms)" }
  $line = $task.Result
  if ($null -eq $line) { throw 'probe stdout closed' }
  return ($line | ConvertFrom-Json)
}

function Invoke-Probe {
  param([int64]$Hwnd = 0, [int]$TimeoutMs = 5000)
  $script:ProbeSeq++
  $id = $script:ProbeSeq
  $cmd = @{ cmd = 'probe'; id = $id; hwnd = $Hwnd; timeoutMs = 1500 } | ConvertTo-Json -Compress
  $script:ProbeProc.StandardInput.WriteLine($cmd)
  $script:ProbeProc.StandardInput.Flush()
  $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  while ([DateTime]::UtcNow -lt $deadline) {
    $msg = Read-ProbeLine -TimeoutMs 2000
    if ($msg.type -eq 'probe' -and $msg.id -eq $id) { return $msg }
    # other message types (heartbeat-less protocol) are ignored
  }
  throw 'probe reply timeout'
}

function Stop-Probe {
  if ($script:ProbeProc -and -not $script:ProbeProc.HasExited) {
    try { $script:ProbeProc.StandardInput.WriteLine('{"cmd":"shutdown"}'); $script:ProbeProc.StandardInput.Flush() } catch { }
    if (-not $script:ProbeProc.WaitForExit(3000)) { try { $script:ProbeProc.Kill() } catch { } }
  }
}

function Get-ProbeStderr {
  if ($script:ProbeProc) { return $script:ProbeProc.StandardError.ReadToEnd() }
  return ''
}

# ---------- logging ----------

$script:LogPath = $null
function Set-Log {
  param([string]$Path)
  $script:LogPath = $Path
  $dir = Split-Path -Parent $Path
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  Set-Content -Path $Path -Value '' -Encoding UTF8
}

function Write-Event {
  param([string]$Name, [hashtable]$Data = @{})
  $rec = [ordered]@{ ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); event = $Name }
  foreach ($k in $Data.Keys) { $rec[$k] = $Data[$k] }
  $json = $rec | ConvertTo-Json -Compress -Depth 6
  if ($script:LogPath) { Add-Content -Path $script:LogPath -Value $json -Encoding UTF8 }
  Write-Host $json
}
