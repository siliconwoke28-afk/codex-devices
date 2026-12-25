#!/bin/bash
set -eu
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
cd "$(dirname "$0")"
host='HOST_VALUE'
user='USER_VALUE'
printf '请输入这台设备的编号 1–16，每台同时在线的电脑用不同编号 [1] '
IFS= read -r slot
slot=${slot:-1}
[[ "$slot" =~ ^([1-9]|1[0-6])$ ]] || { echo '设备编号无效'; exit 1; }
opts=(-o HostKeyAlias=codex-devices -o HostKeyAlgorithms=ssh-ed25519 -o UserKnownHostsFile=./host.pub -o GlobalKnownHostsFile=/dev/null -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -o ForwardAgent=no -o ForwardX11=no -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes -o ConnectTimeout=15)
printf '连接成功后，把配对码填入浏览器扩展。使用期间请保留终端窗口。\n'
exec ssh -T -S none -p 22 "${opts[@]}" -L "127.0.0.1:27861:127.0.0.1:$((27960+slot))" "$user@$host" 'node.exe "RELAY_VALUE" '"$slot"
