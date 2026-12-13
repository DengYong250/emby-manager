#!/usr/bin/env sh
# 构建前端（esbuild 直接打包，不依赖 vite/rollup 的进程派生）与后端（tsc）
set -e
cd "$(dirname "$0")/.."

echo "[1/3] 打包前端"
./node_modules/.bin/esbuild apps/web/src/main.tsx \
  --bundle \
  --outdir=apps/web/dist \
  --entry-names=main \
  --loader:.webp=dataurl \
  --jsx=automatic \
  --define:process.env.NODE_ENV='"production"' \
  --minify \
  --log-level=warning
cp apps/web/index.html apps/web/dist/index.html
cp -R apps/web/public/. apps/web/dist/

if [ "${1:-}" = "--web-only" ]; then exit 0; fi

echo "[2/3] 编译后端"
node node_modules/typescript/bin/tsc -p apps/server

echo "[3/3] 完成"
ls -la apps/web/dist
echo "---"
echo "启动: node apps/server/dist/index.js"
