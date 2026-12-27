@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
title Sixuan - Cross Import v1.2
pushd "%~dp0" || exit /b 1
set "NODE_OPTIONS="
set "NODE_PATH="
set "SIXUAN_ROOT=%~dp0CrossData"
set "SIXUAN_PORT=4193"
set "APP_ENV=local"
if exist "服务器配置\prepare.mjs" (
  "app\runtime\node.exe" "服务器配置\prepare.mjs"
  if errorlevel 1 (
    if not "%SIXUAN_NO_PAUSE%"=="1" pause
    popd
    exit /b 1
  )
)
"app\runtime\node.exe" "app\ops\console.mjs" import
set "result=%errorlevel%"
if not "%SIXUAN_NO_PAUSE%"=="1" pause
popd
exit /b %result%
