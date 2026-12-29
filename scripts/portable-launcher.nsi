Unicode true
RequestExecutionLevel user
SilentInstall silent
AutoCloseWindow true
SetCompressor /FINAL zlib
CRCCheck force
SetDatablockOptimize off
Name "Family Inventory"
Icon "${BRAND}"
OutFile "${TARGET}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1033 "ProductName" "Family Inventory"
VIAddVersionKey /LANG=1033 "FileDescription" "家庭物资管家 · 单文件便携版"
VIAddVersionKey /LANG=1033 "CompanyName" "xc2331"
VIAddVersionKey /LANG=1033 "FileVersion" "${VERSION}.0"
VIAddVersionKey /LANG=1033 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "xc2331"
!include "FileFunc.nsh"

Var root
Var runtime
Var staging
Var args
Var cache

; All files, including native dependencies, must exist at the recorded size.
; Neither application settings nor databases are stored in the runtime cache.
Function CheckRuntime
  ClearErrors
  !include "${CHECKS}"
  ClearErrors
  Return
  invalid:
    SetErrors
FunctionEnd

Section
  SetShellVarContext current
  ${GetParameters} $args
  StrCpy $root "$LOCALAPPDATA\FamilyInventory\Runtime"
  StrCpy $cache "$root\${VERSION}-${DIGEST}"
  StrCpy $runtime "$cache"
  Call CheckRuntime
  IfErrors 0 launch

  ClearErrors
  CreateDirectory "$root"
  IfErrors fail
  GetTempFileName $staging "$root"
  IfErrors fail
  Delete "$staging"
  IfErrors fail
  SetOutPath "$staging"
  IfErrors fail
  SetOverwrite on
  File /r "${PAYLOAD}\*.*"
  IfErrors failStage
  SetOutPath "$root"
  StrCpy $runtime "$staging"
  Call CheckRuntime
  IfErrors failStage
  ; Publish a complete directory in one rename. Concurrent starts can reuse
  ; the winning copy. Never remove an existing runtime, even if damaged.
  StrCpy $runtime "$cache"
  IfFileExists "$cache\*.*" 0 publish
  Call CheckRuntime
  IfErrors 0 reuse
  ClearErrors
  Rename "$cache" "$staging.previous"
  IfErrors failStage
  publish:
    ClearErrors
    Rename "$staging" "$cache"
    IfErrors 0 launch
    Call CheckRuntime
    IfErrors failStage
  reuse:
    RMDir /r "$staging"
  launch:
    ClearErrors
    SetOutPath "$runtime"
    IfErrors fail
    Exec '"$runtime\Family Inventory.exe" $args'
    IfErrors fail
    SetErrorLevel 0
    Quit
  failStage:
    SetOutPath "$root"
    RMDir /r "$staging"
  fail:
    MessageBox MB_OK|MB_ICONSTOP "无法准备或启动家庭物资管家。请检查磁盘空间和目录权限，再重新打开。$\r$\n$cache"
    SetErrorLevel 1
    Quit
SectionEnd
