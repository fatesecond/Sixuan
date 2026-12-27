@echo off
chcp 65001 >nul
setlocal DisableDelayedExpansion
pushd "%~dp0" || exit /b 1
set "NODE_OPTIONS="
set "NODE_PATH="
set "APP_ENV=remote"
set "SIXUAN_ROOT=%~dp0ServerData"
set "SIXUAN_PORT=4194"
set "SIXUAN_HOST=127.0.0.1"
if not exist ".env" (
  echo Copy .env.example to .env and set PUBLIC_ORIGIN to your HTTPS address.
  popd
  exit /b 1
)
if exist "服务器配置\prepare.mjs" (
  "app\runtime\node.exe" "服务器配置\prepare.mjs"
  if errorlevel 1 (
    if not "%SIXUAN_NO_PAUSE%"=="1" pause
    popd
    exit /b 1
  )
)
"app\runtime\node.exe" --env-file=.env "app\server\index.mjs"
set "result=%errorlevel%"
popd
exit /b %result%
