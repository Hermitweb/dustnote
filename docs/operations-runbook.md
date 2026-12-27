# DustNote 运维手册（Runbook）

> 适用：服务端运维
> 紧急联系：GitHub Issues（安全事件走 Private Vulnerability Reporting）

## 1. 应急联系方式

| 角色           | 联系方式                        | 响应时间 |
| -------------- | ------------------------------- | -------- |
| On-call 工程师 | GitHub Issues                   | 7×24     |
| 安全事件       | Private Vulnerability Reporting | 24h      |
| 业务方         | GitHub Issues                   | 24h      |

## 2. 故障分级

| 等级 | 含义           | 示例                 | 响应 SLA |
| ---- | -------------- | -------------------- | -------- |
| P0   | 服务完全不可用 | 服务宕机、数据丢失   | 15 分钟  |
| P1   | 核心功能受损   | 登录失败、同步断裂   | 1 小时   |
| P2   | 部分功能受损   | 主题不生效、分享异常 | 4 小时   |
| P3   | 非关键问题     | UI 错位、文档错误    | 24 小时  |

## 3. 监控与告警

> ⚠️ **现状校准（2026-09 审计）**：本节此前描述的 Prometheus / UptimeRobot /
> PagerDuty 栈**并未实际部署**（代码与 compose 中均不存在），属规划性内容。
> 当前实际存在的监控面如下：

### 3.1 实际可用的监控手段

| 手段               | 说明                                                                 | 判定方法                                                |
| ------------------ | -------------------------------------------------------------------- | ------------------------------------------------------- |
| Docker healthcheck | compose 内置,30s 间隔 curl /api/v1/health                            | `docker inspect -f '{{.State.Health.Status}}' dustnote` |
| 应用健康端点       | 返回 version,不泄露业务规模                                          | `curl http://<host>:<port>/api/v1/health`               |
| Sentry 错误聚合    | **仅在 .env 配置 SENTRY_DSN 时启用**,未配置为 no-op                  | Sentry 控制台                                           |
| 结构化日志         | pino JSON 日志(含 40+ 字段脱敏),`docker compose logs`                | grep error/warn                                         |
| 备份监控           | backup-scheduler 失败会 logger.error + captureException(配置 DSN 时) | `docker compose logs dustnote \| grep 备份失败`         |

### 3.2 待建设的告警能力（规划）

- 外部拨测(UptimeRobot 类)对 /api/v1/health 的可用率监控
- 备份文件按日存在性巡检(脚本核对 backups 卷内当日 db-\*.sqlite)
- Prometheus /metrics 端点（**已实现，默认关闭**：设 `METRICS_ENABLED=true` 开启，
  `METRICS_TOKEN` 配 Bearer 鉴权；建议在反代层仅放行内网/监控器访问。
  指标含 HTTP 耗时直方图、5xx 计数、WS 活跃连接、认证锁定、备份结果、库文件大小）

## 4. 常见故障处理

### 4.1 服务宕机（P0）

**症状**：UptimeRobot 告警 / 主动反馈

**步骤**：

1. SSH 登录服务器
2. 检查容器状态：`docker compose ps`
3. 查看日志：`docker compose logs --tail=200 dustnote`
4. 常见原因：
   - 内存 OOM → 降低 Node.js `--max-old-space-size`
   - 磁盘满 → `df -h`，清理日志 / 备份
   - 配置错误 → 检查 `.env`、Nginx
5. 重启：`docker compose restart dustnote`
6. 验证：`curl https://note.example.com/api/v1/health`
7. 发事故公告：GitHub Release / 公告页 + 群通知

### 4.2 数据库损坏

**症状**：API 5xx 持续，写入失败

**步骤**：

1. 立即停止写入：`docker compose stop dustnote`
2. 备份当前文件：`cp data/dustnote.db data/dustnote.db.crash`
3. 尝试修复：
   ```bash
   docker run --rm -v $PWD/data:/data alpine sh -c \
     "apk add sqlite && sqlite3 /data/dustnote.db '.recover' | sqlite3 /data/dustnote_recovered.db"
   ```
4. 替换：`mv data/dustnote_recovered.db data/dustnote.db`
5. 重启：`docker compose up -d dustnote`
6. 验证并通知用户
7. 触发备份恢复流程（如仍异常）

### 4.3 备份失败

