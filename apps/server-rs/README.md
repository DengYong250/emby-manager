# Rust 版 Emby 管理面板

后端采用 Axum、Tokio 和 SQLx。编译时嵌入 React 资源，部署只需对应平台的二进制文件和可写数据目录。以下构建命令在仓库根目录运行。

## 构建与测试

使用稳定版 Rust、C 编译器、Node.js 24 和 Bash。前端有改动时先重新打包再编译 Rust。

```sh
npm ci --no-audit --no-fund
bash scripts/build.sh --web-only
cargo build --locked --release --manifest-path apps/server-rs/Cargo.toml
cargo test --locked --manifest-path apps/server-rs/Cargo.toml
# 对照测试需要构建原 Node 后端
bash scripts/build.sh
node scripts/rust-smoke.mjs
```

对照测试创建临时数据库和本机模拟 Emby 服务，依次启动 Node 和 Rust 服务。覆盖旧会话、初始化、管理接口、邀请码注册、播放事件、只读模式和内嵌资源。未覆盖真实 Emby 和 TMDB 服务的行为。

## 独立运行

将 `apps/server-rs/target/release/emby-manager`（Windows 后缀 `.exe`）放到一个空目录，从该目录启动。默认端口为 8989，默认数据目录是工作目录下的 `data`。首次配置建议仅监听本机。PowerShell 示例：

```powershell
$env:HOST = '127.0.0.1'
.\emby-manager.exe
```

打开 http://127.0.0.1:8989 完成设置。程序读取当前目录 `.env` 和 `apps/server/.env`，进程环境变量优先。可设置 `DATA_DIR`、`PORT`、`HOST`、`COOKIE_SECURE`、`SESSION_DAYS` 等。面板保存的连接配置优先于环境中的 Emby 连接配置。Docker 与直接运行的默认数据目录和原 Node 开发模式可能不同，切换前确认 `DATA_DIR` 指向含 `panel.db` 的目录。

## 迁移和回退

1. 停止原服务，备份完整数据目录，包含 SQLite 的 WAL 和 SHM 文件（如有）。另存原有环境配置。
2. 先用数据副本试运行。`DATA_DIR=/path/to/copy PORT=8990 ./emby-manager --local-preview` 仅监听回环地址，使用只读数据库，关闭后台任务和业务写入。该模式要求已有初始化数据，仍会访问配置的 Emby。正常启动会自动升级数据库并启动账号到期检查和播放轮询，避免两个服务同时管理同一台 Emby。
3. 确认登录、用户、媒体库、播放及求片记录后，停止预览，按原数据路径启动 Rust 服务。使用 Docker 时，仓库根目录下的 `docker compose -f compose.rust.yml up -d --build` 默认映射 `./data`、端口 8989。若原服务自定义了环境变量和挂载，先同步这些配置。
4. 回退时停止 Rust 服务，另存切换后的数据，恢复原备份和配置，启动原 Node 服务。恢复备份会丢失备份之后面板内的更改，不会撤销 Emby 上发生的更改。

GitHub Actions 使用 `Dockerfile.rust` 发布双架构镜像。VPS 上使用仓库的 `docker-compose.yml`，执行 `docker compose pull && docker compose up -d`。原 `Dockerfile` 保留用于构建 Node 版。Rust 镜像可用 `docker buildx build --platform linux/amd64,linux/arm64 -f Dockerfile.rust -t emby-manager:rust --output=type=oci,dest=panel.tar .` 构建，需要支持目标架构的构建节点或 QEMU。
