# Emby 管理面板

给自建 Emby 加一层管理界面：**管理员发邀请码管人、看数据，成员自助注册、查自己的观影记录、提交求片。**

面向 5～20 人的家人朋友小圈子。后端是 Rust（Axum + SQLx），前端是 React，构建后整站嵌进一个静态二进制，单容器就能跑，数据只落在本地 SQLite。

[![CI](https://github.com/DengYong250/emby-manager/actions/workflows/ci.yml/badge.svg)](https://github.com/DengYong250/emby-manager/actions/workflows/ci.yml)
[![Docker 镜像](https://github.com/DengYong250/emby-manager/actions/workflows/docker.yml/badge.svg)](https://github.com/DengYong250/emby-manager/actions/workflows/docker.yml)

## 功能

- **一条命令部署**：不填环境变量、不需要 `.env`，打开网页跟着向导走完就能用
- **初始化向导**：首次打开建管理员账号，顺手填 Emby 地址和 API Key，全部存进面板数据库
- **邀请码**：生成、复制邀请码或链接、作废；可限次数、限有效期、加备注（注册后显示为「用户名(备注)」，登录名不变）
- **自助注册**：成员打开邀请链接自己填账号密码，面板立即在 Emby 建号并套用权限模板
- **失败回滚**：建号流程任一步出错会自动删除半成品账号，邀请码不消耗
- **成员管理**：停用/启用（立即踢下线）、改密码、设到期时间、删除；到期账号每 5 分钟自动停用
- **观影记录**：每 60 秒轮询 Emby 会话自动入库，不需要任何 Emby 插件；装了 Webhooks 插件时还能实时上报。管理员看全部记录和近 7 天统计，成员只能看自己的
- **求片广场**：成员搜 TMDB（片名或链接）一键求片，同片自动合并成「N 人想看」，可同求、可催；管理员标记已入库/放弃并留一句话
- **片库**：电影/剧集筛选、标题或 TMDB ID 搜索、滚动加载，海报可选 Emby 或 TMDB
- **面板头像**：四套共 24 张内置头像，也可上传自己的图片（存在 SQLite，不改 Emby 头像）
- **统一登录**：管理员密码登录，成员用 Emby 账号登录，会话 7 天，登录/注册有限流

## 30 秒跑起来

```bash
docker run -d --name emby-panel -p 8989:8989 \
  --restart unless-stopped \
  -v $PWD/data:/app/apps/server/data \
  ghcr.io/dengyong250/emby-manager:latest
```

打开 `http://<这台机器>:8989`，按向导填管理员账号、Emby 地址和 API Key 即可。

所有配置和业务数据都在挂载出来的 `data/panel.db` 里，备份这个文件就是备份全部。

> GHCR 的包第一次推送后默认私有。到仓库 Packages 页面把可见性改成 public，NAS 才能免登录拉取。

## 第一次打开：初始化向导

1. **管理员账号**：2～32 个字符，密码至少 8 位。这是面板自己的账号，与 Emby 账号无关。
2. **Emby 地址**：面板访问 Emby 用的地址。同机部署填 `http://127.0.0.1:8096`；面板在 Docker、Emby 在宿主机时填 `http://host.docker.internal:8096`（`docker run` 需加 `--add-host=host.docker.internal:host-gateway`），也可以直接填内网 IP。
3. **Emby API Key**：Emby 后台 → 设置 → 高级 → API 密钥 → 新建。点「测试 Emby 连接」能连上再保存。

Emby 两项可以先跳过，之后到「设置」页补。**初始化只做一次**；之后改管理员账号或密码在「设置 → 管理员账号」，需要先输入当前密码。

成员从 `/sign-up` 用邀请码注册，之后在 `/login` 用自己设的账号登录。

## 本机开发

需要稳定版 Rust、C 编译器、Node.js 24 和 `sh`（Node 只用于构建前端和跑前端测试）。

```bash
npm ci
npm run dev
```

`npm run dev` 会先打包前端，再同时启动 Rust 后端和 Vite 开发服务器。打开 Vite 输出的地址：

- 首次进入 `/setup` 完成初始化
- 管理员登录 `/login` 后进 `/admin`（片库 `/admin/media`、观影记录 `/admin/playback`、求片 `/admin/requests`、邀请码 `/admin/invites`、用户 `/admin/members`、设置 `/admin/settings`）
- 成员用邀请码在 `/sign-up` 注册，之后在 `/login` 登录，进 `/overview`、`/library`、`/history`、`/wanted`

本地数据默认写到仓库根目录的 `data/`，可以用 `DATA_DIR` 改到别处。

`/admin/login` 是旧地址，会自动跳到 `/login`。

## 构建与测试

```bash
npm run build:web    # 只打包前端到 apps/web/dist
npm run build        # 打包前端，再编译内嵌前端的 Rust release 程序
```

构建产物：`apps/server-rs/target/release/emby-manager`（Windows 为 `.exe`）。改了前端要重新 `npm run build`，否则二进制里嵌的还是旧前端。

```bash
cargo test --locked --manifest-path apps/server-rs/Cargo.toml   # Rust 单元测试
node --import tsx --test scripts/*.test.mjs                      # 前端单元测试
node scripts/rust-smoke.mjs apps/server-rs/target/debug/emby-manager   # 端到端冒烟
```

`rust-smoke.mjs` 会起一个临时服务，走完初始化、邀请码、注册、登录、Webhook，并验证权限边界、内嵌前端和 `--healthcheck`。

## 部署

### 方式一：docker run（推荐）

```bash
docker run -d --name emby-panel -p 8989:8989 \
  --restart unless-stopped \
  --add-host=host.docker.internal:host-gateway \
  -v /volume1/docker/emby-panel:/app/apps/server/data \
  ghcr.io/dengyong250/emby-manager:latest
```

Emby 也在 Docker 里时，可以让面板共享 Emby 的网络命名空间：

```bash
docker run -d --name emby-panel --network container:emby \
  -v /volume1/docker/emby-panel:/app/apps/server/data \
  ghcr.io/dengyong250/emby-manager:latest
```

这时向导里 Emby 地址填 `http://127.0.0.1:8096`，访问面板也用 Emby 的端口。

镜像基于 `scratch`，只有静态链接的 musl 程序，没有 shell、curl 或 Node。健康检查由程序自带：

```bash
docker exec emby-panel /emby-manager --healthcheck
```

它只检查面板 `/healthz`，不依赖 Emby 是否在线。升级前先停服，备份整个数据目录（含 `panel.db` 及可能的 `-wal`、`-shm` 文件）。

### 方式二：docker compose

```bash
git clone https://github.com/DengYong250/emby-manager.git
cd emby-manager
docker compose pull
docker compose up -d
```

默认的 `docker-compose.yml` 把宿主机 `./data` 挂到 `/app/apps/server/data`，端口 8989，不需要 `.env`。

### 自己构建镜像

```bash
docker build -t emby-panel:latest .
docker save emby-panel:latest -o emby-panel.tar   # 拷到 NAS 后 docker load -i emby-panel.tar
```

多架构镜像（需要 registry，`--load` 只支持单架构）：

```bash
docker buildx build --platform linux/amd64,linux/arm64 -t 你的镜像名:latest --push .
```

### 自动构建

| 工作流 | 触发 | 做什么 |
| --- | --- | --- |
| `.github/workflows/ci.yml` | push 到 main、PR | 打包前端 → 类型检查 → 前端测试 → Rust 单元测试 → 冒烟测试 |
| `.github/workflows/docker.yml` | push 到 main、`v*` tag、手动 | 原生编译 amd64 + arm64，合并 manifest 推到 GHCR |

`latest` 跟随 main；打 tag 会额外生成同版本号镜像。两个架构都通过启动测试后才合并发布。

```bash
docker buildx imagetools inspect ghcr.io/dengyong250/emby-manager:latest
```

### 反向代理（Caddy）

```
emby-panel.example.com {
    reverse_proxy 127.0.0.1:8989
}
```

走 HTTPS 时给容器加 `COOKIE_SECURE=1`，并设置 `PANEL_PUBLIC_URL=https://你的域名`，否则邀请链接会拼成内网地址。

## 观影记录怎么来的

面板每 60 秒请求一次 Emby 的 `/emby/Sessions` 并写入记录，不需要在 Emby 装任何插件，也不需要在面板里做任何开关。代价是起播时间最多晚一分钟。

如果这台 Emby 已经装了官方「Webhooks」插件（从 4.8 起它不再单独开页，入口并进了「通知」），可以额外让事件即时推到面板，记录更准：

```
POST http://<面板地址>:8989/api/emby/webhook?key=<token>
```

配置位置是 Emby 控制台 → **通知** → 添加通知 → **Webhooks**：URL 填上面这行，内容类型选 `application/json`，事件勾选播放开始、暂停、恢复和停止。Webhooks 属于 Emby Premiere 功能，没订阅、没装插件时「添加通知」里不会出现 Webhooks 选项。

在「设置 → Emby Webhook」点击「验证连接」，看到倒计时后，60 秒内在 Emby 中发送测试通知。窗口分别检查面板访问 Emby API 和测试通知回传，普通播放不会触发验证成功。只读预览不接收推送。验证成功后仍需勾选播放事件。仪表盘收到播放状态变化时会重新读取会话，每 20 秒定时校准；播放进度在两次同步之间按正常速度估算。

管理员可在「设置 → Emby Webhook」复制完整地址。token 第一次读取时自动生成并存入 `panel.db`。请确认 Emby 服务器能访问该地址，尤其是跨设备或 Docker 部署时。

装不上也不用管——很多 Emby 4.8 服务器的 `/emby/Packages` 直接返回 500，插件页打不开；轮询本身已经覆盖全部功能。

## 面板设置

管理端「设置」页：

- **Emby 连接**：改地址和 API Key，可先「测试连接」再保存，保存后立即生效。
- **成员与片库**：「成员访问地址」只用于给成员展示，不影响后端连接，留空则成员端不显示。片库海报默认 Emby，可切到 TMDB（需凭据，且影片要有 TMDB ID）；没有海报时显示占位图，不回退 Emby。播放卡、观影记录和求片固定用 TMDB 图片，不受这个选项影响。
- **TMDB 凭据**：API Key（v3）或 Read Token（v4），二选一，Read Token 优先。留空表示不改，可一键清除。
- **管理员账号**：输入当前密码后可改账号名或设新密码（至少 8 位）。
- **系统信息**：面板地址、Emby 连接与 Key 来源、TMDB 凭据来源。

### 头像

登录后点侧栏底部的「更换头像」（手机上先打开「更多」）。预设分绘本人物、像素角色、手绘漫画、光影风景四套共 24 张，[来源与许可](apps/web/public/avatars/CREDITS.md)。

也可上传不超过 5 MB 的 JPG、PNG、WebP，居中裁成正方形，预览后保存，随时可恢复首字头像。

### 延迟测试

「服务器 → 延迟测试」由当前设备的浏览器直连卡片上的视频地址，取 3 次 Emby 响应耗时的中位数，不经过后端，也不发送 API Key。没配成员访问地址时，管理员测后端连接地址，成员端不测。这是响应延迟，不是下载带宽。

面板走 HTTPS 时，请配置成员侧可访问的 HTTPS Emby 地址；跨域时 Emby 或其反向代理需允许读取 `GET /emby/System/Info/Public`。

### 片库

只列 Emby 已入库的电影和剧集，不混入外部目录、虚拟条目或占位影片。可按媒体库、剧集、电影筛选，也能按标题或 TMDB ID 搜索；滚到底自动加载下一页。切 TMDB 海报只改封面来源，不影响列表和搜索范围。

### 观影记录

成员端和管理端都能按类型、完播状态筛选，管理员还能按用户筛选。卡片上的「删除」只清掉面板里该用户的记录和完播标记，不动 Emby 媒体，也不改播放进度。剧集的「更多选项」可按本集、本季或整剧处理；缺少可靠的剧集或季信息时不会按片名猜。

## 环境变量（全部可选）

面板里保存过的设置优先于环境变量，新部署完全可以什么都不设。

| 变量 | 说明 |
| --- | --- |
| `PORT` / `HOST` | 监听端口（默认 `8989`）/ 地址（默认 `0.0.0.0`） |
| `DATA_DIR` | 数据目录，默认 `data`；容器里是 `/app/apps/server/data` |
| `COOKIE_SECURE` | 上 HTTPS 后设 `1`，会话 Cookie 加 Secure |
| `PANEL_PUBLIC_URL` | 对外地址，用于生成邀请链接，默认 `http://127.0.0.1:8989` |
| `SESSION_DAYS` | 登录态天数，默认 `7` |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW` | 全局限流，默认每分钟 `1200` 次 |
| `LOG_LEVEL` | 日志级别 |
| `EMBY_PUBLIC_URL` | 仪表盘的视频地址，供浏览器直连测延迟 |
| `EMBY_TEMPLATE_USER` | 新账号的权限模板用户，留空取第一个非管理员 |
| `TMDB_API_KEY` / `TMDB_READ_TOKEN` | 二选一，求片搜索和 TMDB 图片共用；面板里填过就不用设 |
| `TMDB_API_BASE` | 默认 `https://api.tmdb.org/3/` |

**旧部署兼容**：`ADMIN_PASSWORD`、`EMBY_BASE_URL`、`EMBY_API_KEY` 仍会被读取，作为面板未保存设置时的兜底。存在 `.env` 时也会加载，优先级最低。

## 目录结构

```
apps/server-rs/          Rust 后端（唯一后端）
  src/main.rs            服务入口、路由、内嵌前端
  src/db.rs / schema.sql SQLite 与表结构
  src/auth.rs            会话与登录
  src/settings.rs        面板设置与 TMDB 凭据
  src/users.rs           邀请码、注册、成员管理
  src/emby.rs            Emby API 客户端
  src/library.rs         片库
  src/plays.rs           观影记录
  src/requests.rs        求片
apps/web/                React 前端
  src/pages/             页面（Setup、Login、Admin*、Me* 等）
  src/components/        共用组件
data/                    本地默认数据目录（不入库）
scripts/build.sh         前端打包 + Rust 编译
Dockerfile               前端构建 → Rust 构建 → scratch 运行镜像
```

## API 摘要

全部在 `/api` 下，未标注的都需要登录。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 面板与 Emby 健康状态 |
| GET | `/setup/status` | 是否需要初始化（公开） |
| POST | `/setup/test` | 初始化前试连 Emby |
| POST | `/setup` | 初始化：写管理员账号与 Emby 连接并登录 |
| POST | `/login` / `/logout` | 统一登录 / 登出 |
| GET | `/me` | 当前会话角色、账号、头像 |
| PUT | `/me/avatar` | 设置头像（预设、恢复首字或上传 256×256 RGBA） |
| GET | `/avatars/:id` | 读取自定义头像 |
| GET | `/invites/:code` | 校验邀请码（公开） |
| POST | `/register` | 用邀请码建号（公开） |
| GET/POST | `/admin/invites` | 邀请码列表 / 生成 |
| POST | `/admin/invites/:id/revoke` · DELETE `/admin/invites/:id` | 作废 / 删除 |
| GET | `/admin/users` | 成员列表（Emby 状态 + 到期信息） |
| POST | `/admin/users/:id/disabled` · `/password` · `/expires` | 停用启用 / 改密 / 设到期 |
| DELETE | `/admin/users/:id` | 删除账号 |
| GET | `/admin/plays` | 全部观影记录 + 近 7 天统计 |
| GET | `/admin/webhook/test` | 管理员等待新的测试通知 |
| GET | `/playback/changes` | 登录用户等待播放状态变化 |
| GET | `/admin/webhook` | 可选：Webhook 相对地址与 token（设置页使用） |
| POST | `/emby/webhook?key=` | 可选：接收 Emby Webhooks 事件（公开，校验 token） |
| GET | `/me/plays` · POST `/me/plays/mark` | 自己的记录 / 手动标记已看 |
| POST | `/me/plays/action` · `/admin/plays/action` | 删除记录或完播标记（按本集 / 本季 / 整剧） |
| GET | `/dashboard` · `/admin/dashboard` | 成员 / 管理员概览 |
| GET | `/library` · `/admin/library` | 成员 / 管理员片库 |
| GET | `/img/:id` | Emby 图片代理（海报只取宽度，不暴露 Key） |
| GET | `/library/poster/:media/:id` | TMDB 模式下的片库海报（签名） |
| GET | `/tmdb/artwork/:media/:id/:kind` | 播放卡与观影记录图片（签名） |
| GET | `/tmdb/search?q=` · `/tmdb/status` | TMDB 搜索 / 凭据状态 |
| GET/POST | `/requests` | 求片列表 / 提交（同片自动同求） |
| GET | `/requests/:id` | 单条求片详情与时间线 |
| POST | `/requests/:id/support` · `/nudge` | 同求 / 催 |
| GET | `/admin/requests` | 全部求片与状态计数 |
| POST | `/admin/requests/:id/status` | 改状态（带 version，冲突 409） |
| GET | `/admin/settings` | 读取连接、展示、凭据与账号设置 |
| POST | `/admin/settings/test` · `/admin/settings` | 测试 / 保存 Emby 连接 |
| POST | `/admin/settings/display` · `/admin/settings/tmdb` | 保存展示选项 / TMDB 凭据 |
| POST | `/admin/account` | 改管理员账号或密码（需当前密码） |
| GET | `/admin/overview` · `/admin/me` | 概览 / 管理员会话 |

限流：全局默认 1200 次/分钟；登录 30 次/15 分钟，注册 30 次/小时，求片 60 次/10 分钟。超限返回「操作太频繁，请 N 秒后再试」。

## 设计取舍

- **不依赖 Emby 插件**。观影记录每 60 秒轮询 `/emby/Sessions`，插件市场打不开也能用；装了 Webhooks 插件再额外实时上报，起播时间最多差一分钟。
- **单文件状态**。邀请码、成员、会话、记录、求片、头像和面板设置全部在 `panel.db`，没有外部依赖可以挂。代价是只能跑一个实例，扩容靠换台机器，不靠加副本。
- **不碰播放链路**。面板只读 Emby 的库和会话，视频由 Emby 直连客户端；面板代理的只有海报缩略图，且只取宽度、不转发 API Key。
- **通知留在面板内**。求片、同求、催都只是站内状态，没有接 Telegram 或邮件推送。
- **改密码归管理员**。成员没有自助改密入口，管理员在「用户」页改；这样密码不必经过面板存储。
- **账号以 Emby 为准**。面板不复制密码，成员停用、启用、删除都是对 Emby 用户的直接操作，Emby 里被删掉的账号下次同步就会消失。
