@echo off
setlocal EnableExtensions EnableDelayedExpansion
pushd "%~dp0" || exit /b 1
set "slot="
set /p "slot=Device number (1-16, unique while connected) [2]: "
if not defined slot set "slot=2"
set "valid="
for /l %%i in (1,1,16) do if "!slot!"=="%%i" set "valid=1"
if not defined valid (
  echo Invalid device number.
  pause
  exit /b 1
)
set /a port=27960+slot
echo Enter the pairing code in the Codex Devices browser extension.
ssh.exe -T -S none -p 22 -o HostKeyAlias=codex-devices -o HostKeyAlgorithms=ssh-ed25519 -o UserKnownHostsFile=./host.pub -o GlobalKnownHostsFile=NUL -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -o ForwardAgent=no -o ForwardX11=no -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes -o ConnectTimeout=15 -L 127.0.0.1:27861:127.0.0.1:!port! USER_VALUE@HOST_VALUE node.exe RELAY_VALUE !slot!
if errorlevel 1 (
  echo Check SSH sign-in, the device number and the local port.
  pause
)
popd
endlocal
