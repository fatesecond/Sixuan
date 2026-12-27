@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
title Sixuan - HTTPS
pushd "%~dp0" || exit /b 1
set "NODE_OPTIONS="
set "NODE_PATH="
if not exist "..\app\runtime\node.exe" (
 echo 缺少项目自带的 Node.js，请完整解压仓库并确认 app 文件夹存在。
 pause
 exit /b 1
)
"..\app\runtime\node.exe" "server-launcher.mjs"
set "result=%errorlevel%"
if not "%result%"=="0" if not "%SIXUAN_NO_PAUSE%"=="1" pause
popd
exit /b %result%
