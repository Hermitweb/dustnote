# DustNote · 尘渊笔记

> 🌿 极简 · 清新 · 跨端 · 安全——一款 E2EE 端到端加密的个人笔记系统

![Status](https://img.shields.io/badge/status-v2.5.56-blue)
![License](https://img.shields.io/badge/license-MIT-green)
![Node](https://img.shields.io/badge/node-20%2B-blue)
![E2EE](https://img.shields.io/badge/encryption-AES--256--GCM-purple)
![Platforms](https://img.shields.io/badge/platforms-5-brightgreen)
![Modes](https://img.shields.io/badge/modes-standalone%20%2F%20online-teal)

> 项目官网：<https://hermitweb.github.io/dustnote/>（站内零第三方请求，页面即仓库 `site/`，由 GitHub Pages 发布）

## 特性

- 🔐 **端到端加密**——AES-256-GCM，服务端仅存密文，完全看不到明文；两步验证（TOTP）可选
- 🏠 **单机/联机双模式**——无服务器也能独立运行（单机模式），连接服务器解锁跨设备同步（联机模式）
- 📝 **Markdown 编辑器**——左编辑右预览 + 所见即所得（WYSIWYG）双模式
- 🔍 **秒级全文检索**——客户端中文分词建索引（E2EE 下服务端无法检索），标题加权 + 命中高亮
- 🎨 **七套主题 × 亮暗双模式**——尘心晨光 / 雾霭蓝调 / 暮色森林 / 焦糖暖光 / 樱粉物语 / 极简白 / 液态玻璃，玻璃材质可开关，小程序与移动端暗色跟随系统
- 🎙️ **语音听写**——Android 编辑页一键语音转文字，实时追加正文
- 📄 **模板新建**——内置预设模板 + 占位符填充，从列表页一键创建
- 📥📤 **导入导出**——支持 .txt / .md / .docx 导入；导出 Markdown / HTML / PDF / JSON 备份
- 🔗 **分享笔记**——生成独立链接，可设密码（4 位起）和有效期（联机模式）；单机模式支持文件导出分享
- 📁 **文件夹 + 标签**——自由组织笔记结构；新建笔记记住上次所在文件夹
- ✅ **多选批量操作**——选择多条笔记，一键移动/置顶/收藏/删除，回收站批量恢复/彻底删除
- 🔄 **实时同步**——WebSocket 推送，1 秒内同步到所有在线设备（联机模式）；离线队列 + 版本冲突三方合并
- 📱 **跨平台**——Web（支持 PWA 安装）/ 桌面 (Windows x64+ARM64 / macOS / Linux) / Android / iOS(规划中) / 微信小程序
- 🐳 **一键部署**——Docker Compose，5 分钟上线（自托管服务器）；每日自动备份数据库
- 🔄 **自动更新**——应用内检查自建更新清单，从自托管服务器下载 + SHA-256 校验（fail-closed）后启动安装向导，不依赖 GitHub

## 双模式架构（v2.0.0 新增）

DustNote v2.0.0 引入**单机/联机双模式架构**，让客户端在完全没有服务器的情况下也能独立运行。

| 能力                  | 单机模式（standalone）                                        | 联机模式（online）                 |
| --------------------- | ------------------------------------------------------------- | ---------------------------------- |
| 主密码 setup/unlock   | 本地 KDF 派生 + 比对（无 JWT）                                | 调 `/auth/setup`、`/auth/unlock`   |
| 笔记/文件夹/标签 CRUD | LocalRepository（IndexedDB / AsyncStorage / Taro.setStorage） | RemoteRepository（API + 离线队列） |
| 分享                  | **仅文件导出**（txt / md / html / pdf）                       | 在线分享链接 + 文件导出            |
| 跨设备同步            | **不支持**                                                    | WebSocket + 离线队列               |
| 设备管理              | **不支持**（UI 隐藏）                                         | 支持                               |
| 服务端依赖            | 无                                                            | 必需                               |

**模式切换**：支持 standalone ↔ online 一键迁移，数据不丢失（详见 docs/ 单机模式设计说明）。

**关键设计**：

- masterKey 随机生成 + 双重包装（passwordWrappedMasterKey + wrappedMasterKey）
- recover 后 masterKey 保留，笔记密文无需重加密
- 客户端锁定（6 次失败锁 15 分钟）防止离线爆破

## 平台覆盖

| 平台               | 状态    | 构建方式                 | 分发                                                  |
| ------------------ | ------- | ------------------------ | ----------------------------------------------------- |
| **Web**（PWA）     | ✅      | Vite                     | 静态文件 / Docker / PWA 安装                          |
| **桌面** (Tauri 2) | ✅      | `pnpm build:desktop`     | Windows NSIS（x64 / ARM64）/ Linux 桌面集成包 / macOS |
| **微信小程序**     | ✅      | `pnpm build:miniprogram` | 微信审核上传                                          |
| **H5 移动版**      | ✅      | `pnpm build:h5`          | 静态文件部署                                          |
| **Android**        | ✅      | `pnpm build:android`     | APK 分发                                              |
| **iOS**            | ⚠️ 跳过 | 需 macOS + Xcode         | RN 代码已编写，未来可构建                             |

> macOS 桌面 vpk pack 实测需 macOS 硬件，release.yml 已有 `continue-on-error: true`。

### Windows 安装包选择（二选一）

| 安装包                                               | 安装体验                                                                                                                                                                                                                 | 适用     |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| `DustNote_<版本>_x64-setup.exe` / `_arm64-setup.exe` | **完整安装向导**：安装路径选择、单机/全机安装模式、WebView2 环境检测/自动安装、控制面板卸载程序；**内置应用内更新**（自建 manifest 检查 + 自托管服务器下载 + SHA-256 校验后启动向导）；向导语言跟随系统（简体中文/英文） | 推荐默认 |
| `*_x64-portable.zip`                                 | 免安装解压即用，无自动更新                                                                                                                                                                                               | 绿色便携 |

## 快速开始

DustNote 提供两种使用模式，无需任何配置即可选择：

### 模式 A：单机使用（无需服务器）

1. 下载客户端安装包（[GitHub Releases](https://github.com/Hermitweb/dustnote/releases/latest)），或直接使用官方 Web 端 <https://napi.iniess.cn/>（自托管见 [deploy/README.md](./deploy/README.md)）
2. 首次启动选择「🏠 单机使用」
3. 设置主密码 + 抄写恢复码
4. 开始使用，数据存储在本地（IndexedDB / AsyncStorage / Taro.setStorage）

> **单机模式特点**：零服务器依赖、隐私优先、设备丢失则数据丢失（建议定期导出 JSON 备份）

### 模式 B：连接服务器（联机模式）

1. **部署服务器**（详见 [DEPLOY.md](./DEPLOY.md)）：

   ```bash
   # 一条命令：从 GitHub 拉取部署包并完成部署（自动装 Docker、生成随机 JWT_SECRET、构建启动、健康检查）
   curl -fsSL https://raw.githubusercontent.com/Hermitweb/dustnote/main/deploy/install.sh | bash

   # 中国网络：自动切换国内镜像源
   curl -fsSL https://raw.githubusercontent.com/Hermitweb/dustnote/main/deploy/install.sh | bash -s -- --cn

   # 公网 + 域名（Caddy 自动 HTTPS）
   curl -fsSL https://raw.githubusercontent.com/Hermitweb/dustnote/main/deploy/install.sh | bash -s -- --domain notes.example.com
   ```

2. **客户端连接**：首次启动选择「🌐 连接服务器」→ 输入服务器地址 → 设置主密码

> **联机模式特点**：跨设备同步、在线分享、服务端定期备份

### 模式切换

支持 standalone ↔ online 一键迁移，数据不丢失：

- 单机 → 联机：上传数据到服务器
- 联机 → 单机：下载数据到本地

详见 docs/ 单机模式设计说明 §7。

### 前置条件（开发者）

- [Node.js](https://nodejs.org) 20 / 22 / 24 LTS（better-sqlite3 已升级 12.x，原生支持 Node 24；旧版 11.x 才存在 Node 24 崩溃问题）
- [pnpm](https://pnpm.io) 9.x+
- Windows 开发需安装 Python 3 与 Visual Studio Build Tools（用于编译 `better-sqlite3`）
- 构建 Android 需安装 [Android Studio](https://developer.android.com/studio) 与 Android SDK 34（详见 [mobile/README.md](./mobile/README.md)）
- 构建桌面安装包需安装 [Rust](https://www.rust-lang.org/tools/install) 与 Tauri 依赖（详见 [desktop/README.md](./desktop/README.md)）

### 本地开发

```bash
# 1. 安装依赖
pnpm install

# 2. 启动后端 + Web 端 + 桌面端
pnpm dev

# 3. 单独启动小程序 H5 版（可选）
pnpm dev:h5

# 打开浏览器访问
# Web: http://localhost:5173
# 小程序 H5: http://localhost:10086
# API: http://localhost:3210/api/v1/health
```

### 生产部署（Docker）

**① 一条命令安装部署**（从 GitHub 拉取部署包 → 自动装 Docker → 构建启动 → 健康检查）：

```bash
# Linux / macOS
curl -fsSL https://raw.githubusercontent.com/Hermitweb/dustnote/main/deploy/install.sh | bash
curl -fsSL https://raw.githubusercontent.com/Hermitweb/dustnote/main/deploy/install.sh | bash -s -- --cn --domain notes.example.com

# Windows（PowerShell）
powershell -ExecutionPolicy Bypass -Command "iwr -UseBasicParsing https://raw.githubusercontent.com/Hermitweb/dustnote/main/deploy/install.ps1 | iex"
```

**② 已有仓库 / 部署包：本地一键部署**：

```bash
# Linux / macOS
./deploy/deploy.sh                 # HTTP（默认 8080 端口）
./deploy/deploy.sh --cn            # 中国网络镜像源
./deploy/deploy.sh --domain notes.example.com   # 公网 + Caddy 自动 HTTPS

# Windows（PowerShell）
powershell -ExecutionPolicy Bypass -File deploy\deploy.ps1
powershell -ExecutionPolicy Bypass -File deploy\deploy.ps1 -Cn
```

**③ 手动方式**（需已安装 Docker）：

```bash
cp .env.example .env               # 编辑 .env，填写你的域名
docker compose up -d --build
curl http://localhost:8080/api/v1/health
```

完整部署文档见 [DEPLOY.md](./DEPLOY.md)（含 Docker Compose / 手动部署 / 反向代理 / HTTPS / 备份恢复 / 升级 / 故障排查）。

### 手动部署（无 Docker）

```bash
# 1. 构建
pnpm build:shared && pnpm build:server && pnpm build:web

# 2. 启动服务端
cd server
NODE_ENV=production DB_PATH=./data/dustnote.db WEB_ORIGIN=https://your-domain.com node dist/index.js

# 3. 部署 Web 静态文件（用 nginx 反代）
# web/dist/ → nginx 静态根目录
# /api/*  → localhost:3210 反代
```

## 项目结构

```
dustnote/
├── shared/           # 跨端共享：加密原语、API 契约、类型、主题种子、设计令牌
├── server/           # 后端 (Express + better-sqlite3 + WebSocket)
├── web/              # Web 端 (React + Vite + Tailwind)，桌面端复用它
├── desktop/          # 桌面端 (Tauri 2)
├── mobile/           # 移动端 (React Native)
├── miniprogram/      # 小程序与 H5 (Taro 3)
├── site/             # 项目官网 (Vite + Tailwind)，发布到 GitHub Pages
├── client-core/      # 三端共用的客户端内核（仓库层 / 同步 / 加密编排）
├── scripts/          # 门禁与工程脚本（每条门禁都有同名 *.test.mjs）
├── deploy/           # 自托管部署包 + monitoring/（Prometheus/Alertmanager/拨测）
├── docs/             # 文档，索引见 docs/README.md
├── .github/workflows/# CI、发版、拨测、Pages 部署
├── Dockerfile        # 多阶段构建（COPY 是白名单，由 docker:check 守）
└── docker-compose.yml
```

## 功能

### 笔记管理

- 新建、编辑、删除、恢复笔记
- 设为收藏 ⭐ / 置顶 📌 / 移动到文件夹 📁 / 标签
- Markdown 实时预览（防抖渲染）+ WYSIWYG 编辑
- 全文检索（中文分词倒排索引，本地加密数据可用）
- 自动保存（1.5s 防抖）+ 版本冲突检测与三方合并
- 回收站（软删除 30 天）+ 笔记历史版本（联机）

### 端到端加密 (E2EE)

- 新账号默认 PBKDF2-SHA256 100000 派生（移动端走原生 quick-crypto；Argon2id 保留兼容历史账号）
- AES-256-GCM 加密每条笔记（AAD 绑定 + HKDF 分叉）
- 服务端零明文，数据泄露不影响安全
- 10 位恢复码可重置主密码（masterKey 保留，笔记无需重加密）
- 可选 TOTP 两步验证（防重放计数器）

### 多端同步

- WebSocket 实时推送（<1s 延迟）
- 跨设备即时同步，离线队列自动重放
- 同账号任意平台无缝衔接

### 部署管理

- Web 端内置部署管理页面（顶栏 🛠️ 按钮）
- 配置 API 地址后下载各平台免配置文件
- 应用内设置可随时查看/修改服务器地址（已联机时自动回填当前地址）
- 服务端每日自动备份数据库（better-sqlite3 backup API，保留最近备份）

## 构建与分发

```bash
pnpm build:web          # Web 静态文件 → web/dist/
pnpm build:desktop      # 桌面安装包 → desktop/src-tauri/target/release/bundle/
pnpm build:miniprogram  # 微信小程序 → miniprogram/dist/
pnpm build:h5           # H5 移动版 → miniprogram/dist/
pnpm build:android      # Android APK
pnpm build:ios          # iOS (仅 macOS)
pnpm docker:up          # Docker 部署
```

## 技术栈

| 层     | 技术                                                                                |
| ------ | ----------------------------------------------------------------------------------- |
| 加密   | PBKDF2-SHA256 / Argon2id（兼容）+ AES-256-GCM（Web Crypto / quick-crypto / @noble） |
| 前端   | React 18 + Vite 5 + Tailwind CSS 3 + Zustand                                        |
| 桌面   | Tauri 2 (Rust)                                                                      |
| 移动   | React Native 0.74                                                                   |
| 小程序 | Taro 3.6 + React                                                                    |
| 后端   | Express 4 + better-sqlite3 + WebSocket (ws)                                         |
| 部署   | Docker + Nginx                                                                      |

## 文档

**全部文档的索引在 [docs/README.md](./docs/README.md)**——那一份是唯一权威目录，
`pnpm docs:check` 会保证每篇文档都能从索引走到（孤儿文档直接拦下）。

常用入口：

| 我要…                      | 看这里                                                                                                                 |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 第一次用、搞清双模式       | [用户使用手册](./docs/user-guide.md)                                                                                   |
| 装客户端 / 卸载 / 静默部署 | [安装与卸载指南](./docs/installation-guide.md)                                                                         |
| 自己起一台服务器           | [引导式自托管](./docs/self-hosting.md) · [部署参考手册](./DEPLOY.md) · [上线检查单](./docs/production-checklist.md)    |
| 想知道系统怎么搭的         | [架构总览](./docs/architecture.md) · [架构决策记录](./docs/adr/)                                                       |
| 看接口                     | [API 清单](./docs/api.md)（由 `pnpm api:gen` 从路由代码生成，`api:check` 防漂移）                                      |
| 出问题了                   | [常见问题](./docs/faq.md) · [运维手册](./docs/operations-runbook.md) · [兼容性矩阵](./docs/compatibility-matrix.md)    |
| 关心隐私与合规             | [隐私政策](./docs/privacy-policy.md) · [服务条款](./docs/terms-of-service.md) · [Cookie 政策](./docs/cookie-policy.md) |
| 看它现在到底什么状态       | [服务状态页](./docs/status.md) · [发展路线图](./docs/roadmap.md)（含台账与不做清单）                                   |
| 想改界面                   | [UI 优化方案](./docs/ui-optimization.md) · [图标对照表](./docs/ui-icon-map.md)                                         |

更新日志见 [CHANGELOG.md](./CHANGELOG.md)。

## 开发

```bash
pnpm install    # 安装依赖
pnpm dev        # 起后端 + Web
pnpm verify     # 本地跑完 CI 的全部门禁（提交前该过的都在这一条里）
pnpm build      # 构建所有包
pnpm clean      # 清理构建产物
```

> `pnpm verify` 与 CI 的 lint job 是同一套命令，不是「本地宽松、CI 严格」。
> 新增门禁时同时加进 verify 与 ci.yml，否则它会变成一条只有人记得跑才生效的规矩。

### 门禁总表

每条门禁都对应一次真实踩坑，不是预防性装饰。

| 命令                         | 拦的是什么                                                            | 由来                                                                                                                   |
| ---------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`             | 跨包类型漂移（shared 改一处，五端都要重算）                           | —                                                                                                                      |
| `pnpm lint` / `format:check` | 风格与危险写法                                                        | prettier 与生成器互打的表已进 `.prettierignore`，避免「格式化即漂移」                                                  |
| `pnpm lint:scripts`          | 门禁脚本自己写错                                                      | 守卫没人守卫，就得自己可 lint                                                                                          |
| `pnpm test`                  | 582 条单测（七包）                                                    | 覆盖率阈值 CI 强制                                                                                                     |
| `pnpm test:monitoring`       | 告警桥、拨测、nginx 守卫、action 钉版守卫的自测                       | 监控系统自己也得被监控                                                                                                 |
| `pnpm docker:check`          | Dockerfile `COPY` 白名单漏文件；compose 端口重复/互斥绑定             | 前者：升级现场连挂两次，CI 全绿、本地全绿，服务器构建必炸。后者：v2.5.56 包内 8080 双绑，容器起不来、线上中断 2.5 分钟 |
| `pnpm tokens:check`          | 小程序令牌与 `shared` 设计令牌漂移                                    | 小程序曾自己抄一份色值，改主题只改一半                                                                                 |
| `pnpm security:headers`      | nginx `add_header` 不继承导致整套安全头静默消失                       | 线上实测 `/api/`、`/metrics` 丢了 CSP                                                                                  |
| `pnpm action:pins`           | 钉了不存在 / 与注释版本不符的 action SHA                              | nightly 拨测因假 SHA 静默失效，6 次排期全没跑                                                                          |
| `pnpm docs:check`            | 文档死链、锚点无落点、孤儿文档                                        | 首跑揪出 67 处，其中 18 条指向早已删除的 `.trae/documents/`                                                            |
| `pnpm env:check`             | 部署清单与代码读取的变量双向不一致                                    | 少一个变量的表现不是构建失败，而是「照文档装完，某功能静默走默认值」                                                   |
| `pnpm workflows:check`       | workflow 文件结构（缺 runs-on / needs 拼错 / 无超时）                 | GitHub 对 workflow 是整份拒绝，本地没有任何命令会因此变红                                                              |
| `pnpm api:check`             | `docs/api.md` 与真实路由表漂移                                        | 清单由 `api:gen` 从 `app.ts` 挂载顺序生成，不手抄                                                                      |
| `pnpm i18n:check`            | 三端词典键不齐、文案里混进 emoji 图标                                 | 图标一律走 `docs/ui-icon-map.md` + SVG                                                                                 |
| `pnpm sw:check`              | Service Worker 缓存版本没跟着发布走                                   | 老 SW 兜住新页面是典型的「用户看不到更新」                                                                             |
| `pnpm readme:check`          | README 徽章版本与实际版本不符                                         | 版本号靠 `bump-version.mjs` 多点同步，漏一处即拦                                                                       |
| `pnpm build:site`            | 官网构建 + 内容守卫（版本、平台表、安全结论、零第三方请求、配色同源） | 官网写歪比没有官网更糟                                                                                                 |
| nginx -t（仅 CI）            | 部署配置语法                                                          | 本机无 docker 时跑不到，容器是一体化的，写错就是下次升级起不来                                                         |

## 贡献

欢迎提交 PR 和 Issue。

安全问题请邮件联系，**不要**在公开 Issue 中报告。

## 许可证

[MIT](./LICENSE)
