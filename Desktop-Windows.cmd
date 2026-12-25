@echo off
setlocal
pushd "%~dp0" || exit /b 1
node.exe -e "process.exit(Number(process.versions.node.split('.')[0])>=24?0:1)"
if errorlevel 1 (
  echo Install Node.js 24 or later.
  pause
  exit /b 1
)
node.exe desktop\launch.mjs
if errorlevel 1 (
  pause
  exit /b 1
)
popd
endlocal
