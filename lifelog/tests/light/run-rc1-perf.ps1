param([string]$LogName='13b-rc1')
$ErrorActionPreference='Stop'
$root=(Resolve-Path '.').Path
$logs=Join-Path $root ('lifelog\tests\logs\'+$LogName)
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$dir=Join-Path $env:TEMP ('b2-'+[guid]::NewGuid())
New-Item -ItemType Directory -Force -Path "$dir\watch" | Out-Null
[IO.File]::WriteAllText("$logs\profile.txt",$dir)
Start-Transcript -LiteralPath "$logs\run.log" -Force | Out-Null
try {
 Copy-Item -LiteralPath 'release-3.0.0-light-rc1\win-unpacked' -Destination "$dir\app" -Recurse
 Get-ChildItem "$dir\app" -Filter *.exe -Recurse | ForEach-Object {icacls $_.FullName /setintegritylevel Medium | Out-Null}
 $mock=Start-Process node -ArgumentList "lifelog/tests/light/mock-b2.cjs $dir" -WindowStyle Hidden -PassThru
 Start-Sleep -Seconds 2
 $settings=Get-Content "$dir\settings.json" -Raw | ConvertFrom-Json
 $settings.lifelogVision.enabled=$false
 [IO.File]::WriteAllText("$dir\settings.json",($settings|ConvertTo-Json -Depth 20),[Text.UTF8Encoding]::new($false))
 $port=Get-Content "$dir\port"
 $app=Start-Process "$dir\app\Family Inventory.exe" -ArgumentList "--user-data-dir=$dir" -WindowStyle Normal -PassThru
 Start-Sleep -Seconds 6
 $app.Refresh();if(!$app.CloseMainWindow() -or !$app.WaitForExit(10000)){throw 'Test UI did not close'}
 $edge=Start-Process 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' -ArgumentList "--user-data-dir=$dir\edge --no-first-run --no-default-browser-check --disable-background-networking http://127.0.0.1:$port/inventory.js" -WindowStyle Normal -PassThru
 $clock=[Diagnostics.Stopwatch]::StartNew();$stream=[IO.StreamWriter]::new("$logs\perf.csv");$stream.AutoFlush=$true
 try{while($clock.Elapsed.TotalSeconds -lt 1810){
  Set-Content "$dir\watch\test.txt" "fixture $([int]$clock.Elapsed.TotalSeconds)"
  $tasks=@(Get-Process -Name 'lifelog-service','browser-probe','Family Inventory' -ErrorAction SilentlyContinue|Where-Object {$_.Path -like "$dir\app\*"})
  if(!$tasks.Count){throw 'Background exited'}
  foreach($t in $tasks){$stream.WriteLine("$($clock.ElapsedMilliseconds),$($t.ProcessName),$($t.Id),$($t.WorkingSet64),$($t.PrivateMemorySize64),$($t.CPU)")}
  Start-Sleep -Seconds 10
 }}finally{$stream.Dispose()}
 Set-Content "$logs\result.txt" 'completed 1810 seconds; screenshot and analysis disabled to avoid capturing unrelated screens'
}catch{$_|Out-String|Set-Content "$logs\error.txt";throw}finally{
 if(Test-Path "$dir\inventory.db"){node -e "const c=require('./lifelog/background/control-client');c.requestControl({pipeName:c.pipeNameForDataDir(process.argv[1]),command:'shutdown'}).catch(()=>{})" $dir}
 if($edge -and !$edge.HasExited){$edge.CloseMainWindow()|Out-Null}
 if($mock -and !$mock.HasExited){Stop-Process -Id $mock.Id -ErrorAction SilentlyContinue}
 Stop-Transcript|Out-Null
}