> ⚠️ **现状校准（2026-09 审计修订）**：备份由**服务端进程内** backup-scheduler 执行
> （启动 60s 后一次,之后每 24h 一次,保留最近 30 份）,不走系统 cron。
> 设置 `BACKUP_ENCRYPTION_KEY` 后,备份以 **AES-256-GCM 加密**为 `db-*.sqlite.enc`
> （deploy.sh / deploy.ps1 已默认生成该口令）；未设置口令时明文落盘并记 WARN,
> 敏感度等同生产库——务必设置。恢复：
> `node dist/scripts/backup.js --decrypt <备份.enc> <输出.sqlite>`。
> 注意：备份与主库同宿主同盘卷,仍需自行做 off-site 同步防整机故障（见 DEPLOY.md）。

**症状**：日志出现「备份失败」关键字 / backups 卷内文件日期停滞

**步骤**：

1. 查日志定位错误：`docker compose logs --tail=500 dustnote | grep 备份`
2. 手动触发一次（容器内）：
   ```bash
   docker exec dustnote node -e "import('./dist/scripts/backup.js').then(m=>m.runBackup())"
   ```
   或直接调 better-sqlite3 backup API：
   ```bash
   docker exec -w /app/server dustnote node -e "require('better-sqlite3')('/app/server/data/dustnote.db').backup('/tmp/backup-manual.sqlite').then(()=>console.log('ok'))"
   ```
3. 常见原因：
   - backups 卷权限错误（SQLITE_CANTOPEN）→ `chown -R 1001:0` 备份卷（容器用户 dustnote=1001）
   - 磁盘满 → 清理旧备份（调度自带 30 份滚动保留）
   - 数据卷迁移后忘改权限 → 见 DEPLOY.md 跨版本升级流程
4. 修复后核对 backups 目录出现当日 `db-*.sqlite`
5. **异地备份（推荐，防单机全损）**：本机备份卷与 server 同盘，主机硬件全损会连备份一起丢。
   启用 `deploy/monitoring/backup-cloud.mjs` 的定时任务，把每日备份推到 GCP 桶
   （service account 最小权限，见 `key-management-runbook.md` §4）：
   ```bash
   BACKUP_SERVICE_ACCOUNT_FILE=/etc/dustnote/backup-sa.json \
   GCS_BUCKET=gs://your-bucket/backups \
   node scripts/backup-cloud.mjs
   ```
   恢复：从 GCS 拉回最近一份 `db-*.sqlite` 放回 `data/`，走本章节 1-4 步。
6. **恢复演练（建议每季度一次）+ 记录**：取最近一份备份（含异地副本），在隔离环境
   启动容器指向该文件，验证 unlock + 笔记列表可正常返回。演练结果记入下方台账。
7. **日常操作走管理台**：立即备份 / 下载 / 校验 / 恢复 / 删除都在网页控制台完成
   （见 §5.3）。上面这些 CLI 仅作容器内排障——CLI 不写审计、不做确认串校验。

| 演练日期     | 备份来源 | 耗时 | 通过项 | 异常与处置 | 记录人 |
| ------------ | -------- | ---- | ------ | ---------- | ------ |
| （首次填写） |          |      |        |            |        |

> 演练台账是本章节的「可问责证据」：没有记录过的恢复 = 没验证过的恢复。
> 异地副本与本机副本**必须各演练一次**（不同失败域）。

### 4.4 同步大面积失败

**症状**：客户端报错"同步失败"

**步骤**：

1. 检查 WebSocket：`wscat -c wss://<your-domain>/sync/ws?access_token=test`
2. 检查 Nginx 配置中的 Upgrade 头
3. 检查后端日志中的 WS 错误
4. 检查防火墙是否放行 443 出站
5. 必要时降级为轮询（已在客户端实现）

### 4.5 主密码泄露

**步骤**：

1. 紧急联系用户确认
2. 强制所有 Refresh Token 失效
3. 轮换 JWT_SECRET（需所有用户重新登录）
4. 检查异常访问日志
5. 通知所有已登录用户

### 4.6 数据泄露（密文）

**症状**：检测到 SQL 注入成功 / 数据库文件外泄

**步骤**：

1. 立即隔离：停止服务 / 断网
2. 评估泄露范围：哪些表、哪些记录
3. 强制所有会话失效
4. 轮换 JWT_SECRET
5. 24h 内通知所有用户
6. 30 天后公开 postmortem
7. 修补漏洞后再上线

## 5. 服务端运维管理台（网页控制台）

> 目标：**服务起来以后的操作全部在网页里完成**，不需要 SSH、不需要改源码或环境变量。
> 入口：web 端顶栏的「服务端运维」按钮（联机模式）。

### 5.1 开启与鉴权

