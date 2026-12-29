param([ValidatePattern('^release-[\w.-]+$')][string]$OutputDirectory='release-3.0.0-light-box')
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
$rc=Join-Path $root $OutputDirectory
$bin=Join-Path $rc 'win-unpacked'
$icon=Join-Path $root 'build\icon.ico'
$version=(Get-Content -LiteralPath "$root\package.json" -Raw|ConvertFrom-Json).version
$target=Join-Path $rc "Family-Inventory-$version-Light-Portable.exe"
$compiler=Join-Path $env:LOCALAPPDATA 'electron-builder\Cache\nsis\nsis-3.0.4.1\makensis.exe'
if(Test-Path -LiteralPath $target){throw 'Existing portable EXE will not be replaced.'}
if(!(Test-Path -LiteralPath $compiler)){throw 'The electron-builder NSIS compiler is missing.'}
foreach ($name in 'Family Inventory.exe','lifelog-service.exe','resources\app.asar','resources\app.asar.unpacked\build\icon.ico','resources\app.asar.unpacked\node_modules\better-sqlite3\build\Release\better_sqlite3.node'){
  if(!(Test-Path -LiteralPath "$bin\$name" -PathType Leaf)){throw "Missing $name"}
}
$files=Get-ChildItem -LiteralPath $bin -File -Recurse | Sort-Object FullName
$manifest=New-Object System.Text.StringBuilder
$checks=New-Object System.Text.StringBuilder
foreach($file in $files) {
  $name=$file.FullName.Substring($bin.Length+1)
  if($name -match '[\r\n"$]' -or $name -match '(^|\\)(\.env(\..*)?|settings\.json|[^\\]+\.(db|sqlite|pfx|pem|key))$'){throw "Unexpected file: $name"}
  [void]$manifest.AppendLine("$name $((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash)")
  [void]$checks.AppendLine('FileOpen $0 "$runtime\'+$name+'" r')
  [void]$checks.AppendLine('IfErrors invalid')
  [void]$checks.AppendLine('FileSeek $0 0 END $1')
  [void]$checks.AppendLine('FileClose $0')
  [void]$checks.AppendLine('StrCmp $1 "'+$file.Length+'" 0 invalid')
}
$sha=[Security.Cryptography.SHA256]::Create()
try{$digest=([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($manifest.ToString())))).Replace('-','').Substring(0,24)}finally{$sha.Dispose()}
$include=Join-Path $root 'native\lifelog-service\bin\portable-checks.nsh'
[IO.File]::WriteAllText($include,$checks.ToString(),[Text.UTF8Encoding]::new($true))
& $compiler /V2 /INPUTCHARSET UTF8 "/DVERSION=$version" "/DBRAND=$icon" "/DTARGET=$target" "/DPAYLOAD=$bin" "/DDIGEST=$digest" "/DCHECKS=$include" "$PSScriptRoot\portable-launcher.nsi"
if($LASTEXITCODE){throw "Compilation failed: $LASTEXITCODE"}
& icacls.exe $target /setintegritylevel M
if($LASTEXITCODE){throw 'Failed to mark the portable EXE at medium integrity.'}
$hash=(Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash
"$hash  $([IO.Path]::GetFileName($target))" | Set-Content -LiteralPath "$target.sha256" -Encoding ascii
[PSCustomObject]@{File=$target;Bytes=(Get-Item -LiteralPath $target).Length;SHA256=$hash;Cache="$env:LOCALAPPDATA\FamilyInventory\Runtime\$version-$digest"}|Format-List
