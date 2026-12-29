param([int]$RunnerId,[string]$Root)
try {
 Wait-Process -Id $RunnerId -ErrorAction SilentlyContinue
 node lifelog/tests/light/12c-chart.cjs $Root 2>&1 | Out-File -LiteralPath (Join-Path $Root 'chart.log') -Encoding utf8
} catch { $_ | Out-String | Set-Content -LiteralPath (Join-Path $Root 'chart-error.txt') -Encoding utf8 }
