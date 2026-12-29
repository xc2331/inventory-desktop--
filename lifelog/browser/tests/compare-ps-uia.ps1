# Compare the DailyBee (PowerShell + UIAutomationClient) address-bar query against our C++ probe
# on the same HWND. ASCII only.
param([long]$Hwnd)
$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

if (-not $Hwnd -or $Hwnd -eq 0) {
  Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class FG { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }
"@
  $Hwnd = [int64][FG]::GetForegroundWindow()
}
"Hwnd = $Hwnd"

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$AE = [System.Windows.Automation.AutomationElement]

$root = $null
try { $root = $AE::FromHandle([IntPtr]$Hwnd) } catch { "FromHandle failed: $_" }
if ($root -ne $null) {
  "root: name='$($root.Current.Name)' class='$($root.Current.ClassName)' type=$($root.Current.ControlType.ProgrammaticName) childCount=$($root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition).Count)"
  $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  "descendants (raw view) = $($all.Count)"
  $shown = 0
  foreach ($e in $all) {
    if ($shown -ge 25) { break }
    "  raw[$shown] type=$($e.Current.ControlType.ProgrammaticName) name='$($e.Current.Name)' class='$($e.Current.ClassName)' id='$($e.Current.AutomationId)' off=$($e.Current.IsOffscreen)"
    $shown++
  }
  $editCond = New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
  $edits = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editCond)
  "edits (control view) = $($edits.Count)"
  foreach ($e in $edits) {
    $val = $null
    try {
      $vp = $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
      $val = $vp.Current.Value
    } catch { $val = "<no value pattern>" }
    "  edit name='$($e.Current.Name)' id='$($e.Current.AutomationId)' value='$val'"
  }
}
