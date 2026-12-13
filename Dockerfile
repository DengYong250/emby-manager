# syntax=docker/dockerfile:1
FROM --platform=$BUILDPLATFORM node:24-alpine AS web
WORKDIR /app
COPY package*.json ./
COPY apps/web/package.json apps/web/
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY apps/web/ apps/web/
COPY scripts/build.sh scripts/
RUN sh scripts/build.sh --web-only

FROM rust:1-alpine AS chef
RUN apk add --no-cache build-base && cargo install cargo-chef --locked --version 0.1.71
WORKDIR /app/apps/server-rs
ENV RUSTFLAGS="-C target-feature=+crt-static"

FROM chef AS planner
COPY apps/server-rs/Cargo.* ./
COPY apps/server-rs/src/ src/
RUN cargo chef prepare --recipe-path /recipe.json

FROM chef AS build
COPY --from=planner /recipe.json /recipe.json
RUN cargo chef cook --release --locked --recipe-path /recipe.json \
    --target "$(rustc -vV | awk '/^host:/ {print $2}')"
COPY apps/server-rs/Cargo.* ./
COPY apps/server-rs/src/ src/
COPY --from=web /app/apps/web/dist/ ../web/dist/
RUN cargo build --locked --release --target "$(rustc -vV | awk '/^host:/ {print $2}')" && \
    cp target/*-linux-musl/release/emby-manager /emby-manager && \
    ! readelf -l /emby-manager | grep -q INTERP

# reqwest uses the bundled webpki roots. No system TLS library or shell required.
FROM scratch
WORKDIR /app
COPY --from=build /emby-manager /emby-manager
ENV DATA_DIR=/app/apps/server/data PORT=8989
EXPOSE 8989
HEALTHCHECK --interval=30s --timeout=10s CMD ["/emby-manager", "--healthcheck"]
ENTRYPOINT ["/emby-manager"]
