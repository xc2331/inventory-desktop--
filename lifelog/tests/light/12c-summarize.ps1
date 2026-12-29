param([int]$RunnerId,[string]$Root)
$ErrorActionPreference='Stop'
try {
 Wait-Process -Id $RunnerId -ErrorAction SilentlyContinue
 $path=Join-Path $Root 'perf.csv'
 $rows=Import-Csv -Path $path -Header ms,name,pid,working,private,cpu
 $samples=@($rows | Group-Object ms | ForEach-Object {
  [pscustomobject]@{ms=[long]$_.Name;processes=$_.Count;working=($_.Group | Measure-Object -Property working -Sum).Sum;private=($_.Group | Measure-Object -Property private -Sum).Sum}
 })
 $result=[ordered]@{status=$(if(Test-Path (Join-Path $Root 'result.txt')){'completed'}else{'failed'});samples=$samples.Count;durationMs=($samples | Measure-Object ms -Maximum).Maximum;peakWorking=($samples | Measure-Object working -Maximum).Maximum;peakPrivate=($samples | Measure-Object private -Maximum).Maximum;peakProcesses=($samples | Measure-Object processes -Maximum).Maximum;note='All samples overlap parallel development and are potentially affected. CPU values are cumulative seconds per process; use PID and timestamp deltas.'}
 $result | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Root 'summary.json') -Encoding UTF8
} catch { $_ | Out-String | Set-Content -LiteralPath (Join-Path $Root 'summary-error.txt') -Encoding UTF8 }
