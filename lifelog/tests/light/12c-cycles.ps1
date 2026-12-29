param([Parameter(Mandatory=$true)][string]$dir)
$ErrorActionPreference='Stop'
$pipeScript="const c=require('./lifelog/background/control-client');c.requestControl({pipeName:c.pipeNameForDataDir(process.argv[1]),command:process.argv[2]}).then(v=>console.log(JSON.stringify(v))).catch(e=>{console.error(e);process.exitCode=1})"
$out=Join-Path $dir 'cycles.csv'
for($cycle=1;$cycle -le 20;$cycle++){
 $before=node -e $pipeScript $dir status | ConvertFrom-Json
 $start=[Diagnostics.Stopwatch]::StartNew()
 node -e $pipeScript $dir show | Out-Null
 $ui=$null
 for($j=0;$j -lt 100;$j++){
  $ui=Get-Process -Name 'Family Inventory' -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq "$dir\app\Family Inventory.exe" -and $_.MainWindowHandle -ne [IntPtr]::Zero} | Select-Object -First 1
  if($ui){break}
  Start-Sleep -Milliseconds 100
 }
 if(!$ui){throw "UI not found on cycle $cycle"}
 $startup=$start.ElapsedMilliseconds
 Start-Sleep -Seconds 2
 if(!$ui.CloseMainWindow() -or !$ui.WaitForExit(12000)){throw "UI close failed on cycle $cycle"}
 Start-Sleep -Seconds 1
 $after=node -e $pipeScript $dir status | ConvertFrom-Json
 if($before.pid -ne $after.pid){throw "Backend restarted on cycle $cycle"}
 $bg=Get-Process -Id $after.pid
 "$cycle,$startup,$($after.pid),$($bg.WorkingSet64),$($bg.PrivateMemorySize64)" | Add-Content $out
}
