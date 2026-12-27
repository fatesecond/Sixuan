@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
title Sixuan - Cross Review v1.2
pushd "%~dp0" || exit /b 1
set "NODE_OPTIONS="
set "NODE_PATH="
set "SIXUAN_ROOT=%~dp0CrossData"
set "SIXUAN_PORT=4193"
set "APP_ENV=local"
"app\runtime\node.exe" "app\ops\console.mjs" start
set "result=%errorlevel%"
if not "%result%"=="0" if not "%SIXUAN_NO_PAUSE%"=="1" pause
popd
exit /b %result%
