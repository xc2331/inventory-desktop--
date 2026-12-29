param([ValidatePattern('^release-[\w.-]+$')][string]$OutputDirectory='release-3.0.0-light-box')
$ErrorActionPreference='Stop'
$output=$OutputDirectory
if(Test-Path -LiteralPath $output){throw 'RC2 directory already exists; refusing to overwrite'}
$oldTemp=$env:TEMP;$oldTmp=$env:TMP
$scratch=New-Item -ItemType Directory -Force -Path native/lifelog-service/bin/vite-temp
try{$env:TEMP=$scratch.FullName;$env:TMP=$scratch.FullName;& npm.cmd run build}finally{$env:TEMP=$oldTemp;$env:TMP=$oldTmp}
if($LASTEXITCODE){exit $LASTEXITCODE}
& "$PSScriptRoot/assemble-light.ps1" -OutputDirectory $output
