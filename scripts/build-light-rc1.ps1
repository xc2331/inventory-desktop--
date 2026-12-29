$ErrorActionPreference='Stop'
$output='release-3.0.0-light-rc1'
if(Test-Path -LiteralPath $output){throw 'RC1 directory already exists; refusing to overwrite'}
& native/lifelog-service/build.cmd
if($LASTEXITCODE){exit $LASTEXITCODE}
& powershell.exe -ExecutionPolicy Bypass -File native/browser-probe/build.ps1
if($LASTEXITCODE){exit $LASTEXITCODE}
$oldTemp=$env:TEMP;$oldTmp=$env:TMP
$scratch=New-Item -ItemType Directory -Force -Path native/lifelog-service/bin/vite-temp
try{$env:TEMP=$scratch.FullName;$env:TMP=$scratch.FullName;& npm.cmd run build}finally{$env:TEMP=$oldTemp;$env:TMP=$oldTmp}
if($LASTEXITCODE){exit $LASTEXITCODE}
& node_modules/.bin/electron-builder.cmd --win --dir --publish never '-c.directories.output=release-3.0.0-light-rc1' '-c.win.signAndEditExecutable=false'
if($LASTEXITCODE){exit $LASTEXITCODE}
Copy-Item native/lifelog-service/bin/lifelog-service.exe "$output/win-unpacked/"
Get-ChildItem "$output/win-unpacked" -Filter *.exe -Recurse | ForEach-Object {icacls $_.FullName /setintegritylevel Medium | Out-Null;if($LASTEXITCODE){throw 'Failed to set executable integrity'}}