1. 服务端 `.env` 设置 `ADMIN_TOKEN`（`openssl rand -base64 48`）。
2. 未设置时整组 `/api/v1/admin/*` 返回 503，界面如实显示「管理台未启用」——不会退化成谁都能进。
3. token 只存在当前标签页的 sessionStorage，关闭标签页即失效；「退出管理台」立即清除。
   不要把它写进 config.json 或 localStorage（管理台 token 能删库，不能跨会话留存）。
4. 限流 10 次/分钟/IP：管理台权限横跨全部用户，不与登录爆破共用限额桶。

### 5.2 标签页与操作清单

| 标签页     | 能做什么                                                                 | 服务端接口                                  |
| ---------- | ------------------------------------------------------------------------ | ------------------------------------------- |
| 概览       | 版本 / 运行时长 / 库大小 / 计数 / 实时连接 / 最近备份 / 运行指标（按需） | `GET /admin/overview`、`GET /admin/metrics` |
| 备份       | 立即备份、下载、校验、恢复、删除                                         | `POST/GET/DELETE /admin/backups...`         |
| 用户与设备 | 列用户、展开设备、吊销设备会话、删除用户                                 | `GET/POST/DELETE /admin/users...`           |
| 分享       | 列分享、吊销                                                             | `GET/POST /admin/shares...`                 |
| 审计       | 最近 100 条审计事件                                                      | `GET /admin/audit`                          |
| 诊断       | 客户端诊断上报、清空                                                     | `GET/DELETE /admin/diagnostics`             |
| 配置       | 服务端配置（只读）、规范地址、版本政策、立即维护、重启（需开启）         | `GET/POST /admin/config...`                 |

### 5.3 备份与恢复（重点）

- **恢复不可撤销**：界面要求键入 `restore:<文件名>` 才允许提交（防手滑覆盖生产库）。
- 服务端在恢复前自动给当前库做一份现场快照（`db-<ts>.sqlite`），路径随恢复结果返回并明文展示。
- 恢复流程：校验（`integrity_check` + schema 水位）→ 现场快照 → checkpoint + 关连接 →
  旧库改名保留 → 新库落位 → 重开复核 → 成功后才删除旧库；任何一步失败自动回滚。
- **schema 水位高于当前代码的备份会被拒绝**（防「旧代码 + 新库」的降级运行）。
- 恢复替换的是数据库文件，**在途请求可能失败**：请在维护窗口执行（见 §6）。
- 加密备份（`.enc`）的校验/恢复要求服务端已配置 `BACKUP_ENCRYPTION_KEY`；
  未配置时在校验阶段即报 `encryption_key_missing`。

### 5.4 重启服务

- 默认**不可用**：`ADMIN_ALLOW_RESTART` 未开启时界面按钮禁用。
- 只有部署具备 systemd / pm2 / Docker restart 策略时才设 `ADMIN_ALLOW_RESTART=true`；
  否则进程退出即停服，那是停机不是重启。
- 触发需 `confirm=restart`；服务端先应答再退出，由 supervisor 拉起。

### 5.4.1 版本政策（运行期生效）

「强制升级线 / 最低支持版本 / 推荐版本」三个值可在管理台直接改，保存后立即对
`update-manifest` 与客户端版本校验中间件生效，**不需要改 env、不需要重启**。

- 优先级：管理台写入的值（`server_config`）> 环境变量；清空输入框 = 删除覆盖，回落 env。
- 界面会标注当前强制升级线的来源（数据库 / 环境变量），避免「改了 env 不生效」的误判。
- 每次修改写审计（`admin.update_policy_updated`）。

### 5.5 审计

管理台的每个写操作都会写 `audit_log`（事件前缀 `admin.`），「审计」页可查。
接口鉴权失败也会记 `admin.auth_failed`，但不走账号锁定——管理台没有账号可锁，
锁定只会让排障时的多次手误变成拒绝服务。

### 5.6 与 CLI 的关系

`node dist/scripts/backup.js` 等 CLI 仍可用于容器内排障，但**日常操作一律走管理台**：
CLI 不写审计、不做确认串校验，出了问题无法追溯。

## 6. 维护窗口

- **常规维护**：每周二 03:00-05:00（提前 7 天公告）
- **紧急维护**：随时进行 + 实时公告

## 7. 部署流程

### 7.1 正常发布

1. CI 全绿 → 镜像 `ghcr.io/.../dustnote:v1.x.y`
2. 在 staging 验证（详见 §8）
3. 维护窗口内 `docker compose pull && up -d`
4. 观察 5 分钟 → 健康检查 → 切流量
5. 通知用户"已完成升级"

