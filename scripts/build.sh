#!/usr/bin/env sh
# 打包前端供 Rust 服务嵌入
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
cargo build --locked --release --manifest-path apps/server-rs/Cargo.toml

echo "[3/3] 完成"
ls -la apps/web/dist
echo "---"
echo "启动: npm start"
