# Emby 管理面板

[![CI](https://github.com/DengYong250/emby-manager/actions/workflows/ci.yml/badge.svg)](https://github.com/DengYong250/emby-manager/actions/workflows/ci.yml)
[![Docker 镜像](https://github.com/DengYong250/emby-manager/actions/workflows/docker.yml/badge.svg)](https://github.com/DengYong250/emby-manager/actions/workflows/docker.yml)

给自建 Emby 加一层管理界面：**管理员发邀请码管人看数据，成员自助注册、看自己的观影记录、提交求片。**

面向 5-20 人的家人朋友小圈子，单容器部署，数据只落在本地 sqlite。

## 现在能做什么

- 邀请码：一键生成 / 复制链接 / 作废，支持次数与有效期
- 自助注册：成员打开邀请链接，自己填用户名和密码，账号立即生效
- 自动建号：注册时在 Emby 创建用户、设置密码、套用权限模板（默认开放全部媒体库）
- 回滚：建号流程任一步失败会自动删除半成品账号，邀请码不消耗
- 管理员登录：密码登录控制台，会话 7 天，登录与注册接口均有限流
- 成员管理：停用/启用（立即踢下线）、改密码、设置到期时间、删除账号；到期账号每 5 分钟自动停用
- 观影记录：Webhook 实时上报 + 会话轮询兜底，管理端看全部记录与近 7 天统计，成员端只能看自己的
- 成员登录：用 Emby 账号密码登录面板（/login），自助查看观影记录
- 求片广场：成员搜 TMDB（片名或链接）后一键求片，同一部片自动合并成「N 人想看」，可同求、可催；管理员在「求片」页标记已入库/放弃并留一句话，成员回报 409 保护不会误催
- 面板设置：管理端「设置」页可直接改 Emby 地址与 API Key，先测试连接再保存，保存后立即生效（存 sqlite，优先于 .env）

已通过真实服务器端到端验证（Emby 4.8.11.0）：建码 → 注册 → 账号在 Emby 可登录 → 四个媒体库全部可见 → 禁用/启用/改密/到期自动停用/删除 → Webhook 落库 → 成员登录查看自己的记录。

## 快速开始（本机）

## 用 GitHub 自动构建

推到 GitHub 以后有三条流水线，都不需要额外配置密钥（用仓库自带的 `GITHUB_TOKEN`）：

| 工作流 | 触发 | 产物 |
| --- | --- | --- |
| `.github/workflows/ci.yml` | push 到 main、PR | 安装依赖 → 构建 → 前端类型检查 → 起服务打 `/api/health` 冒烟 |
| `.github/workflows/docker.yml` | push 到 main、打 tag、手动 | 镜像推到 GHCR：`ghcr.io/dengyong250/emby-manager:latest`（tag 版本另打一个） |
| `.github/workflows/release-linux.yml` | 打 `v*` tag、手动 | `emby-panel-linux-x64/arm64.tar.gz` + sha256，挂到 GitHub Release |

手动跑 Docker 多架构（Apple/ARM NAS 常用）：

```
Actions → Docker 镜像 → Run workflow → platforms 填 linux/amd64,linux/arm64
```

默认只构建 `linux/amd64`，因为 arm64 走 QEMU 模拟要十几分钟；多架构也可以在本机自己打：

```bash
docker buildx build --platform linux/amd64,linux/arm64 -t 你的镜像名:latest --push .
```

出镜像后在 NAS 上直接拉：

```bash
docker run -d --name emby-panel -p 8989:8989 \
  --env-file .env \
  -v $PWD/data:/app/apps/server/data \
  ghcr.io/dengyong250/emby-manager:latest
```

> GHCR 的包第一次推送后默认是私有的，到仓库的 Packages 页面把可见性改成 public，NAS 才能免登录拉取。

## 快速开始（本机）

```bash
cp .env.example .env      # 填 EMBY_API_KEY / ADMIN_USER / ADMIN_PASSWORD / PANEL_SECRET
npm install --ignore-scripts
sh scripts/build.sh       # 前端 esbuild 打包 + 后端 tsc 编译
node apps/server/dist/index.js
```

打开 <http://127.0.0.1:8989/>，只有一个登录入口，按账号级别自动分桌：

- 管理员账号 `ADMIN_USER` + 密码 `ADMIN_PASSWORD`（默认 `dy` / `dy`，在 `.env` 里改）→ 进管理员控制台 `/admin`
- 普通 Emby 账号 → 进成员页 `/me`，可看观影记录、去求片广场 `/requests`

面板管理员和 Emby 账号是两套独立凭据，可以完全不一样。Emby 地址和 API Key 建议直接在管理端「设置」页改；`.env` 里的值只在面板没有保存过设置时作为默认值使用。

成员第一次来，用邀请码在 `/join` 自己注册（用户名、密码由成员填写），之后就用这套账号在 `/login` 登录。

`/admin/login` 是旧地址，会自动跳到 `/login`。

### 让观影记录自动入库

管理端「观影记录」页顶部会显示一条 Webhook 地址（带 token）。到 Emby 后台 → 插件 → Webhooks → 添加该 URL，勾选 `playback.start` 与 `playback.stop` 即可。不配置也能记录：面板每 60 秒轮询一次 Emby 会话。

> `--ignore-scripts` 是为了跳过 esbuild 的 postinstall（该步骤会派生子进程，在部分受限环境里会报 EPERM）。esbuild 的平台二进制由 optional dependency 提供，跳过 postinstall 不影响构建。

## 部署到 NAS

### 方式一：docker compose（推荐）

```bash
cp .env.example .env       # 填好密钥
docker compose up -d --build
```

只想先要一个镜像、不在 NAS 上编译：

```bash
sh scripts/docker-build.sh            # = docker build -t emby-panel:latest .
PLATFORM=linux/amd64 sh scripts/docker-build.sh   # NAS 是 x86 时显式指定
docker save emby-panel:latest -o emby-panel.tar   # 拷到 NAS 后 docker load -i emby-panel.tar
```

镜像分三阶段：deps（装含 dev 的依赖）→ build（esbuild 打包前端 + tsc 编译后端）→ runtime-deps（只装生产依赖）。运行层只有 45MB 左右的 `node_modules`，不带 tsx / typescript / esbuild；自带 `HEALTHCHECK` 打 `/api/health`，数据目录固定在 `/app/apps/server/data`（对应卷）。

- 面板端口 8989，数据挂载在 `./data`
- Emby 也在 docker 里时，把 compose 里的 `EMBY_BASE_URL` 换掉，或直接让面板共享 Emby 的网络命名空间（compose 文件里有注释示例）
- 走公网 HTTPS 反代时设置 `COOKIE_SECURE=1`、`PANEL_PUBLIC_URL=https://你的域名`

### 方式一·备选：免安装 Linux 包（自带 Node，不用 Docker）

```bash
bash scripts/pack-linux.sh                 # 产出 dist/emby-panel-linux-x64.tar.gz
ARCH=arm64 bash scripts/pack-linux.sh      # ARM NAS
```

拷到 NAS 上解压即跑：

```bash
tar -xzf emby-panel-linux-x64.tar.gz && cd emby-panel-linux-x64
cp .env.example .env && vi .env            # EMBY_API_KEY / ADMIN_PASSWORD / PANEL_SECRET
./emby-panel                               # 默认 8989，数据落在 ./data
```

包里是官方 Node 24 的 linux 二进制 + 编译好的前后端 + 生产依赖，不需要目标机装 Node 或 Docker；要求目标机 glibc 2.28+（Node 24 的下限，DSM 7 / Ubuntu 20.04 以后都满足）。

### 方式二：直接跑 node（Node 22+，需要 node:sqlite）

```bash
npm ci --ignore-scripts && sh scripts/build.sh
node apps/server/dist/index.js
```

用 systemd / pm2 守护即可。

### 反向代理（Caddy）

```
emby-panel.dy250dy.top {
    reverse_proxy 127.0.0.1:8989
}
```

## 环境变量

| 变量 | 说明 |
| --- | --- |
| `EMBY_BASE_URL` | Emby 地址，同机优先用 `http://127.0.0.1:8096` |
| `EMBY_API_KEY` | Emby 后台生成的 API Key |
| `EMBY_TEMPLATE_USER` | 可选，新账号的权限模板用户，留空取第一个非管理员 |
| `ADMIN_USER` | 控制台登录账号（默认 `dy`，与 Emby 账号无关） |
| `ADMIN_PASSWORD` | 控制台登录密码（默认 `dy`，建议部署后改成强密码） |
| `PANEL_SECRET` | 会话签名密钥，随机 32 字节 |
| `PANEL_PUBLIC_URL` | 对外地址，用于生成邀请链接 |
| `COOKIE_SECURE` | 上 HTTPS 后设 1 |
| `SESSION_DAYS` | 登录态天数，默认 7 |
| `DEFAULT_INVITE_DAYS` | 邀请码默认有效期，默认 7 |
| `RATE_LIMIT_MAX` | 全局每分钟请求上限，默认 1200；登录 30 次/15 分钟、注册 30 次/小时、求片 60 次/10 分钟，超限返回「操作太频繁，请 N 秒后再试」 |
| `RATE_LIMIT_WINDOW` | 全局限流窗口，默认 `1 minute` |
| `TMDB_API_KEY` / `TMDB_READ_TOKEN` | 求片搜索用，二选一；TMDB 后台申请 v3 key 或 v4 token |
| `TMDB_API_BASE` | 可选，默认 `https://api.tmdb.org/3/`；本机直连 `api.themoviedb.org` 被污染时用默认值即可 |

## 目录结构

```
apps/server/src
  config.ts          环境变量与路径
  db.ts              sqlite 建表 + 审计日志
  emby.ts            Emby API 客户端与权限构造
  session.ts         会话 Cookie
  routes/invites.ts  邀请码增删查 + 概览统计
  routes/register.ts 自助注册（建号/设密/设策略/回滚）
  routes/auth.ts     管理员登录 + 成员登录
  routes/users.ts    成员管理（停用/改密/到期/删除）+ 到期清扫
  routes/plays.ts    观影记录（Webhook + 会话轮询）
  tmdb.ts            TMDB 搜索与详情（带缓存、限流、错误归一）
  routes/requests.ts 求片：搜索、提交/同求/催、管理员状态流转（乐观锁）
apps/web/src
  pages/Join.tsx     邀请链接落地页
  pages/MemberLogin.tsx / Me.tsx   成员登录与个人页
  pages/MeRequests.tsx / Requests.tsx   求片广场（成员）与处理台（管理员）
  pages/AdminLogin.tsx / AdminLayout.tsx / Overview.tsx / Invites.tsx / Users.tsx / Plays.tsx
scripts/build.sh     构建脚本
docs/                目标定义与技术方案
```

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 面板与 Emby 健康状态 |
| GET | `/api/invites/:code` | 校验邀请码（公开） |
| POST | `/api/register` | 用邀请码建号（限流 10 次/小时） |
| POST | `/api/admin/login` | 管理员登录（限流 10 次/15 分钟） |
| GET | `/api/admin/overview` | 概览统计 |
| GET/POST | `/api/admin/invites` | 邀请码列表 / 生成 |
| POST | `/api/admin/invites/:id/revoke` | 作废邀请码 |
| GET | `/api/admin/users` | 成员列表（Emby 实时状态 + 面板到期信息） |
| POST | `/api/admin/users/:id/disabled` | 停用 / 启用 |
| POST | `/api/admin/users/:id/password` | 改密码 |
| POST | `/api/admin/users/:id/expires` | 设到期天数，null 为永久 |
| DELETE | `/api/admin/users/:id` | 删除账号 |
| GET | `/api/admin/plays` | 全部观影记录 + 近 7 天统计 |
| GET | `/api/admin/webhook` | 取得 Webhook 地址与 token |
| POST | `/api/emby/webhook?key=` | 接收 Emby 事件（JSON 或 multipart） |
| POST | `/api/login` | 成员登录（Emby 账号密码，限流 10 次/15 分钟） |
| GET | `/api/me/plays` | 自己的观影记录 |
| GET | `/api/tmdb/search?q=` | TMDB 搜索（登录后可用） |
| GET | `/api/tmdb/status` | TMDB 凭据是否已配置 |
| GET | `/api/requests` | 求片广场列表（登录后可见，含同求/催状态） |
| POST | `/api/requests` | 提交求片；已存在同片时返回 `exists:true` 并自动同求 |
| POST | `/api/requests/:id/support` | 同求（按人去重，仅待处理） |
| POST | `/api/requests/:id/nudge` | 催（按人去重，仅待处理） |
| GET | `/api/admin/requests` | 全部求片 + 各状态计数 |
| POST | `/api/admin/requests/:id/status` | 改状态（带 version，冲突 409） |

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