### 7.2 回滚

```bash
# 拉取旧版本
docker pull ghcr.io/Hermitweb/dustnote:v1.x.(y-1)
# 修改 docker-compose.yml 镜像 tag
docker compose up -d
# 验证
curl https://note.example.com/api/v1/health
```

## 8. 预发布验证

staging 环境（独立域名）跑：

- [ ] 健康检查通过
- [ ] 主密码设置 + 解锁
- [ ] 笔记 CRUD
- [ ] 主题切换
- [ ] 分享创建 + 公开访问
- [ ] WebSocket 实时同步
- [ ] 导入 .docx
- [ ] 导出 JSON
- [ ] 备份与恢复
- [ ] 管理台备份 / 恢复 / 吊销 / 审计可追溯（见 §5）
- [ ] 错误监控接入正常

## 9. 容量规划

| 资源       | 当前       | 6 个月预测 | 12 个月预测 | 行动阈值   |
| ---------- | ---------- | ---------- | ----------- | ---------- |
| CPU        | 30%        | 40%        | 50%         | > 70% 升级 |
| 内存       | 1GB / 2GB  | 1.2GB      | 1.5GB       | > 80% 升级 |
| 磁盘       | 5GB / 20GB | 8GB        | 15GB        | > 80% 扩容 |
| 带宽       | 10Mbps     | 20Mbps     | 50Mbps      | > 70% 升级 |
| 数据库大小 | 50MB       | 200MB      | 500MB       | > 1GB 评估 |

> **数据库大小备注（LIFE-022）**：server 内置 `backup-scheduler` 自动维护——WAL 每次备份前 checkpoint、
> VACUUM 每约 7 日一次，故大量删除后主库会物理变小，无需手动 VACUUM。库增长主要由附件驱动。
> 紧急回收：`docker exec dustnote node -e "require('better-sqlite3')('/app/server/data/dustnote.db').exec('VACUUM')"`。

## 10. 安全事件响应

详见 [security-model.md](./security-model.md)

## 11. 关键脚本位置

> ⚠️ **现状校准（2026-09 审计）**：`backup.sh` / `restore.sh` / `attachments/`
> 不存在——备份走进程内 backup-scheduler,数据在命名卷内。真实布局：

```
/opt/dustnote-server-v<version>/   # 每版本一个目录(compose project 名随之)
├── docker-compose.yml
└── .env                           # SERVER_VERSION/RECOMMENDED_CLIENT_VERSION/WEB_ORIGIN/JWT_SECRET
命名卷（随 compose project 命名,跨版本需迁移）:
├── <project>_dustnote-data        # → /app/server/data/dustnote.db（WAL 模式）
└── <project>_dustnote-backups     # → /app/server/backups/db-*.sqlite（滚动 30 份）
宿主:
└── /opt/dustnote-downloads/       # 发版产物(exe/apk),update-manifest 动态算 sha256
                                   #   + Android 热更新包 dustnote-android.bundle(.json),见 android-hot-update.md
```

### 11.1 监控栈（已落地，未在本手册部署说明）

`deploy/monitoring/` 提供 Grafana + Prometheus + Alertmanager 栈（主仓 compose 只带 `dustnote` 服务）。
启用方式（与主 server 同机部署）：

```bash
cd deploy/monitoring
# 1) 改 monitoring.env（默认 Grafana admin 是占位，必须换强口令）
# 2) 启动监控栈（仅监控，不动主 server）
docker compose -f docker-compose.monitoring.yml up -d
# 3) 验证：http://<host>:9090（Prometheus）/ :3000（Grafana）/ :9093（Alertmanager）
# 4) 告警路由到飞书 webhook（alertmanager.yml 已预配置）
```

> 监控栈的 Prometheus 抓 `dustnote:3210/metrics`（server 已暴露 Prometheus 端点）。
> 详细部署与变量见 `deploy/monitoring/README.md`。

**备份一致性提取**（容器内无 sqlite3 CLI,直接 cp 主库文件只有 4KB——数据在 WAL）：

```bash
docker exec -w /app/server dustnote node -e "require('better-sqlite3')('/app/server/data/dustnote.db').backup('/tmp/x.db').then(()=>console.log('ok'))"
docker cp dustnote:/tmp/x.db ./backup-$(date +%F).db
```

## 12. 值班交接

每次 On-call 轮转前需：

- [ ] 阅读上周事故报告
- [ ] 检查所有监控正常
- [ ] 确认 SSH 密钥、Vault 权限有效
- [ ] 测试告警通道
- [ ] 更新值班表
