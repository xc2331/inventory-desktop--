$ErrorActionPreference='Stop'
& native\lifelog-service\build.cmd
if($LASTEXITCODE){exit $LASTEXITCODE}
& powershell.exe -ExecutionPolicy Bypass -File native/browser-probe/build.ps1
if($LASTEXITCODE){exit $LASTEXITCODE}
$previousTemp=$env:TEMP
$previousTmp=$env:TMP
$scratch=New-Item -ItemType Directory -Force -Path native/lifelog-service/bin/vite-temp
try {
  $env:TEMP=$scratch.FullName
  $env:TMP=$scratch.FullName
  & npm.cmd run build
} finally {
  $env:TEMP=$previousTemp
  $env:TMP=$previousTmp
}
if($LASTEXITCODE){exit $LASTEXITCODE}
& node_modules\.bin\electron-builder.cmd --win --dir --publish never '-c.directories.output=release-3.0.0-light-b2' '-c.win.signAndEditExecutable=false'
if($LASTEXITCODE){exit $LASTEXITCODE}
Copy-Item native/lifelog-service/bin/lifelog-service.exe release-3.0.0-light-b2/win-unpacked/
Get-ChildItem release-3.0.0-light-b2\win-unpacked -Filter *.exe -Recurse | ForEach-Object {
  icacls $_.FullName /setintegritylevel Medium
  if($LASTEXITCODE){exit $LASTEXITCODE}
}
