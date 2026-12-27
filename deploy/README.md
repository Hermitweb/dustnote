# DustNote 部署指南

## 脚本分类（按平台）

| 脚本               | 平台          | 职责                                             |
| ------------------ | ------------- | ------------------------------------------------ |
| `install.sh`       | Linux / macOS | **一条命令入口**：从 GitHub 拉取部署包 + 部署    |
| `install.ps1`      | Windows       | **一条命令入口**：从 GitHub 拉取部署包 + 部署    |
| `deploy.sh`        | Linux / macOS | 部署执行：装 Docker → 生成 `.env` → `compose up` |
| `deploy.ps1`       | Windows       | 部署执行（同上）                                 |
| `nginx.conf`       | 通用          | 反代参考（裸机 / 已有 nginx）                    |
| `Caddyfile`        | 通用          | TLS 反代（自动 HTTPS）                           |
| `supervisord.conf` | 通用          | 容器内进程管理                                   |

## 一条命令安装部署（推荐）

无需先 clone 仓库，一条命令完成「从 GitHub 拉取部署包 → 解压 → 装 Docker → 生成 `.env` → 构建启动 → 健康检查」：

### Linux / macOS

```bash
curl -fsSL https://raw.githubusercontent.com/Hermitweb/dustnote/dev/setup-and-fixes/deploy/install.sh | bash

# 中国网络（aliyun apk / npmmirror / docker 镜像加速）
curl -fsSL https://raw.githubusercontent.com/Hermitweb/dustnote/dev/setup-and-fixes/deploy/install.sh | bash -s -- --cn

# 公网 + 域名（Caddy 自动 HTTPS）
curl -fsSL https://raw.githubusercontent.com/Hermitweb/dustnote/dev/setup-and-fixes/deploy/install.sh | bash -s -- --domain notes.example.com
```

### Windows

```powershell
powershell -ExecutionPolicy Bypass -Command "iwr -UseBasicParsing https://raw.githubusercontent.com/Hermitweb/dustnote/dev/setup-and-fixes/deploy/install.ps1 | iex"
```

> 指定版本：追加 `--version v2.5.34`（Linux/macOS）或 `-Version v2.5.34`（Windows）；默认自动获取 GitHub 最新 Release。

## 已有仓库 / 部署包：本地一键部署

若已 clone 仓库或已解压部署包，可直接在目录内运行（跳过拉取步骤）：

```bash
# Linux / macOS
./deploy/deploy.sh                 # HTTP（8080）
./deploy/deploy.sh --cn            # 中国网络
./deploy/deploy.sh --domain notes.example.com   # 公网 HTTPS
```

```powershell
# Windows
powershell -ExecutionPolicy Bypass -File deploy\deploy.ps1
powershell -ExecutionPolicy Bypass -File deploy\deploy.ps1 -Cn
```

脚本会自动完成：检测/安装 Docker → 配置镜像源（`--cn`）→ 生成随机 `JWT_SECRET` 的 `.env` → `docker compose up -d --build` → 等待健康检查 → 输出访问地址。

## 前置条件

- Docker 24+
- Docker Compose v2+
- 一键脚本可自动安装 Docker（Linux）；Windows 需先装 Docker Desktop

## 快速启动（HTTP）

适合本地开发或内网部署：

```bash
# 1. 复制环境变量配置（按需修改）
cp server/.env.example .env

# 2. 构建并启动
docker compose up -d --build

# 3. 查看日志
docker compose logs -f dustnote

# 4. 验证健康检查
curl http://localhost:8080/api/v1/health
```

访问 `http://localhost:8080` 即可使用。

## 生产部署（HTTPS）

使用 Caddy 自动申请 Let's Encrypt 证书：

```bash
# 1. 配置域名
echo "DOMAIN=notes.yourdomain.com" >> .env

# 2. 启动（含 Caddy 反向代理）
docker compose --profile tls up -d --build

# 3. 查看证书申请日志
docker compose logs -f caddy
```

访问 `https://notes.yourdomain.com` 即可。

> Caddy 会在首次启动时自动申请证书，请确保域名 DNS 已指向服务器 IP。

## 预构建镜像部署（ghcr.io，从 GitHub 更新）

服务器不想本地构建时用 `docker-compose.ghcr.yml`：镜像来自 GitHub Container Registry，
每次更新都从 GitHub 拉取。

```bash
# 首次：准备 .env（至少填 JWT_SECRET / WEB_ORIGIN / SERVER_VERSION）
cp .env.example .env

# 启动（拉 ghcr.io/hermitweb/dustnote:<IMAGE_TAG>，默认 latest）
docker compose -f docker-compose.ghcr.yml pull
docker compose -f docker-compose.ghcr.yml up -d

# 更新：查 GitHub 最新 release → 改 .env → pull → 重建 → 校验 health 版本
bash deploy/update-ghcr.sh
bash deploy/update-ghcr.sh --check     # 只看有没有新版本
bash deploy/update-ghcr.sh 2.5.55      # 指定版本（回滚也用它）
```

