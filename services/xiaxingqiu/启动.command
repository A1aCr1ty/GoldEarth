#!/usr/bin/env bash
# macOS：双击此文件在 Terminal 中一键启动前端 (51888) + 后端 (3000)
# 首次使用若双击无反应，先在终端执行一次：chmod +x 启动.command
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未检测到 Node.js，请先安装：https://nodejs.org"
  read -r -p "按回车关闭..."
  exit 1
fi

node start.js "$@"

echo
echo "服务已停止，按回车关闭…"
read -r -p ""
