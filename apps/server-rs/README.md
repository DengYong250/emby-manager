# Emby 管理面板 Rust 后端

Rust 是项目唯一的后端，使用 Axum、Tokio 和 SQLx。发布程序内嵌 React 前端，运行时无需安装 Node.js。

## 本机开发

准备稳定版 Rust、C 编译器、Node.js 24 和 `sh`。在仓库根目录执行以下命令，安装依赖并同时启动 Rust 后端和 Vite 开发服务器。

```sh
npm ci
npm run dev
```

打开 Vite 输出的本地地址。本地默认使用项目根目录的 `data`。如需沿用旧数据库，请将 `DATA_DIR` 指向原数据目录。

## 构建与测试

- `npm run build` 先打包前端，再编译 Rust release 程序。产物为 `apps/server-rs/target/release/emby-manager`（Windows 后缀为 `.exe`）。
- `npm run build:web` 只打包前端，等同于 `sh scripts/build.sh --web-only`。要更新程序内嵌的前端资源，请重新运行 `npm run build`。
- `cargo test --locked --manifest-path apps/server-rs/Cargo.toml` 运行 Rust 测试。

## 独立运行

在仓库根目录运行发布程序。首次配置建议仅监听本机。以下 PowerShell 示例显式指定保留的数据目录。

```powershell
$env:HOST = '127.0.0.1'
$env:DATA_DIR = 'data'
.\apps\server-rs\target\release\emby-manager.exe
```

打开 <http://127.0.0.1:8989> 完成设置。程序读取当前目录的 `.env` 和 `apps/server/.env`，进程环境变量优先。面板保存的 Emby 连接配置优先于环境变量。将程序复制到其他目录运行时，可用 `DATA_DIR` 指定含 `panel.db` 的目录的绝对路径。

## Docker 部署与升级

仓库根目录的 `Dockerfile` 是标准镜像构建文件。自行构建时运行 `docker build -t emby-panel:latest .`。

默认使用 `docker-compose.yml` 部署预构建镜像，端口为 8989，宿主机的 `./data` 挂载到容器内的 `/app/apps/server/data`。

```sh
docker compose pull
docker compose up -d
```

升级前先停服并备份完整数据目录，包括 SQLite 的 WAL 和 SHM 文件（如有）。保留原有环境配置和挂载路径。启动后确认登录、用户、媒体库、播放及求片记录正常。