- 镜像由 `.github/workflows/docker-image.yml` 在 tag 推送时构建（amd64 + arm64），
  推 `<版本号>`、`v<版本号>`、`latest`；tag 必须与 `package.json` 版本一致。
- 同一 workflow 的 `workflow_dispatch`（`ref=main`）另推 `:edge` 与 `:sha-<短哈希>`
  （仅 amd64，不动 `latest`），供服务器上先行验证未发版代码；`tag=` 补推旧版本时只写版本 tag。
- `.env` 里 `IMAGE_TAG` 决定拉哪个 tag，`SERVER_VERSION` 决定容器自报的版本；
  更新脚本会把两者一起改成目标版本，起不来时自动回滚并重建旧容器。
- 更新前会校验目标 tag 在 ghcr.io 上确实存在，避免「版本号已改、镜像还没推」时白停机。
- 1Panel 面板用户见下一节「1Panel 编排部署」。

**Android 热更新**：只改了 JS 的更新不必发新 APK。把 Release 里的 `dustnote-android.bundle` 和
`dustnote-android.bundle.json` 放进宿主的 `/opt/dustnote-downloads/`（容器内 `/downloads/`）即发布，
设备启动时自动下载、验签，重启后生效；管理台「配置 → Android 热更新」可一键停发回滚。
签名密钥、原生指纹与排障见 [docs/android-hot-update.md](../docs/android-hot-update.md)。

## 1Panel 编排部署

1Panel 的「容器 → 编排」可以直接跑 `docker-compose.ghcr.yml`：面板会把对话框里的
「环境变量」文本框写进编排目录下的 `.env`，compose 的 `${...}` 插值与 `env_file` 都读它。

1. **容器 → 编排 → 创建编排**
2. **名称**：`dustnote`；**路径**保持默认（`/opt/1panel/docker/compose/dustnote`）
3. **Compose 内容**：粘贴 `docker-compose.ghcr.yml` 全文
4. **环境变量**：粘贴下面这份（`JWT_SECRET` 必须换成 `openssl rand -base64 48` 的输出，
   占位值会被服务端拒绝启动）

   ```ini
   IMAGE_TAG=2.5.55
   SERVER_VERSION=2.5.55
   PORT_BIND=127.0.0.1
   PORT=8080
   WEB_ORIGIN=https://napi.iniess.cn
   JWT_SECRET=<openssl rand -base64 48 的输出>
   BACKUP_ENCRYPTION_KEY=
   TRUST_PROXY=1
   LOG_LEVEL=info
   RECOMMENDED_CLIENT_VERSION=2.5.55
   ```

5. 勾选「拉取镜像」，创建后启动

**反向代理与证书**：1Panel 的 OpenResty 是 host 网络（`network_mode: host`），
在「网站 → 创建网站 → 反向代理」把代理目标填 `http://127.0.0.1:8080` 即可；证书在
网站设置里申请 Let's Encrypt，并打开「强制 HTTPS」（即 80 → 301 收口）。
容器端口保持只绑回环，不要改成 `0.0.0.0`。

**更新**：编排 → 编辑 → 把 `IMAGE_TAG` 与 `SERVER_VERSION`（以及 `RECOMMENDED_CLIENT_VERSION`）
改成新版本号 → 保存 → 启动（或「重建」并勾选拉取镜像）。`pull_policy: always` 保证
即使 tag 没变也会向 GitHub 校验镜像；目标 tag 在 ghcr.io 上不存在时拉取会直接失败报错。

> **「重启」不会换镜像。** 重启只是把旧容器再起一遍，`pull_policy` 只在 `up`（启动 / 重建）
> 时生效——发版后只点「重启」，容器会继续跑旧镜像。更新后用下面两条确认容器换到了刚拉下来的镜像
> （两行输出一致才算成功）：
>
> ```bash
> docker inspect dustnote --format '{{.Image}}'                                      # 容器在用的
> docker image inspect ghcr.io/hermitweb/dustnote:<IMAGE_TAG> --format '{{.Id}}'     # 刚拉下来的
> ```

**跟踪未发版代码（`IMAGE_TAG=edge`）**：`edge` 是会移动的 tag，每次更新都是
「编排 → 重建（勾选拉取镜像）」，不需要改任何版本号。但容器自报的版本号**不会变**
（仍是 `SERVER_VERSION`），只能靠上面的镜像 ID 对比来确认是否更新成功；edge 也没有回滚锚点，
服务器上验证通过后请尽快发 tag、把 `IMAGE_TAG` 切回版本号。

