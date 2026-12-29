$ErrorActionPreference='Stop'
$dir=Join-Path $env:TEMP ("b2-"+[guid]::NewGuid())
New-Item -Type Directory -Path "$dir\watch" -Force | Out-Null
Write-Output $dir
Copy-Item -LiteralPath 'release-3.0.0-light-b2\win-unpacked' -Destination "$dir\app" -Recurse
$mock=Start-Process node -ArgumentList "lifelog/tests/light/mock-b2.cjs $dir" -WindowStyle Hidden -PassThru
$mock.Id | Set-Content "$dir\mock.pid"
Start-Sleep -Seconds 1
$port=Get-Content "$dir\port"
$env:LIFELOG_ONLY_TITLE_PREFIX='LifeLog B2 Inventory filtering'
$p=Start-Process "$dir\app\Family Inventory.exe" -ArgumentList "--user-data-dir=$dir" -WindowStyle Normal -PassThru
Start-Sleep -Seconds 5
$p.Refresh()
if(!$p.CloseMainWindow() -or !$p.WaitForExit(8000)){throw 'Window failed to close'}
$edge=Start-Process 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' -ArgumentList "--user-data-dir=$dir\edge --no-first-run --no-default-browser-check --disable-background-networking http://127.0.0.1:$port/inventory.js?private=redact" -WindowStyle Normal -PassThru
$edge.Id | Set-Content "$dir\edge.pid"
Write-Output "Edge $($edge.Id)"
$clock=[Diagnostics.Stopwatch]::StartNew()
$stream=[IO.StreamWriter]::new("$dir\perf.csv")
$stream.AutoFlush=$true
try {
 while($clock.Elapsed.TotalSeconds -lt 600){
  $tasks=@(Get-Process -Name 'lifelog-service','browser-probe','Family Inventory' -ErrorAction SilentlyContinue | Where-Object {$_.Path -like "$dir\app\*"})
  if(!$tasks.Count){break}
  foreach($t in $tasks){$stream.WriteLine("$($clock.ElapsedMilliseconds),$($t.ProcessName),$($t.Id),$($t.WorkingSet64),$($t.PrivateMemorySize64),$($t.CPU)")}
  Start-Sleep -Milliseconds 50
 }
} finally {$stream.Dispose()}
