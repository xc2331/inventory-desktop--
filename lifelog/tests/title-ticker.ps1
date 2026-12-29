# Ticker used by simulate-activity.ps1: changes its own console window title periodically,
# which triggers EVENT_OBJECT_NAMECHANGE on the foreground window.
for ($i = 1; $i -le 8; $i++) {
  $Host.UI.RawUI.WindowTitle = "LIFELOG-TITLE-$i"
  Start-Sleep -Milliseconds 700
}
