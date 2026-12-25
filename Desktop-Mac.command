#!/bin/bash
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null || ! node -e "process.exit(Number(process.versions.node.split('.')[0])>=24?0:1)"; then
  echo "请先安装 Node.js 24 或更新版。"
  exit 1
fi
exec node desktop/launch.mjs
