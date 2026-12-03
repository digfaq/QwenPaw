@echo off
setlocal
REM Usage: build-console.bat [-skipinstall] [-skipbuild]
REM   -skipinstall  skip npm install (node_modules already up to date)
REM   -skipbuild    skip build (just re-copy existing dist)

set "SKIP_INSTALL=0"
set "SKIP_BUILD=0"

:parse_args
if "%~1"=="" goto :run
if /i "%~1"=="-skipinstall" ( set "SKIP_INSTALL=1" & shift & goto :parse_args )
if /i "%~1"=="-skipbuild"   ( set "SKIP_BUILD=1"   & shift & goto :parse_args )
echo Unknown option: %~1
exit /b 1

:run
set "PS_ARGS="
if "%SKIP_INSTALL%"=="1" set "PS_ARGS=%PS_ARGS% -SkipInstall"
if "%SKIP_BUILD%"=="1"  set "PS_ARGS=%PS_ARGS% -SkipBuild"

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-console.ps1"%PS_ARGS%
endlocal
exit /b %ERRORLEVEL%
