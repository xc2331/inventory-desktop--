$ErrorActionPreference='Stop'
$folder=(Resolve-Path release-3.0.0-light\portable\win-unpacked).Path
$dir=Join-Path $env:TEMP ("light-"+[guid]::NewGuid())
$watch=New-Item -Type Directory -Path "$dir\watch" -Force
[IO.File]::WriteAllText("$dir\settings.json",(@{lifelogFileWatchRoots=@($watch.FullName)}|ConvertTo-Json))
Write-Output $dir
Copy-Item -LiteralPath $folder -Destination "$dir\app" -Recurse
$folder="$dir\app"
function Invoke-LightControl($command){
 node -e "const c=require('./lifelog/background/control-client');c.requestControl({pipeName:c.pipeNameForDataDir(process.argv[1]),command:process.argv[2]}).then(x=>console.log(JSON.stringify(x)))" $dir $command
}
function Close-LightUI {
 for($j=0;$j -lt 50;$j++){
  $ui=Get-Process -Name 'Family Inventory' -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq "$folder\Family Inventory.exe" -and $_.MainWindowHandle -ne [IntPtr]::Zero}
  if($ui){break}
  Start-Sleep -Milliseconds 300
 }
 if(@($ui).Count -ne 1){
 Get-Process -Name '*Inventory*','lifelog-service' -ErrorAction SilentlyContinue | Format-List Id,Path,MainWindowHandle,MainWindowTitle
 throw 'UI missing or duplicate'}
 Start-Sleep -Seconds 2
 if(!$ui.CloseMainWindow() -or !$ui.WaitForExit(10000)){throw 'UI exit failed'}
}
Start-Process -FilePath "$folder\Family Inventory.exe" -ArgumentList "--user-data-dir=`"$dir`"" -WindowStyle Normal
Start-Sleep -Seconds 6
$status=Invoke-LightControl status
$status
$service=Get-Process -Id ($status|ConvertFrom-Json).pid
Close-LightUI
$cpu=$service.CPU
$begin=Get-Date
for($i=0;$i -le 30;$i++){
 Set-Content -LiteralPath "$watch\work.txt" -Value "work $i"
 $service.Refresh()
 $count=@(Get-Process -Name 'Family Inventory','node','lifelog-service' -ErrorAction SilentlyContinue | Where-Object {$_.Path -like "$folder\*"}).Count
 "$i $count $($service.WorkingSet64) $($service.PrivateMemorySize64)"
 Start-Sleep -Seconds 10
}
$service.Refresh()
100*($service.CPU-$cpu)/((Get-Date)-$begin).TotalSeconds/[Environment]::ProcessorCount
foreach($cycle in 1..5){
 Invoke-LightControl show
 Close-LightUI
}
Invoke-LightControl shutdown
$service.WaitForExit(5000)
