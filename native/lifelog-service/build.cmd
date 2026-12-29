@echo off
setlocal
call "%ProgramFiles(x86)%\Microsoft Visual Studio\18\BuildTools\VC\Auxiliary\Build\vcvars64.bat" || exit /b 1
cd /d "%~dp0"
if not exist bin mkdir bin
cd bin
cl /nologo /std:c++17 /EHsc /O2 /MT /utf-8 ..\src\*.cpp /Fe:lifelog-service.exe /link user32.lib gdi32.lib shell32.lib wtsapi32.lib winsqlite3.lib bcrypt.lib advapi32.lib ole32.lib oleaut32.lib windowscodecs.lib
