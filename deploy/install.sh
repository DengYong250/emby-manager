#!/bin/sh
# 首次部署辅助：检查 .env、建数据目录、打印启动方式
set -e
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$DIR"

if [ ! -f .env ]; then
  cp .env.example .env
  echo "已生成 .env，请填好 EMBY_BASE_URL / EMBY_API_KEY / ADMIN_PASSWORD / PANEL_SECRET 后重新执行 ./install.sh"
  exit 1
fi

missing=""
grep -q '^EMBY_API_KEY=.+' .env || missing="$missing EMBY_API_KEY"
grep -q '^ADMIN_PASSWORD=.+' .env || missing="$missing ADMIN_PASSWORD"
grep -q '^PANEL_SECRET=.+' .env || missing="$missing PANEL_SECRET"
if [ -n "$missing" ]; then
  echo ".env 里还缺：$missing"
  exit 1
fi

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
  echo "前台运行：./emby-panel"
  echo "后台常驻：nohup ./emby-panel > panel.log 2>&1 &"
  echo "systemd：  cp deploy/emby-panel.service /etc/systemd/system/ && systemctl enable --now emby-panel"
else
  echo "自检失败，日志："; tail -20 /tmp/emby-panel-check.log
  kill $PID 2>/dev/null || true
  exit 1
fi
