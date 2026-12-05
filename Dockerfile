# syntax=docker/dockerfile:1
# 多架构构建说明：
#   deps/build 固定跑在构建机原生架构（$BUILDPLATFORM）上，产物是纯 JS，与 CPU 架构无关；
#   runtime-deps / runtime 跟随目标架构（$TARGETPLATFORM）。
#   这样 buildx 打 linux/arm64 时，npm ci + esbuild + tsc 不用在 QEMU 里跑，快数倍。
#   要求 Docker 23+（默认使用 buildx/BuildKit）。
#
# ---- 依赖（含 dev，用来编译） ----
FROM --platform=$BUILDPLATFORM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --ignore-scripts --no-audit --no-fund

# ---- 编译前端 esbuild + 后端 tsc ----
FROM deps AS build
COPY apps/web/index.html apps/web/index.html
COPY apps/web/tsconfig.json apps/web/tsconfig.json
COPY apps/server/tsconfig.json apps/server/tsconfig.json
COPY apps/web/src apps/web/src
COPY apps/web/public apps/web/public
COPY apps/server/src apps/server/src
COPY scripts/build.sh scripts/build.sh
RUN sh scripts/build.sh

# ---- 只装生产依赖，镜像里不带 tsx / typescript / esbuild ----
FROM node:24-alpine AS runtime-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && npm cache clean --force

# ---- 运行时 ----
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8989 \
    DATA_DIR=/app/apps/server/data

COPY --from=runtime-deps /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/apps/server/package.json ./apps/server/package.json
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/web/dist ./apps/web/dist

RUN mkdir -p /app/apps/server/data
EXPOSE 8989
VOLUME ["/app/apps/server/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+ (process.env.PORT||8989) +'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "apps/server/dist/index.js"]
