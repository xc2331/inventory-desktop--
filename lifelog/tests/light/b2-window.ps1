Add-Type -AssemblyName System.Windows.Forms
$win=New-Object Windows.Forms.Form
$win.Text='LifeLog B2 Inventory filtering - inventory.js - Visual Studio Code fixture'
$win.Width=760
$win.Height=460
$text=New-Object Windows.Forms.Label
$text.Text="Inventory filtering | Review inventory.js`r`n`r`nconst available = rows.filter(row => row.stock > 0)"
$text.Dock='Fill'
$text.Font=New-Object Drawing.Font('Consolas',15)
$win.Controls.Add($text)
$win.add_Shown({$win.Activate()})
$timer=New-Object Windows.Forms.Timer
$timer.Interval=147000
$timer.add_Tick({$win.Close()})
$timer.Start()
[void]$win.ShowDialog()
