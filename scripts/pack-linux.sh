#!/usr/bin/env bash
# 打一个免安装的 Linux 程序包（自带 Node 运行时，不需要 Docker / 不需要装 Node）
#   bash scripts/pack-linux.sh                 # 默认 linux-x64 + Node 24.11.0
#   ARCH=arm64 bash scripts/pack-linux.sh      # ARM NAS（群晖/树莓派）
#   NODE_VERSION=24.11.0
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$(pwd)

NODE_VERSION=${NODE_VERSION:-24.11.0}
ARCH=${ARCH:-x64}
case "$ARCH" in
  x64|arm64) ;;
  *) echo "ARCH 只支持 x64 / arm64"; exit 1 ;;
esac
NAME="emby-panel-linux-$ARCH"
CACHE="$ROOT/.cache/node"
OUT="$ROOT/dist"
PKG="$OUT/$NAME"
TARBALL="$OUT/$NAME.tar.gz"

echo "[1/5] 取 Node $NODE_VERSION linux-$ARCH"
mkdir -p "$CACHE"
NODEDIR="$CACHE/node-v$NODE_VERSION-linux-$ARCH"
NODEDIR=$(printf '%s' "$NODEDIR")
if [ ! -x "$NODEDIR/bin/node" ]; then
  URL="https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-$ARCH.tar.xz"
  echo "  下载 $URL"
  curl -fSL --retry 3 -o "$NODEDIR.tar.xz" "$URL"
  # 只取 bin/node：Windows/macOS 上解整包会因为 npm/npx 是符号链接而失败
  mkdir -p "$NODEDIR/bin"
  tar -xJf "$NODEDIR.tar.xz" -C "$CACHE" "node-v$NODE_VERSION-linux-$ARCH/bin/node"
  rm -f "$NODEDIR.tar.xz"
fi

echo "[2/5] 编译前端 + 后端"
sh scripts/build.sh >/dev/null
test -f apps/server/dist/index.js
test -f apps/web/dist/index.html

echo "[3/5] 装生产依赖（按 linux 平台解析）"
STAGE="$ROOT/.cache/prod-$ARCH"
rm -rf "$STAGE" && mkdir -p "$STAGE/apps/server" "$STAGE/apps/web"
cp package.json package-lock.json "$STAGE/"
cp apps/server/package.json "$STAGE/apps/server/"
cp apps/web/package.json "$STAGE/apps/web/"
(cd "$STAGE" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --os=linux --cpu="$ARCH" >/dev/null)

echo "[4/5] 组装 $NAME"
rm -rf "$PKG" && mkdir -p "$PKG/apps/server" "$PKG/apps/web" "$PKG/data"
cp "$NODEDIR/bin/node" "$PKG/node"
chmod +x "$PKG/node"
cp -r apps/server/dist "$PKG/apps/server/dist"
cp apps/server/package.json "$PKG/apps/server/package.json"
cp -r apps/web/dist "$PKG/apps/web/dist"
cp -r "$STAGE/node_modules" "$PKG/node_modules"
cp package.json "$PKG/package.json"
cp .env.example "$PKG/.env.example" 2>/dev/null || true
mkdir -p "$PKG/deploy"
cp deploy/install.sh "$PKG/deploy/install.sh" 2>/dev/null || true
cp deploy/emby-panel.service "$PKG/deploy/emby-panel.service" 2>/dev/null || true
chmod +x "$PKG/deploy/install.sh" 2>/dev/null || true
cat > "$PKG/emby-panel" <<'LAUNCH'
#!/bin/sh
# 启动面板：./emby-panel      默认端口 8989，数据落在同目录 data/
set -e
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
export DATA_DIR="${DATA_DIR:-$DIR/data}"
export PORT="${PORT:-8989}"
export NODE_ENV="${NODE_ENV:-production}"
exec "$DIR/node" "$DIR/apps/server/dist/index.js" "$@"
LAUNCH
chmod +x "$PKG/emby-panel"
cat > "$PKG/README.txt" <<'TXT'
emby-panel（免安装 Linux 版）

启动：
  ./emby-panel
  PORT=8080 ./emby-panel          # 换端口
  DATA_DIR=/volume1/panel ./emby-panel   # 换数据目录

首次启动前把 .env.example 复制成 .env 并填好：
  EMBY_BASE_URL / EMBY_API_KEY / ADMIN_PASSWORD / PANEL_SECRET

浏览器打开 http://<这台机器>:8989 ，管理员账号见 .env 的 ADMIN_USER。
数据（sqlite）在 data/panel.db，备份它就是备份全部数据。
TXT

echo "[5/5] 打包"
mkdir -p "$OUT"
rm -f "$TARBALL"
# 用 python 打包：Windows/macOS 上的 tar 会把所有文件记成 666/777，解压后 node 和启动脚本没有执行权限
PYTHON=""
for c in python3 python; do
  if command -v "$c" >/dev/null 2>&1 && "$c" -c "import sys" >/dev/null 2>&1; then PYTHON="$c"; break; fi
done
if [ -n "$PYTHON" ]; then
  "$PYTHON" - "$PKG" "$TARBALL" "$NAME" <<'PY'
import os, sys, tarfile
pkg, out, name = sys.argv[1], sys.argv[2], sys.argv[3]
exec_bits = {name + "/node", name + "/emby-panel", name + "/deploy/install.sh"}

def norm(ti):
    ti.uid = ti.gid = 0
    ti.uname = ti.gname = "root"
    rel = ti.name
    if rel in exec_bits:
        ti.mode = 0o755
    elif ti.isdir():
        ti.mode = 0o755
    else:
        ti.mode = 0o644
    return ti

with tarfile.open(out, "w:gz", compresslevel=9) as tar:
    for root, dirs, files in os.walk(pkg):
        dirs.sort(); files.sort()
        relroot = os.path.relpath(root, pkg)
        base = name if relroot == "." else os.path.join(name, relroot)
        tar.add(root, arcname=base, recursive=False, filter=norm)
        for f in files:
            tar.add(os.path.join(root, f), arcname=os.path.join(base, f), filter=norm)
PY
else
  tar -czf "$TARBALL" -C "$OUT" "$NAME"
  echo "  警告：没有 python，执行权限未修正（解压后需 chmod +x node emby-panel）"
fi
(cd "$OUT" && sha256sum "$NAME.tar.gz" > "$NAME.tar.gz.sha256" 2>/dev/null || shasum -a 256 "$NAME.tar.gz" > "$NAME.tar.gz.sha256")
rm -rf "$PKG"
ls -lh "$TARBALL"
echo "完成：$TARBALL"
