param([Parameter(Mandatory=$true)][ValidatePattern('^release-[\w.-]+$')][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
Push-Location $root
try {
  if(Test-Path -LiteralPath $OutputDirectory){throw 'Output directory exists. Choose a new release directory.'}
  $tool=Join-Path $env:LOCALAPPDATA 'electron-builder\Cache\winCodeSign\winCodeSign-2.6.0\rcedit-x64.exe'
  if(!(Test-Path -LiteralPath $tool)){throw 'Install the electron-builder winCodeSign resource tools before building.'}
  $version=(Get-Content package.json -Raw|ConvertFrom-Json).version
  $stage=(New-Item -ItemType Directory -Force 'native/lifelog-service/bin/portable-resources').FullName
  function Set-InventoryResource([string]$File,[string]$Description) {
    & $tool $File --set-icon build/icon.ico --set-version-string ProductName 'Family Inventory' --set-version-string CompanyName 'xc2331' --set-version-string FileDescription $Description --set-version-string InternalName ([IO.Path]::GetFileNameWithoutExtension($File)) --set-version-string OriginalFilename ([IO.Path]::GetFileName($File)) --set-file-version "$version.0" --set-product-version "$version.0"
    if($LASTEXITCODE){throw "Failed to set Windows resources for $File"}
  }
  foreach($pair in @(
    @('native/lifelog-service/bin/lifelog-service.exe','家庭物资管家 · LifeLog 采集服务'),
    @('native/browser-probe/bin/browser-probe.exe','家庭物资管家 · 浏览器采集'),
    @('native/win-event/bin-rc2/win-event.exe','家庭物资管家 · 窗口采集')
  )){
    $dst=Join-Path $stage ([IO.Path]::GetFileName($pair[0]))
    Copy-Item -LiteralPath $pair[0] -Destination $dst -Force
    Set-InventoryResource $dst $pair[1]
  }
  & node_modules/.bin/electron-builder.cmd --config scripts/rc2.cjs --win --dir --publish never "-c.directories.output=$OutputDirectory" '-c.win.signAndEditExecutable=false'
  if($LASTEXITCODE){throw 'Windows build failed'}
  $bin="$OutputDirectory/win-unpacked"
  Set-InventoryResource "$bin/Family Inventory.exe" '家庭物资管家'
  Copy-Item -LiteralPath "$stage/lifelog-service.exe" -Destination "$bin/"
  foreach($name in 'browser-probe','win-event'){
    $dir=New-Item -ItemType Directory -Force "$bin/resources/app.asar.unpacked/native/$name/bin"
    Copy-Item -LiteralPath "$stage/$name.exe" -Destination $dir.FullName -Force
  }
  & node scripts/fix-integrity.js $OutputDirectory
  if($LASTEXITCODE){throw 'Integrity adjustment failed'}
} finally { Pop-Location }
