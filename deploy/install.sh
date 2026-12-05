#!/bin/sh
# 首次部署辅助：建数据目录、自检启动，之后打开面板完成初始化向导
set -e
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$DIR"

mkdir -p data
chmod +x node emby-panel 2>/dev/null || true

echo "自检：启动一次并请求 /api/health"
PORT=${PORT:-8989} DATA_DIR="$DIR/data" "$DIR/node" apps/server/dist/index.js >/tmp/emby-panel-check.log 2>&1 &
PID=$!
sleep 4
if curl -fsS "http://127.0.0.1:${PORT:-8989}/api/health" >/dev/null 2>&1; then
  echo "自检通过，端口 ${PORT:-8989} 正常"
  kill $PID 2>/dev/null || true
  sleep 1
  echo
  echo "启动：./emby-panel                        # 前台"
  echo "     nohup ./emby-panel > panel.log 2>&1 &  # 后台常驻"
  echo "     cp deploy/emby-panel.service /etc/systemd/system/ && systemctl enable --now emby-panel"
  echo
  echo "然后浏览器打开 http://<这台机器>:${PORT:-8989}"
  echo "第一次会进初始化向导：设管理员账号，填 Emby 地址和 API Key（可先跳过）。"
else
  echo "自检失败，日志："; tail -20 /tmp/emby-panel-check.log
  kill $PID 2>/dev/null || true
  exit 1
fi