**别依赖默认的 `latest`**：`latest` 只在推送 `vX.Y.Z` tag 时移动，补推旧版本不会动它。
`.env` 里不写 `IMAGE_TAG` 时 compose 会拉 `latest`，可能拿到很旧的镜像——务必显式写版本号。

> 若面板版本较老、创建对话框没有「环境变量」字段：用「文件」在编排目录下新建
> `.env`，内容同上，再点启动。

**1Panel 常见报错对照**（创建编排时面板会先用「环境变量」内容跑一次
`docker compose config`，那一刻 `.env` 还没落盘）：

| 报错                                                                                                                | 原因与处理                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `required variable JWT_SECRET is missing a value`                                                                   | 「环境变量」文本框为空或没写 `JWT_SECRET`，按上面第 4 步补上再提交                                                                                                                                                                                                                                                                             |
| `env file ... not found`                                                                                            | Compose < 2.24 不认 `required: false`：先用「文件」在编排目录建好 `.env`，再创建编排                                                                                                                                                                                                                                                           |
| 启动后反复重启，日志 `SqliteError: unable to open database file`（栈里有 `ensureBackupBeforeDestructiveMigration`） | 备份卷（`dustnote-backups`）属主是 root，容器以 `dustnote` 运行写不进 `BACKUP_DIR`。一次性修正：`docker run --rm --user 0 --entrypoint sh -v <卷名>:/b <镜像> -c 'chown -R dustnote:dustnote /b'` 后重建容器。镜像修复后新建的卷不再有这个问题；已有卷仍需执行这一次 chown。同时说明每日自动备份此前大概率也一直在失败，修好后 60 秒会补跑一次 |

## 环境变量

| 变量             | 默认值                 | 说明                                    |
| ---------------- | ---------------------- | --------------------------------------- |
| `PORT`           | `8080`                 | 宿主机映射端口（HTTP 模式）             |
| `WEB_ORIGIN`     | `http://localhost`     | Web 前端 origin（CORS 白名单）          |
| `SERVER_VERSION` | `2.0.1`                | 服务端版本号                            |
| `JWT_SECRET`     | `dev-secret-change-me` | JWT 签名密钥（**生产必须修改**）        |
| `LOG_LEVEL`      | `info`                 | 日志级别（trace/debug/info/warn/error） |
| `DOMAIN`         | `localhost`            | 域名（仅 TLS 模式）                     |

## 常用命令

```bash
# 停止
docker compose down

# 停止并删除数据卷（⚠️ 不可恢复）
docker compose down -v

# 查看服务状态
docker compose ps

# 查看健康检查结果
docker inspect --format='{{.State.Health.Status}}' dustnote

# 进入容器
docker compose exec dustnote sh

# 备份数据库
docker compose exec dustnote cp /app/server/data/dustnote.db /tmp/dustnote-backup.db
docker cp dustnote:/tmp/dustnote-backup.db ./dustnote-backup.db

# 升级版本
git pull
docker compose up -d --build
```

## 架构

```
                    ┌─────────────────────────────────┐
                    │         Docker Host              │
                    │                                   │
  :80/:443 ────────►│  Caddy (TLS 模式)                 │
                    │    ↓ reverse_proxy                │
                    │  dustnote:3210                    │
                    │    ↓                              │
  :8080 ───────────►│  dustnote (HTTP 模式, 直连)       │
                    │    ↓                              │
                    │  dustnote-data (SQLite 卷)        │
                    └─────────────────────────────────┘
```

- **HTTP 模式**：宿主机 :8080 → 容器 :3210，适合反代已有 Nginx
- **TLS 模式**：Caddy :80/:443 → dustnote :3210，自动 HTTPS

## 健康检查

`GET /api/v1/health` 返回：

```json
{
  "ok": true,
  "uptime": 3600,
  "version": "2.0.1",
  "db": "ok",
  "notesCount": 42,
  "foldersCount": 3,
  "timestamp": "2026-07-26T08:00:00.000Z"
}
```

Docker 内置健康检查每 30 秒调用一次，3 次失败后标记 unhealthy。

## 故障排查

### 容器启动失败

```bash
docker compose logs dustnote
```

常见原因：

- 端口被占用：修改 `.env` 中的 `PORT`
- 数据卷权限：确保 `dustnote-data` 卷可写

### 数据库锁定

SQLite 在高并发下可能出现锁定。DustNote 使用 WAL 模式，单实例部署足够。
如需多实例，请改用外部 PostgreSQL（未来支持）。

### Caddy 证书申请失败

- 确认域名 DNS 已指向服务器
- 确认 80/443 端口已开放
- 查看 Caddy 日志：`docker compose logs caddy`
