#!/usr/bin/env sh
# 构建面板镜像：sh scripts/docker-build.sh
#   IMAGE=emby-panel:1.0  TAG   自定义标签（默认 emby-panel:latest）
#   PLATFORM=linux/amd64  TAG   NAS 是 x86 时显式指定，Apple 芯片构建 arm64 NAS 时用 linux/arm64
#   PLATFORMS=linux/amd64,linux/arm64  TAG  多架构，需要 buildx，且必须 --push 到 registry
set -e
cd "$(dirname "$0")/.."

IMAGE=${IMAGE:-emby-panel:latest}
PLATFORM=${PLATFORM:-}
PLATFORMS=${PLATFORMS:-}

echo "[1/3] docker build -t $IMAGE"
if [ -n "$PLATFORMS" ]; then
  # 多架构只能推送到 registry（本地 --load 仅支持单架构）
  docker buildx build --platform "$PLATFORMS" -t "$IMAGE" --push .
elif [ -n "$PLATFORM" ]; then
  docker build --platform "$PLATFORM" -t "$IMAGE" .
else
  docker build -t "$IMAGE" .
fi

echo "[2/3] 镜像信息"
docker image ls "$IMAGE"

echo "[3/3] 可选：导出成 tar 拷到 NAS（docker load -i emby-panel.tar）"
echo "  docker save $IMAGE -o emby-panel.tar"
