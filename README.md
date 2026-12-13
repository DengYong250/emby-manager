# Emby 管理面板

[使用 Rust 版服务、验证迁移和回退](apps/server-rs/README.md) · 原 Node.js 服务仍可运行。

[![CI](https://github.com/DengYong250/emby-manager/actions/workflows/ci.yml/badge.svg)](https://github.com/DengYong250/emby-manager/actions/workflows/ci.yml)
[![Docker 镜像](https://github.com/DengYong250/emby-manager/actions/workflows/docker.yml/badge.svg)](https://github.com/DengYong250/emby-manager/actions/workflows/docker.yml)

给自建 Emby 加一层管理界面：**管理员发邀请码管人看数据，成员自助注册、看自己的观影记录、提交求片。**

面向 5-20 人的家人朋友小圈子，单容器部署，不用配置文件，数据只落在本地 sqlite。

## 现在能做什么

- 一键部署：一条 `docker run` 起来就能用，不填任何环境变量、不需要 `.env`
- 首次初始化向导：打开面板先建管理员账号，顺手填 Emby 地址和 API Key，存进面板数据库
- 管理员账号：设置页改账号名 / 密码，改完立即生效
- 邀请码：生成、复制邀请码或链接、作废；可设置次数、有效期和用户备注。带备注的邀请码注册成功后，管理端用户页显示 `用户名(备注)`，登录名不变。
- 自助注册：成员打开邀请链接，自己填用户名和密码，账号立即生效
- 自动建号：注册时在 Emby 创建用户、设置密码、套用权限模板（默认开放全部媒体库）
- 回滚：建号流程任一步失败会自动删除半成品账号，邀请码不消耗
- 管理员登录：密码登录控制台，会话 7 天，登录与注册接口均有限流
- 成员管理：停用/启用（立即踢下线）、改密码、设置到期时间、删除账号；到期账号每 5 分钟自动停用
- 观影记录：Webhook 实时上报 + 会话轮询兜底，管理端看全部记录与近 7 天统计，成员端只能看自己的
- 成员登录：用 Emby 账号密码登录面板（`/login`），自助查看观影记录
- 面板头像：成员和面板管理员可选内置头像，也可以上传自己的图片
- 求片广场：成员搜 TMDB（片名或链接）后一键求片，同一部片自动合并成「N 人想看」，可同求、可催；管理员在「求片」页标记已入库/放弃并留一句话
- 面板设置：管理端「设置」页改 Emby 地址与 API Key，先测试连接再保存，保存后立即生效（存 sqlite）

已通过真实服务器端到端验证（Emby 4.8.11.0）：建码 → 注册 → 账号在 Emby 可登录 → 四个媒体库全部可见 → 禁用/启用/改密/到期自动停用/删除 → Webhook 落库 → 成员登录查看自己的记录。

## 30 秒跑起来

```bash
docker run -d --name emby-panel -p 8989:8989 \
  --restart unless-stopped \
  -v $PWD/data:/app/apps/server/data \
  ghcr.io/dengyong250/emby-manager:latest
```

浏览器打开 `http://<这台机器>:8989`，跟着向导填管理员账号、Emby 地址和 API Key 就完事。

没有 `--env-file`、没有 `.env`、也不用 compose。所有配置和业务数据都在挂出来的 `data/panel.db` 里，备份这个文件就是备份全部。

> GHCR 的包第一次推送后默认是私有的，到仓库的 Packages 页面把可见性改成 public，NAS 才能免登录拉取。

## 第一次打开：初始化向导

1. **管理员账号**：账号 2～32 个字符，密码至少 8 位。这是面板自己的账号，和 Emby 账号完全无关。
2. **Emby 地址**：面板访问 Emby 用的地址。Emby 和面板在同一台机器时用 `http://127.0.0.1:8096`；面板在 Docker 里、Emby 在宿主机时用 `http://host.docker.internal:8096`（`docker run` 需要加 `--add-host=host.docker.internal:host-gateway`），或者直接用内网 IP。
3. **Emby API Key**：Emby 后台 → 设置 → 高级 → API 密钥 → 新建。填进去点「测试 Emby 连接」能连上再保存。

Emby 那两项可以先空着跳过，初始化完成后进「设置」页补。**初始化只做一次**；之后改管理员账号或密码，去「设置 → 管理员账号」，需要先输当前密码。

成员那边不受影响：用邀请码在 `/sign-up` 注册，之后用自己设的账号在 `/login` 登录。

## 用 GitHub 自动构建

推到 GitHub 以后有两条流水线，都不需要额外配置密钥（用仓库自带的 `GITHUB_TOKEN`）：

| 工作流 | 触发 | 产物 |
| --- | --- | --- |
| `.github/workflows/ci.yml` | push 到 main、PR | 安装依赖 → 构建 → 前端类型检查 → 起服务打 `/api/health` 冒烟 |
| `.github/workflows/docker.yml` | push 到 main、打 tag、手动 | 多架构镜像（amd64 + arm64）推到 GHCR：`ghcr.io/dengyong250/emby-manager:latest`（tag 版本另打一个） |

推送即构建多架构镜像：`linux/amd64` 和 `linux/arm64` 打在同一份 manifest 里，拉取时 Docker 自动选对应架构，
NAS / Apple 芯片 / 树莓派都不用再指定 platform。

| 触发 | 构建的架构 |
| --- | --- |
| push 到 `main` | `linux/amd64,linux/arm64` |
| 打 `v*` tag | `linux/amd64,linux/arm64` |
| 手动 Run workflow | 默认双架构。单架构仅发布 `sha-短提交号-amd64` 或 `sha-短提交号-arm64`，保留原双架构 `latest` |

GitHub Actions 在 `ubuntu-24.04` 和 `ubuntu-24.04-arm` 上并行原生编译。cargo-chef 将依赖编译分为独立层，BuildKit 按架构保存 GitHub Actions 缓存。两个架构的容器启动测试都通过后再合并发布。

确认某个镜像到底有哪些架构：

```bash
docker buildx imagetools inspect ghcr.io/dengyong250/emby-manager:latest
```

本机自己打多架构（多架构必须 push 到 registry，`--load` 只支持单架构）：

```bash
docker buildx build -f Dockerfile.rust --platform linux/amd64,linux/arm64 -t 你的镜像名:latest --push .
```

> 官方 `node:24-alpine` 只提供 `amd64` / `arm64` / `s390x`，没有 32 位 `linux/arm/v7`（老树莓派/32 位 ARM NAS 装不了），别往 `platforms` 里加。
> 需要 32 位 ARM 就得换基础镜像自己编译 Node。

## 本机开发

```bash
npm install --ignore-scripts
sh scripts/build.sh       # 前端 esbuild 打包 + 后端 tsc 编译
node apps/server/dist/index.js
```

用以上方式运行时，修改代码后要重新构建并重启正在运行的 Node 服务。仅重新构建不会重新加载后端接口，可能出现新页面能打开、保存头像却返回 404 的情况。

打开 <http://127.0.0.1:8989/>，第一次会进初始化向导 `/setup`；初始化完用刚建的管理员账号登录 `/login` 进控制台 `/admin`。
成员用邀请码在 `/sign-up` 注册，之后用 Emby 账号在 `/login` 登录，进成员页。

`/admin/login` 是旧地址，会自动跳到 `/login`。

> `--ignore-scripts` 是为了跳过 esbuild 的 postinstall（该步骤会派生子进程，在部分受限环境里会报 EPERM）。esbuild 的平台二进制由 optional dependency 提供，跳过 postinstall 不影响构建。

### 让观影记录自动入库

管理端「观影记录」页顶部会显示一条 Webhook 地址（带 token）。到 Emby 后台 → 插件 → Webhooks → 添加该 URL，勾选 `playback.start` 与 `playback.stop` 即可。不配置也能记录：面板每 60 秒轮询一次 Emby 会话。

## 部署（Docker）

### 方式一：docker run（推荐）

```bash
docker run -d --name emby-panel -p 8989:8989 \
  --restart unless-stopped \
  --add-host=host.docker.internal:host-gateway \
  -v /volume1/docker/emby-panel:/app/apps/server/data \
  ghcr.io/dengyong250/emby-manager:latest
```

Emby 也在 Docker 里时，最省事的做法是让面板共享 Emby 的网络命名空间：

```bash
docker run -d --name emby-panel --network container:emby \
  -v /volume1/docker/emby-panel:/app/apps/server/data \
  ghcr.io/dengyong250/emby-manager:latest
```

这样初始化时 Emby 地址填 `http://127.0.0.1:8096` 就行（端口也跟 Emby 共用，访问面板用 Emby 的端口）。

GitHub Actions 使用 `Dockerfile.rust` 构建镜像，React 前端嵌入 Rust 服务。运行镜像使用 `scratch` 和 musl 静态程序，内置 HTTPS 根证书。自带的 `/emby-manager --healthcheck` 只检查面板 `/healthz`，不依赖 Emby 在线状态。容器内没有 shell 或 curl，请移除旧 Compose 中依赖 Node 或 curl 的健康检查。数据目录为 `/app/apps/server/data`。升级前请停服并备份整个数据目录。

### 方式二：docker compose

```bash
git clone https://github.com/DengYong250/emby-manager.git
cd emby-manager
docker compose pull
docker compose up -d
```

compose 文件里没有 `.env` 依赖，起来一样走向导。只想先要一个镜像、不在 NAS 上编译：

```bash
docker build -f Dockerfile.rust -t emby-panel:latest .
docker save emby-panel:latest -o emby-panel.tar    # 拷到 NAS 后 docker load -i emby-panel.tar
```


### 本地预览（真实数据）

已初始化的项目使用 Node.js 24 运行：

```bash
npm run build
npm run preview
```

打开 `http://127.0.0.1:8989`（如已配置 `PORT`，用该端口），用原账号登录。预览直接读取配置的 `DATA_DIR`（默认 `apps/server/data`）里的 `panel.db`，使用原有 Emby 连接与真实数据，不创建演示数据库，不需要重新填写密钥。它只监听本机，数据库以只读方式打开，不会执行到期账号停用、观影轮询或保存操作。

### 反向代理（Caddy）

```
emby-panel.dy250dy.top {
    reverse_proxy 127.0.0.1:8989
}
```

走公网 HTTPS 时给容器加两个可选环境变量：`COOKIE_SECURE=1`、`PANEL_PUBLIC_URL=https://你的域名`（邀请链接要用）。这两个也可以不设，面板照样能用，只是邀请链接会拼成内网地址。

## 面板设置

管理端「设置」页：

- **Emby 连接**：修改面板实际连接的地址和 API Key，可先「测试连接」再「保存连接」，保存后立即生效。
- **成员与片库**：单独设置「成员访问地址」，仪表盘优先使用此地址，不参与后端连接；留空时成员端不显示地址。片库海报默认来自 Emby，也可切换为 **TMDB**（需配置凭据，且影片需在 Emby 中有 TMDB ID）。TMDB 模式下图片由浏览器直接向 TMDB CDN 加载，没有海报时显示占位图，不回退到 Emby；仪表盘播放卡、观影记录和求片固定使用 TMDB 图片，不受片库选项影响。
- **TMDB 凭据**：填 API Key（v3）或 Read Token（v4），二选一、Read Token 优先。用于求片搜索、仪表盘与观影记录的图片，以及 TMDB 模式下的片库海报；留空字段表示不改，点「清除凭据」可以删掉面板里保存的那份。
- **管理员账号**：输入当前密码后，可以改账号名或设新密码（至少 8 位）。改完下次登录用新账号。
- **系统信息**：面板地址、Emby 连接与 API Key 来源、TMDB 凭据来源。

### 面板头像

登录后，在侧栏底部点击「更换头像」（手机上先点「更多」打开侧栏）。预设分为**绘本人物、像素角色、手绘漫画、光影风景**四套，共 24 张；原有 6 张收在「光影风景」，已保存的头像不受影响。[头像来源与许可](apps/web/public/avatars/CREDITS.md)

也可上传不超过 5 MB 的 JPG、PNG、WebP。图片居中裁成正方形，预览后再保存；也可随时恢复用户名首字头像。

头像存放在面板的 SQLite 数据库中，显示在账号区、成员列表和求片广场，不会修改 Emby 客户端头像。

### 仪表盘延迟测试

「服务器 → 延迟测试」由当前设备的浏览器直连卡片上的视频地址，取 3 次 Emby HTTP 响应耗时的中位数，不经过面板后端，也不发送 API Key。未配置成员访问地址时，管理员可测试后端连接地址，成员端则不测试。这是响应延迟，不是下载带宽。

如果面板通过 HTTPS 打开，请配置可从用户侧访问的 HTTPS Emby 地址。若两者跨域，Emby 或其反向代理必须允许面板来源读取公开接口 `GET /emby/System/Info/Public`；否则浏览器无法测得结果。

### 片库浏览

成员端和管理端的片库只列出 Emby 已入库的电影及剧集，不混入外部目录、虚拟条目或占位影片。可以按媒体库、剧集和电影筛选，也可以通过标题或 TMDB ID 搜索已入库的影片。滚动接近底部时自动加载下一页。选择 TMDB 海报只改变封面来源，不影响列表和搜索范围。

### 观影记录

成员端和管理端都可以按类型、完播状态筛选。管理员可以在搜索框旁选择用户；「全部用户」会按观看用户分别显示记录。

卡片上的「删除」只清除所选用户在面板里的对应记录和完播标记，不删除 Emby 媒体，也不修改 Emby 的播放进度。剧集的「更多选项」可按本集、本季或整剧处理已有记录；缺少可靠的剧集归属或季信息时，不会按片名猜测范围。

## 环境变量（全部可选）

现在所有配置都能在面板里填，环境变量只留给无人值守部署、迁移或自动化脚本。**面板里保存过的值优先于环境变量。**

| 变量 | 说明 |
| --- | --- |
| `PORT` / `HOST` | 监听端口（默认 8989）/ 地址（默认 0.0.0.0） |
| `DATA_DIR` | 数据目录，默认 `apps/server/data`（容器里是 `/app/apps/server/data`） |
| `COOKIE_SECURE` | 上 HTTPS 后设 1 |
| `PANEL_PUBLIC_URL` | 对外地址，用于生成邀请链接 |
| `SESSION_DAYS` | 登录态天数，默认 7 |
| `DEFAULT_INVITE_DAYS` | 邀请码默认有效期，默认 7 |
| `RATE_LIMIT_MAX` | 全局每分钟请求上限，默认 1200；登录 30 次/15 分钟、注册 30 次/小时、求片 60 次/10 分钟，超限返回「操作太频繁，请 N 秒后再试」 |
| `RATE_LIMIT_WINDOW` | 全局限流窗口，默认 `1 minute` |
| `TMDB_API_KEY` / `TMDB_READ_TOKEN` | 可选，求片搜索和 TMDB 海报共用，二选一；面板设置页填过就不用设 |
| `TMDB_API_BASE` | 可选，默认 `https://api.tmdb.org/3/` |
| `EMBY_PUBLIC_URL` | 可选，仪表盘视频地址，用于浏览器直连延迟测试；成员不会看到 `EMBY_BASE_URL`，面板里保存空值可清除此项 |
| `EMBY_TEMPLATE_USER` | 可选，新账号的权限模板用户，留空取第一个非管理员 |

兼容旧部署：`EMBY_BASE_URL`、`EMBY_API_KEY`、`EMBY_PUBLIC_URL`、`ADMIN_USER`、`ADMIN_PASSWORD`、`PANEL_SECRET` 仍然会被读取，并作为面板未保存设置时的兜底。存在 `.env` 文件时也会加载，但它的优先级最低；新部署完全不需要它。

## 目录结构

```
apps/server/src
  admin.ts           管理员密码哈希、初始化状态、账号读写
  config.ts          路径与可选环境变量
  db.ts              sqlite 建表 + 审计日志
  emby.ts            Emby API 客户端与权限构造
  session.ts         会话 Cookie
  routes/setup.ts    首次初始化（建管理员 + 存 Emby 连接）
  routes/auth.ts     登录 / 登出（管理员与成员）
  routes/settings.ts 面板设置 + 管理员账号
  routes/invites.ts  邀请码增删查 + 概览统计
  routes/register.ts 自助注册（建号/设密/设策略/回滚）
  routes/users.ts    成员管理（停用/改密/到期/删除）+ 到期清扫
  routes/plays.ts    观影记录（Webhook + 会话轮询）
  tmdb.ts            TMDB 搜索与详情（带缓存、限流、错误归一）
  tmdbAuth.ts        TMDB 凭据解析（面板优先，其次 .env）
  routes/requests.ts 求片：搜索、提交/同求/催、管理员状态流转（乐观锁）
apps/web/src
  pages/Setup.tsx    首次初始化向导
  pages/Login.tsx    统一登录入口
  pages/Join.tsx     邀请链接落地页
  pages/Me.tsx / MeRequests.tsx   成员个人页与求片广场
  pages/AdminLayout.tsx / Dashboard.tsx / Library.tsx / Plays.tsx / Requests.tsx / Invites.tsx / Users.tsx / Settings.tsx
scripts/build.sh     构建脚本
```

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 面板与 Emby 健康状态 |
| GET | `/api/setup/status` | 是否需要初始化（公开） |
| POST | `/api/setup/test` | 初始化前试连 Emby（限流 20 次/10 分钟） |
| POST | `/api/setup` | 初始化：写管理员账号 + Emby 连接并登录（限流 10 次/小时，只能成功一次） |
| POST | `/api/login` | 统一登录（管理员或 Emby 成员，限流 30 次/15 分钟） |
| POST | `/api/logout` | 登出 |
| GET | `/api/me` | 当前会话角色、账号与面板头像 |
| PUT | `/api/me/avatar` | 设置自己的头像：`{preset}` 选择预设，`{preset:null}` 恢复首字，或上传裁剪后的 256×256 RGBA 像素（`application/octet-stream`） |
| GET | `/api/avatars/:id` | 读取自定义头像 PNG（登录后可见） |
| GET | `/api/invites/:code` | 校验邀请码（公开） |
| POST | `/api/register` | 用邀请码建号（限流 10 次/小时） |
| GET | `/api/admin/me` | 管理员会话信息 |
| POST | `/api/admin/account` | 改管理员账号 / 密码（需当前密码） |
| GET | `/api/admin/settings` | 读取连接、展示、凭据状态和账号设置（密钥不回显） |
| POST | `/api/admin/settings/display` | 保存成员访问地址与片库海报源（`{embyPublicUrl, libraryPosterSource: 'emby' \| 'tmdb'}`） |
| POST | `/api/admin/settings/tmdb` | 保存 / 清除 TMDB 凭据（`{apiKey|readToken}` 或 `{clear:true}`） |
| GET | `/api/admin/overview` | 概览统计 |
| GET | `/api/dashboard` / `/api/admin/dashboard` | 成员 / 管理员概览 |
| GET | `/api/library` / `/api/admin/library` | 成员 / 管理员片库 |
| GET | `/api/library/poster/:type/:id` | TMDB 模式下解析海报，重定向至 TMDB CDN |
| GET | `/api/tmdb/artwork/:type/:id/:kind` | 解析已签名的播放卡 / 观影记录图片，重定向至 TMDB CDN |
| GET/POST | `/api/admin/invites` | 邀请码列表 / 生成 |
| POST | `/api/admin/invites/:id/revoke` | 作废邀请码 |
| DELETE | `/api/admin/invites/:id` | 删除邀请码 |
| GET | `/api/admin/users` | 成员列表（Emby 实时状态 + 面板到期信息） |
| POST | `/api/admin/users/:id/disabled` | 停用 / 启用 |
| POST | `/api/admin/users/:id/password` | 改密码 |
| POST | `/api/admin/users/:id/expires` | 设到期天数，null 为永久 |
| DELETE | `/api/admin/users/:id` | 删除账号 |
| GET | `/api/admin/plays` | 全部观影记录 + 近 7 天统计 |
| GET | `/api/admin/webhook` | 取得 Webhook 地址与 token |
| POST | `/api/emby/webhook?key=` | 接收 Emby 事件（JSON 或 multipart） |
| GET | `/api/me/plays` | 自己的观影记录 |
| POST | `/api/me/plays/mark` | 成员手动标记已看 |
| GET | `/api/tmdb/search?q=` | TMDB 搜索（登录后可用） |
| GET | `/api/tmdb/status` | TMDB 凭据是否已配置 |
| GET | `/api/requests` | 求片广场列表（登录后可见） |
| POST | `/api/requests` | 提交求片；已存在同片时返回 `exists:true` 并自动同求 |
| POST | `/api/requests/:id/support` | 同求（按人去重，仅待处理） |
| POST | `/api/requests/:id/nudge` | 催（按人去重，仅待处理） |
| GET | `/api/admin/requests` | 全部求片 + 各状态计数 |
| POST | `/api/admin/requests/:id/status` | 改状态（带 version，冲突 409） |
| GET | `/api/admin/settings` | 读取 Emby 连接设置（Key 只回显掩码） |
| POST | `/api/admin/settings/test` | 保存前测试连接 |
| POST | `/api/admin/settings` | 保存 Emby 地址 / API Key |

## 已知限制

- Emby 4.8 没有 Playback Reporting 插件、且该服务器 `/emby/Packages` 返回 500 装不了新插件，观影记录将走 Webhooks 实时事件 + `/emby/Sessions` 轮询，不依赖插件
- 本机开发时 `vite` 无法启动（esbuild 派生子进程被环境拦截），因此构建统一走 `scripts/build.sh` 的 esbuild 直连方式；部署到正常 Linux 环境时 `npm run dev` 可正常使用
- 求片只有面板内提醒，还没接 Telegram / 邮件通知
- 成员改密码需要管理员操作，面板暂不开放自助改密

## 路线图

- [x] M1 邀请码 + 自助注册闭环
- [x] M2 用户管理：禁用 / 删除 / 改密码 / 到期自动停用
- [x] M3 观影记录：Webhooks 入库 + 成员自助查询
- [x] M4 求片：TMDB 搜索 → 提交/同求/催 → 管理员处理（面板内可见）
- [ ] M6 NAS 正式部署
