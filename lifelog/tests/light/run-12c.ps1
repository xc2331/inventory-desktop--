$ErrorActionPreference='Stop'
$project=(Resolve-Path '.').Path
$logRoot=Join-Path $project 'lifelog\tests\logs\12c-async'
New-Item -ItemType Directory -Force -Path $logRoot | Out-Null
$dir=Join-Path $env:TEMP ('b2-'+[guid]::NewGuid())
Set-Content -LiteralPath "$logRoot\profile.txt" -Value $dir
Start-Transcript -LiteralPath "$logRoot\run.log" -Force | Out-Null
try {
New-Item -Type Directory -Path "$dir\watch" -Force | Out-Null
Write-Output $dir
Copy-Item -LiteralPath 'release-3.0.0-light-b2\win-unpacked' -Destination "$dir\app" -Recurse
Get-ChildItem "$dir\app" -Filter *.exe -Recurse | ForEach-Object { icacls $_.FullName /setintegritylevel Medium | Out-Null }
$mock=Start-Process node -ArgumentList "lifelog/tests/light/mock-b2.cjs $dir" -WindowStyle Hidden -PassThru
$mock.Id | Set-Content "$dir\mock.pid"
Start-Sleep -Seconds 2
$port=Get-Content "$dir\port"
$env:LIFELOG_ONLY_TITLE_PREFIX='LifeLog B2 Inventory filtering'
$p=Start-Process "$dir\app\Family Inventory.exe" -ArgumentList "--user-data-dir=$dir" -WindowStyle Normal -PassThru
Start-Sleep -Seconds 6
$p.Refresh()
if(!$p.CloseMainWindow() -or !$p.WaitForExit(10000)){throw 'Window failed to close'}
$edge=Start-Process 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' -ArgumentList "--user-data-dir=$dir\edge --no-first-run --no-default-browser-check --disable-background-networking http://127.0.0.1:$port/inventory.js?private=redact" -WindowStyle Normal -PassThru
$edge.Id | Set-Content "$dir\edge.pid"
$clock=[Diagnostics.Stopwatch]::StartNew()
$stream=[IO.StreamWriter]::new("$logRoot\perf.csv")
$stream.AutoFlush=$true
try {
 while($clock.Elapsed.TotalSeconds -lt 1810){
  Set-Content -LiteralPath "$dir\watch\test.txt" -Value "test $([int]$clock.Elapsed.TotalSeconds)"
  $tasks=@(Get-Process -Name 'lifelog-service','browser-probe','Family Inventory' -ErrorAction SilentlyContinue | Where-Object {$_.Path -like "$dir\app\*"})
  if(!$tasks.Count){throw 'Background exited'}
  foreach($t in $tasks){$stream.WriteLine("$($clock.ElapsedMilliseconds),$($t.ProcessName),$($t.Id),$($t.WorkingSet64),$($t.PrivateMemorySize64),$($t.CPU)")}
  Start-Sleep -Seconds 10
 }
} finally {$stream.Dispose()}
Set-Content -LiteralPath "$logRoot\result.txt" -Value 'completed 1810 seconds'
} catch {
 $_ | Out-String | Set-Content -LiteralPath "$logRoot\error.txt"
 throw
} finally {
 if(Test-Path "$dir\inventory.db") {
  node -e "const c=require('./lifelog/background/control-client');c.requestControl({pipeName:c.pipeNameForDataDir(process.argv[1]),command:'shutdown'}).catch(()=>{})" $dir
 }
 if($edge -and !$edge.HasExited){$edge.CloseMainWindow() | Out-Null}
 if($mock -and !$mock.HasExited){Stop-Process -Id $mock.Id -ErrorAction SilentlyContinue}
 Stop-Transcript | Out-Null
}
