#!/usr/bin/env bash
# Linux：一键启动前端 (51888) + 后端 (3000)
# 用法：  bash 启动.sh        或先 chmod +x 启动.sh 再 ./启动.sh
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未检测到 Node.js，请先安装：https://nodejs.org"
  exit 1
fi

node start.js "$@"
