# 更新日志

本项目所有显著变更记录于此。格式基于 [Keep a Changelog](https://keepachangelog.com/)，版本遵循 [Semantic Versioning](https://semver.org/)。

## [Unreleased]

## [2.5.56] - 2026-12-29

### 新增

- **跨端功能配置与操作状态同步**：服务端新增 `client_state` 表（迁移 23）与
  `GET/PATCH /api/v1/client-state`（乐观锁 `baseVersion`，冲突返回 409
  `version_mismatch` + `current`），管理台新增 `GET/PATCH
/api/v1/admin/users/:id/client-state`（`updatedBy=admin`）；WS 新增 `state` 频道广播
  `state_changed`。`client-core` 新增 `ClientStateSync`（本地乐观更新、立即上传、
  待同步补丁持久化、冲突重放、断线重连补同步）；Web / Android / 小程序统一同步
  `allowScreenshot`、`diagnosticsEnabled`、`reducedMotion` 等功能开关及
  `openNoteId / editingNoteId / editing` 操作状态，任一端修改即时生效并同步到其他端。
- **各端功能补齐**：
  - Mobile：模板创建/编辑/删除 UI、分享密码与有效期选项、强制升级阻断页、诊断查看/清除、
    文件夹排序/branch/icon。
  - 小程序：诊断上报与查看/清除、`update-manifest` 强制升级阻断、文件夹排序/icon、
    模板 PATCH 编辑、离线队列覆盖扩展（DELETE、文件夹与模板操作）。
  - Web / 桌面：模板元数据编辑、folder icon/branch 选择器、用户侧服务端诊断查看/清除、
    恢复码轮换 UI、全局 410 拦截、桌面 updater 政策字段（强制/最低/推荐版本、
    mandatory、维护窗口、410/503 与 macOS/Linux 产物）。
  - 剪藏扩展：refresh token 静默续签、410 响应体解析并调用 `update-manifest`
    展示升级版本与下载地址。

### 修复

- **容器内备份目录权限**：镜像从未创建 `/app/server/backups`，命名卷被 Docker 建成 root
  属主，非 root 的 `dustnote` 写不进去。2.5.55 新增的破坏性迁移（id 22）的备份门槛因此
  把服务卡在重启循环（`SqliteError: unable to open database file`），每日自动备份此前
  也一直失败。镜像改为自带该目录；门槛在 `BACKUP_DIR` 不可写时退到数据目录旁边补备份
  （不再拖垮启动），两处都写不进时给出可照着做的报错。已有卷需一次性 `chown`
  （见 `deploy/README.md` 的 1Panel 排障表）。
- **`db.test.ts` 的 mock 路径**：`vi.mock('../env.js')` 写错一级目录（`db.ts` 导入的是
  `./env.js`），mock 从未生效，用例实际写进了真实 `server/backups`；已改为 `./env.js`
  并补两条备份降级路径的用例。
- **侧栏笔记右键菜单**：侧栏展开文件夹后的笔记条目此前右键无反应（只有右侧列表有菜单），
  现在与右侧列表同一套动作（收藏 / 置顶 / 分享 / 重命名 / 移动 / 导出 / 删除）。
- **右键菜单显示原始 key**：右侧列表菜单的「移动到 / 删除」显示 `sidebar.menu_move` /
  `sidebar.menu_delete`，这两个 key 没进词典；已补中英两份。
- **批量选择**：点「选择」此前会自动全选；选择态下再点「取消全选」会直接退出选择；
  取消最后一个勾选也会退出。现在「选择」只进入选择态（不预选），「全选 / 取消全选」只切换
  勾选、不改变选择态，取消最后一个勾选仍留在选择态，退出用底部工具条的关闭按钮。
- **部署管理页 400**：读取 / 登记规范地址（`GET/POST /api/v1/config/server-endpoint`）
  的请求漏带 `X-Client-*` 头，被版本校验中间件以 `missing_client_headers` 400 拦下；已补。
- **侧栏笔记标题溢出**：侧栏展开文件夹后的笔记条目按钮没有撑满宽度，长标题不会缩略、
  直接溢出被覆盖；补 `w-full` 让 `truncate` 生效。
- **侧栏排序与拖拽排序**：文件夹区新增排序选择（手动拖拽 / 名称 / 更新时间 / 笔记数）。
  手动模式下可拖拽文件夹（写回服务端 `sortOrder`，`PATCH /folders/:id` 新增该字段）和
  笔记（同文件夹内重排，顺序存本机）；把笔记拖到别的文件夹的笔记上等于移动到该文件夹。
- **模板弹窗被压缩在左侧**：弹窗渲染在侧栏 `<aside>` 内，侧栏的 `backdrop-filter` 给
  `fixed` 后代造了包含块；改为在 `</aside>` 之外渲染。
- **移动弹窗完善**：新增 `MoveDialog` 组件（可搜索的文件夹树、层级缩进、当前位置标记并
  禁用、移动文件夹时排除自身与后代、↑↓ / Enter 键盘操作），侧栏与批量移动共用。

## [2.5.55] - 2026-12-27

### 新增

- **Android 热更新（JS OTA，自研）**：只改 JS 的更新不必重装 APK。更新清单新增
  `artifacts.android.bundle`（hash / size / version / runtimeVersion / 签名），设备启动时由原生层
  下载 → sha256 → Hermes 字节码头校验 → ECDSA P-256 验签 → 安装为 pending，JS 根组件挂载后
  `markReady` 转正；连续 3 次启动失败自动回滚到内置包。原生指纹（RN 版本、带原生代码的依赖、
  `android/` 目录）门控：原生变了旧包作废。管理台「配置 → Android 热更新」可一键停发。
  发版顺带产出签名包并校验其与 APK 指纹一致，另可按需构建（`android-ota.yml`）。
- **网页剪藏扩展落地端到端加密（SEC-R05）**：`crypto.js` 是 `shared/src/crypto.ts` 的 WebCrypto
  移植（PBKDF2 / HKDF-SHA256 / AES-GCM-256 与信封，AAD 绑定 `noteId||userId`），主密码与
  masterKey 不落 storage；只走 https（本地回环除外），按需申请服务器 origin 的主机权限；
  Argon2id 与 TOTP 账号显式提示不支持。固定向量 13 条 + 与 `@dustnote/shared` 的随机交叉验证 10 条。
- **四端字体与密度统一（Manrope 随包自托管）**：`shared/src/typography.ts` 成为唯一事实源；
  字体收敛为 system / manrope（霞鹜文楷全端移除），Manrope（SIL OFL 1.1）随包发布；密度三档
  同时改字号、行高与间距。移动端补上字体 / 密度设置项与 `Text` / `TextInput` 包装层，
  小程序每条 rpx 声明接入 `--mn-density`，`ui:check` 新增接线扫描，e2e 用真浏览器量计算样式。
- **管理台版本政策运行期覆盖**：强制升级线 / 最低支持版本 / 推荐版本可在管理台直接改
  （`server_config` > env），保存即生效、不用重启；运维手册补「服务端运维管理台」章节。

### 修复与工程化

- **剪藏扩展清单缺权限声明**：`popup.js` 调用 `chrome.permissions.request`，但清单既没有
  `"permissions"` 也没有 `optional_host_permissions`，解锁会直接失败。已补齐并写明边界。
- **部署引导地址不再写进源码**：小程序源码曾回落一个运营实例域名，自托管构建漏注入
  `DUSTNOTE_DEPLOY_URL` 时会把用户引到别人的服务器；改为空回落，发布工作流显式注入，
  新增 `deploy:check` 守卫。
- **esbuild 包装跨平台修复**：Windows 上 esbuild 临时文件会被实时防护锁定，改为把二进制放系统
  临时目录；POSIX 上按参数数组 `spawn`（原实现拼命令行会 ENOENT），补测试。
- **门禁与版本位点**：CI 接入 `test:extensions` / `deploy:check`；bump 清单收编
  `docker-compose.ghcr.yml` 默认值、1Panel 部署示例与管理台 placeholder；测试夹具改用与仓库
  版本解耦的假版本；重新生成 `THIRD_PARTY_NOTICES.md`。
- **镜像构建：client-core 构建不再编译测试**：剪藏等价性测试 import 了 `extensions/` 下的扩展
  源码，而 Docker 上下文里没有它（`docker:check` 已特意把测试排除在构建依赖之外），2.5.55 首次
  构建镜像因此失败。按 server 的既有约定拆出 `client-core/tsconfig.test.json`：构建配置排除
  `*.test.ts`，`typecheck` 仍覆盖它们。
- **镜像构建：Dockerfile 补 `COPY scripts/esbuild-binary.mjs`**：web 的 build 脚本经它启动
  vite，白名单漏了它同样只在镜像构建阶段 ENOENT。`docker:check` 新增校验「构建脚本调用的
  文件」也被 COPY 覆盖，并带夹具测试。

### 修复

- **视图层硬编码中文清零（R7-1）**：界面文案全部走词典 key，四端（web / desktop /
  mobile / 小程序）视图层再无中文字面量。斜杠命令三端统一为
  `{ id, labelKey, descKey, icon, insert }` + `slashLabel()` / `slashDescription()`，
  表格模板改用 `{{c1..c3}}` 占位；主题名不再出现在代码里（统一
  `t('settings.theme_<id>')`，web `THEMES` 与 mobile 主题表删掉 `name` 字段）；
  「关于」的法律链接、语言选择器的原生语言名、生成的「小程序发布包配置」注释
  一并进词典——最后一项此前在英文界面里也会输出中文，且它是**下载给用户的内容**。
- **新增 UI 文案门禁（R7-2）**：`pnpm ui:text`（`scripts/check-ui-text.mjs`）用
  TypeScript AST 扫描视图层（components / screens / pages / App / main /
  ErrorBoundary）的字符串字面量、模板串文本段与 JSX 文本，注释、模块说明符、
  对象键名、类型位置与 `console.*` 参数都不算文案。豁免只剩一类且逐条写理由：
  小程序 Taro 原生外壳键 `navigationBarTitleText`（页面加载后立即被
  `setNavigationBarTitle(t('app.name'))` 覆盖，静态配置读不到运行期语言）。
  门禁自身带 `scripts/check-ui-text.test.mjs`（进 `pnpm test:monitoring`）。
- **词典解析器被行注释带偏（R7-3）**：`scripts/check-i18n.mjs` 的字符扫描器只剥
  块注释，词典里一行 `//` 说明就会读出一个空 key 并吃到下一个逗号，把后面的真实
  key 全吞掉——表现为「web 词典中英不对称」的假报警（本次实测：仅 zh 多出
  `admin.`、仅 en 多出 `admin.config_title`）。已在「等 key」位置跳过行注释；
  字符串里的 `https://` 由字符串分支单独处理，不受影响。修后 web 759 键对称。
- **托盘提示与更新通知一直显示 key 名（R7-4，死数据占位）**：`web/src/lib/i18n.ts`
  的 `resources[lang]` 里，`tray` 与 `update` 被写在 `translation` **之外**，
  i18next 把它们当成命名空间，于是 `t('tray.pending_sync')` /
  `t('update.available_title')` 永远返回 key 名——桌面托盘 tooltip 与更新通知
  界面上印着 `tray.pending_sync`。已移入 `translation`，并把
  `available_title` / `available_body` 合并进既有的 `update` 命名空间（中英双份）。
- **笔记互换格式标记进 shared（R7-5）**：`> 标签：` 是小程序与安卓互导的格式标记，
  此前两端各写一份正则、且写死中文（英文界面导出的文件里也带中文）。新增
  `shared/src/note-format.ts`：`NOTE_TAG_MARKER` / `buildNoteTagLine()` /
  `splitNoteTagLine()` 单一实现，导出改用语言无关的 `> #tags:`，导入仍兼容
  历史文件的 `> 标签：` 与 `> Tags:`（老备份不会突然读不出标签）。
- **老服务端两步验证文案常量（R7-6）**：`msg.includes('两步验证码')` 散在三处视图
  文件里（小程序两处、安卓一处）。它是**协议兼容常量**而非界面文案，收进
  `shared/src/error-codes.ts` 的 `LEGACY_TOTP_MESSAGE`；展示仍走
  `errors.totp_required`。
- **测试断言改为断言 key（R7-7）**：web 6 个 slice 测试与桌面 `updater.test.ts`
  里 `toThrow('中文')` 的断言，在测试桩 `t` 返回 key 之后全部失效（实测 11 条
  红灯）。按仓库既有约定（桩只保证 key）改为断言 key，与
  `mobile/src/lib/templates.test.ts` 同一口径。
- **桌面崩溃兜底与更新错误文案（R7-8）**：`desktop/src/main.tsx` 的 Sentry
  fallback 改吃 web 的 i18n 实例（与 store / App 同一份，不二次 init）；
  `desktop/src/lib/updater.ts` 的 5 条中文错误信息改走新 `updater.*` 词典键。
- **小程序生产部署不再需要改源码（R6-1）**：`miniprogram/src/lib/deployment.ts` 的
  `DEPLOY_DEFAULT_SERVER_URL` 写死 `https://napi.iniess.cn`，自托管发布只能改源码；
  而「部署管理 → 小程序指引」让人去改 `src/state/auth.ts` 的 `API_BASE`——该常量已随
  模式选择页下线，照着改根本不生效（`git grep API_BASE` 全仓为零）。改为构建期注入：
  `miniprogram/config/index.ts` 新增 `env.DUSTNOTE_DEPLOY_URL`（Taro 经 DefinePlugin
  替换成 `process.env.DUSTNOTE_DEPLOY_URL`），构建命令
  `DUSTNOTE_DEPLOY_URL=https://your-server.example.com pnpm build:miniprogram`；
  未注入时回落官方地址，官方包行为不变。实测：设变量构建后产物含该地址，不设则仍含
  `napi.iniess.cn`。「免配置包」生成器与小程序指引同步改为输出构建命令，文案不再提
  「修改源码」。
- **桌面端 Tauri 桥接死代码（R6-2）**：`desktop/src/lib/tauri.ts` 的 `getApiBase` /
  `getPlatformHeaders` / `createApiClient` / `getDeviceId` / `invokeWithTimeout`
  在桌面端复用 `@dustnote/web` 组件层之后已无生产调用点，只剩测试引用（全仓 grep
  仅测试文件命中）。连同 `tauri.test.ts` 一并删除，`isTauri` 统一到
  `lib/platform.ts`（原本两份同款实现，注释里写的「避免引入 ApiClient 依赖」理由
  已随清理消失），4 个使用点改 import。桌面测试 29 → 21。
- **服务端调度与保留策略改为可配（R6-3）**：自动备份间隔（24h）、回收站 / 失效分享 /
  审计日志保留期（30 / 30 / 180 天）、定期清理间隔（1h）、诊断上报保留（30 天 /
  最多 2000 行）此前都是源码常量，生产调参必须改代码。现全部走
  `BACKUP_INTERVAL_HOURS` / `TRASH_RETENTION_DAYS` / `SHARE_RETENTION_DAYS` /
  `AUDIT_RETENTION_DAYS` / `CLEANUP_INTERVAL_MINUTES` /
  `DIAGNOSTICS_RETENTION_DAYS` / `DIAGNOSTICS_MAX_ROWS`，默认值即原硬编码值
  （行为不变）。新增 `getPositiveInt` 读法：非法值启动即报错，不静默回落——
  回落会让 `setInterval(NaN)` 退化成 0 间隔（备份风暴）。`.env.example` 与
  `DEPLOY.md` 已登记，`env:check` 的读法识别同步扩展并补测试。
- **移动端路由名强转（R5-1）**：`SettingsScreen` 4 处与 `StandaloneUnlockScreen`
  1 处的 `navigation.navigate('X' as never)` 全是多余强转 —— `RootStackParamList`
  本就声明了这些路由名。删掉后写错路由名会立刻被 tsc 拦住（实测：删后
  `pnpm --filter @dustnote/mobile typecheck` 通过）。
- **小程序 Taro 方法强转（R5-2）**：`Taro.showModal as unknown as`（3 处）与
  `UpdateManager as unknown as { checkUpdate }`（1 处）散落在设置页 / 编辑页 /
  首页。新增 `miniprogram/src/lib/taro-extras.ts`，把这类「基础库已提供、Taro
  类型未跟上」的方法收敛成一份声明（`showEditableModal` /
  `checkMiniProgramUpdate`），强转只剩这一处；同时删掉临时的
  `show-editable-modal.ts`。
- **回收站清空返回值强转（R5-3）**：小程序回收站页把
  `await getRepo().emptyTrash()` 强转成 `{ deleted, failed } | undefined` ——
  `DataRepository.emptyTrash` 的返回类型本身就含该形状，强转只是掩盖真实类型。
- **备份脚本 getDb 强转（R5-4）**：`server/src/scripts/backup.ts` 把 `getDb()`
  强转成 `InstanceType<typeof Database>` 才能调 `.backup()`；`getDb()` 的返回
  类型（`db.ts` 的 `DatabaseType`）与 `.backup()` 所需同源。强转与随之无用的
  `better-sqlite3` 默认 import 一并删除。
- **请求头类型强转（R5-5）**：`shared/src/api.ts` 两处
  `headers as unknown as HeadersInit` 是 `FetchFn` 入参类型宽于 `HeadersInit`
  造成的双重逃逸，实际字段完全兼容，直接透传。
- **小程序 crypto polyfill 的 any（R5-6）**：`getWx(): any` 与
  `onSuccess(res: any)` 改成显式类型 `WxLike` / `WxRandomOptions` /
  `WxRandomResult` / `WxCryptoManager`；`fallback` 由函数声明改为 `const` 箭头
  —— 函数声明的提升会让 tsc 丢掉 `if (!wx)` 的 narrowing，后续仍报
  possibly undefined。
- **小程序系统主题强转（R5-7）**：`Taro.getAppBaseInfo as unknown as ...` 与
  `info as { theme?: string }` 都是伪缺失 —— Taro 类型里本就声明了
  `getAppBaseInfo()` 的 `theme` 字段与 `getSystemInfoSync()` 的 `theme`，直接
  调用即可。
- **移动端设备信息强转（R5-8）**：`Platform as unknown as { constants?: {...} }`
  改为 `unknown` + 逐字段运行时校验（`typeof === 'string' | 'number'`）。顺带
  堵住一个真实风险：非字符串字段会被原样拼进上报 payload 的 `deviceModel`。
- **移动端 api 单例强转（R5-9）**：`(api as unknown as { request }).request =
requestImpl` 改为 `api.request = requestImpl` —— `api` 的类型本就含 `request`
  字段，强转只是绕开赋值检查。
- **window 桥契约收编（R5-10）**：桌面端注入 `window` 的 5 个 `__dustnote*` 字段
  与 `__DUSTNOTE_AUTOSTART__` / `__DUSTNOTE_UPDATER__`，此前在
  `desktop/App.tsx`（9 处）、`autostart.ts`、`updater.ts`、
  `web/SettingsDialog.tsx`（4 处）、`ImportExportDialog.tsx` 各自
  `window as unknown as {...}`。新增 `shared/src/desktop-bridges.ts`
  （`DustnoteWindowBridge` / `getWindowBridge()`）作为唯一契约并从
  `@dustnote/shared` 导出；各使用点删掉本地 interface 与 `AUTOSTART_GLOBAL` /
  `UPDATER_GLOBAL` 常量，`updater.ts` 保留 `export type { UpdateCheckResult }`
  兼容旧引用。
- **openExternalUrl 去重（R5-11）**：`AboutDialog` 与 `ProjectInfoPanel` 各存一份
  逐字符相同的 `openExternalUrl`（含 `window as unknown as` 读桥），抽成
  `web/src/lib/open-url.ts` 并改用 `getWindowBridge()`。
- **主题引擎双重断言（R5-12）**：`shared/src/theme-engine.ts` 的
  `nums as unknown as Rgb`（`number[]` → 三元组，单重断言即可）与
  `surfaces as unknown as Rgb`（此时 `surfaces` 已收窄到含 `Rgb` 的联合，单重
  断言即可）改为单重 `as Rgb`；`(surfaces as unknown[])[0] as unknown` 直接改
  `surfaces[0]`（联合索引本就合法）。
- **诊断路由 length 断言（R5-13）**：`server/src/routes/diagnostics.ts` 的
  `(rows as unknown[]).length` 中 `rows` 来自 better-sqlite3 的 `.all()`，类型
  已是数组，断言属冗余，直接 `rows.length`。
- **诊断面板死数据行（R4-1）**：`DiagnosticsPanel` 常显「上次自动备份: 从未」
  ——`auto-backup.ts` 的明文备份写入方在早期审计中已删除，
  `dustnote:last-auto-backup` 从此无人写入，`getLastBackupTime()` 恒为 null。
  移除该死行、死函数、2 条死测试与 2 个死 i18n key
  （`settings.auto_backup_last` / `auto_backup_never`）；仍在被
  `cleanupCache` 使用的 `clearAutoBackups` 保留。
- **小程序锁定倒计时定时器每秒装卸（R4-2）**：`standalone-unlock` 的
  `useEffect` 依赖里含 `now`，而 interval 回调又 `setNow`——每 tick 都清理
  并重建一次 `setInterval`。改为只依赖 `lockout`（与 web / 安卓同口径），
  锁定判定用 `Date.now()` 取当下值。
- **小程序更新笔记的类型强转（R4-3）**：首页 3 处
  `repo.updateNote(..., { ... } as any)` 都是不必要的 `any` 逃逸
  （`UpdateNoteInput` 已声明 `isPinned?` / `isFavorite?`），改为字面量 /
  三元分支，写错字段名现在会被 tsc 拦住。
- **移动端自动更新检查空转（R4-4）**：`mobile/src/App.tsx` 在解锁进主界面
  5s 后触发 `checkUpdateOnce()`，但 `.then` 里只有一个空 `if` 分支（注释声称
  「SettingsScreen 的 onCheckUpdate 会处理提示」，实际那条联动从未存在），
  结果被直接丢弃——每次启动都白跑一趟网络请求。移除该 effect 与 import。
  注：移动端 force-update 目前仅在设置页手动检查时弹提示，与 web / 桌面端的
  遮罩 + 横幅不同，自动强升需另立需求。
- **小程序首页搜索 / 列表每渲染重算（R4-5）**：`searchRank` 是渲染内联
  IIFE、`visibleNotes` 是裸链式调用，每次渲染（含与搜索无关的 notes /
  筛选 / 选择态变化）都全量跑一遍倒排检索 + O(N log N) 排序。改
  `useMemo`，只在查询词 / 明文表 / 视图 / 文件夹 / 标签变化时重算。
- **清理缓存注释与实际不符（R4-6）**：`db.ts` 的 `cleanupCache` 注释称
  「只清离线队列和旧的笔记明文缓存」「诊断日志保留最近 1000 条」「旧自动备份
  保留最近 3 份」——实际清的是离线队列 + 全部诊断日志 + 遗留自动备份 key，
  且根本不碰明文缓存。按实测改正注释。
- **联机备份导入保留原 note id + 重映射 folderId（R3-1）**：`client-core` 的
  `RemoteRepository.importBackup` 此前调 `createNote` 时**不带 `id`**，服务端生成
  新 UUID；而密文 AAD 绑定 `noteId||userId`（`shared` `noteAad`），导入后解密必然
  AES-GCM 认证失败——整库不可读。同时文件夹 id 未重映射，服务端 `ownsFolder`
  校验失败会把 `folderId` 归一为 null，笔记全落「未分类」。现按 `shared/migration.ts`
  的既有正确做法：建文件夹时维护旧→新 id 映射，笔记带原 `id` 并用映射后的
  `folderId`（服务端 `POST /notes` 对同 id 幂等，重试安全）。
- **移动端导入校验备份形状（R3-2）**：mobile / 小程序的导入此前只检查
  `Array.isArray(notes)`，web 明文备份（无 `ciphertext`）会通过校验，接着
  `clearBusinessData()` 清空本地库再写入解不开的笔记——原始数据一并丢失。形状
  判定下沉到 `shared/src/backup-format.ts`（web 既有 `detectBackup` /
  `toRepositoryBackup` 上移，三端共用），非密文契约备份在清库**之前**拒绝并提示；
  顺带移除小程序设置页的 `as never` 生产强转。
- **文档备份口径（R3-3）**：`docs/faq.md`、`docs/user-guide.md`、
  `docs/privacy-policy.md`、`docs/self-hosting.md` 与 `README.md` 此前声称
  「定期导出 ZIP 备份」「备份 ZIP 可在新设备导入」「选择导出密码（与主密码不同）」，
  与产品不符：实际是 JSON 备份（web / 桌面端明文，移动端密文），Markdown / HTML /
  PDF / ZIP 均为只读归档，且无导出密码。已按实测修正，并注明单机备份仅本设备
  可恢复（跨设备走「模式切换」）。
- **Web 缓存增量比较短路（R3-4）**：`web/src/lib/db.ts` 的 `sameJson` 此前对每条
  笔记做 `JSON.stringify` 全量比较，而 store 复用未变 `NoteRow` / `NotePlaintext`
  对象引用——每次保存都要序列化全库（O(N × 单条体积)）。加引用相等短路，只对
  真正变化的条目序列化。
- **KDF 日志守卫一致性（R3-5）**：`shared/src/crypto.ts` noble 回退分支的
  `process.env.NODE_ENV` 检查缺 `typeof process !== 'undefined'`，在没有 `process`
  的环境会 ReferenceError；已与 webcrypto 分支对齐。
- **全量备份可恢复 + 跨端互导（B1）**：web / 桌面端的「全量备份」此前导出的
  `.json` 被导入侧判为不支持格式而跳过——**备份导不回来**（P0-3 声称的
  「可在另一设备完整恢复」实际不成立）。新增备份形状识别模块
  （现 `shared/src/backup-format.ts`，R3-2 起下沉到共享层）统一识别三种备份形状
  （web 明文 / DataRepository 密文契约 / 服务端
  `/export/backup`），导入按形状分流：密文两种走 `repo.importBackup`（与
  安卓 / 小程序同一条路径），web 明文备份按文件夹层级重建（父先建、子引用
  新 id，坏引用放弃剩余而不是死循环）。导出补上 `folderId`，恢复不再把笔记
  全丢进「未分类」。
- **路由 asyncHandler 一致性（S-L1）**：`asyncHandler` 从 `auth.ts` 私有定义
  抽到 `server/src/routes/async-handler.ts`；`shares.ts` 的 async 路由与
  `void handlePublicShareAccess(...)` 公开分享入口此前都没走包装，一旦
  rejection 漏出就是 unhandledRejection。
- **API 清单生成器漏计与重复计（Z7）**：`scripts/gen-api-inventory.mjs` 的
  `parseRoutes` 此前只认单行 `router.METHOD('path'`，Prettier 把长 handler
  折行后一律解析不到——`POST /auth/setup`、`/auth/unlock`、`/auth/recover`、
  `/auth/rewrap` 与唯一的公开端点 `POST /share/public/:token` 长期缺席
  `docs/api.md`（门禁却报「一致」，因为文档本身也漏）。同时 `buildInventory`
  按「挂载次数」重复发射整文件路由，`shares.ts` / `diagnostics.ts` 这类含
  多个 Router 的文件行重复且「所属路由」错标。修复后清单 57→56 条，新增 2 条
  回归测试覆盖折行写法与多 Router 归属。
- **桌面更新下载补超时（P-R1）**：`download_and_run_installer` 用的是
  `reqwest::get`（默认**无超时**），CDN 连接半开会让任务永久挂起、进度条停死
  且无法取消。改为显式 `connect_timeout(30s)` + `read_timeout(120s)`。
- **SyncEngine 鉴权失效不再静默清队列（M1）**：`client-core` 的 `SyncEngine.flush`
  遇 401/403 改为 `authHalt` 停止重放并**保留队列**（与 web `flushQueue` 一致），
  不再把「token 过期」当成普通失败逐条丢弃；其他 4xx 显式告警后丢弃，未知错误
  走有界重试。`FlushSummary` 新增 `authHalt` 字段。
- **离线队列容量按真实 UTF-8 字节计量（D3/D2/D4）**：`opByteSize` 此前用
  `length` 估算，中文/emoji 严重低估，5 MB 上限形同虚设；改为 UTF-8 字节。
  `enqueue` 的 `persist()` 失败时回滚内存队列，避免「内存有、存储没有」。
  小程序按微信单 key 1 MB 限制设 900 KB 上限，`TaroQueueStorage.save` 失败
  包成 `OfflineQueueStorageError`。
- **队列满错误文案贯通三端（D1）**：`shared` 新增 `errors.queue_full` 与
  `isOfflineQueueFullError`；web / mobile / miniprogram 词典补齐，写路径 catch
  后 `toast`/`Alert` 显示可行动文案（web 侧吞掉重抛以避免 `void` 调用的
  unhandled rejection）。
- **预设模板 seed 对齐（M2/M3/M4）**：服务端 migration id=10 补齐 `tpl-bookmark`
  等 7 行、图标改 lucide 名，与 `shared` 的 `PRESET_TEMPLATES` 逐字段一致
  （新增 `templates-seed-parity.test.ts` 门禁）；`PATCH/POST /templates` 的
  `category` 枚举补 `bookmark`；web `loadAll` / `loadTemplates` 滤掉服务端预设行，
  消除重复磁贴与 React key 冲突。
- **loadAll 分页上限与兜底（D5/D6）**：笔记分页撞到 200 页安全上限时 `console.warn`
  显式告警（此前静默截断）；失败兜底只在模板为空时才重置为预设，避免把已加载的
  自定义模板清空。
- **移动端自定义模板可见（M5）**：安卓端此前只读内置 `PRESET_TEMPLATES`，web/
  小程序创建的自定义模板完全不可见。新增 `mobile/src/lib/templates.ts`
  （联机拉取 `/templates` + 预设合并 + E2EE 解密），列表页 FAB 与编辑页模板
  弹窗都接入，自定义模板可直接应用。
- **引导笔记三端统一（D7）**：种子内容收敛到 `shared/src/default-content.ts`，
  web / mobile / miniprogram 共用一份平台中立文本（去掉 emoji 与平台专属交互词），
  消除「同一产品不同设备第一印象不同」。
- **全量备份导出内存优化（P3）**：`/export/backup` 不再逐条 `JSON.parse` + 中间
  对象数组 + `JSON.stringify(..., null, 2)`，改为原样嵌入 ciphertext 字符串拼接；
  嵌入前校验 ciphertext 是合法 JSON，脏数据跳过而不是让整份备份变成非法 JSON。
- **Web 图片缓存写放大（P1）**：`web/src/lib/db.ts` 从「整库两个 key」改为
  按笔记 key（`dustnote:note:<id>` / `dustnote:plain:<id>`）增量读写，带模块
  快照与一次性旧键迁移，避免每次写都全量重序列化。
- **缓存增量基线跨重启生效（P1 补强）**：`loadCachedNotes` 同时把读回的内容
  登记为增量基线，否则重启后第一次保存仍会全量重写（恰好抵消按条存储的收益），
  且「重启后删除笔记」会残留幽灵 key。
- **模板占位符跨端口径（M3 补强）**：小程序「从模板新建」对自定义模板补上
  `fillTemplatePlaceholders`，与 web / 安卓一致（此前会留下字面量 `{{date}}`）。
- **小程序 WS 断连清理（P2a）**：`stopSyncWs()` 一并清掉 `loadDebounceTimer`，
  避免已停用的防抖回调再触发整库重载。

### 清理

- **WebAuthn 半成品（Z1）**：删除无入口的 `webauthn-client.ts` 及其测试、
  `@simplewebauthn/browser` 依赖；新增 migration 22 删除从未写入的
  `webauthn_devices` 表。
- **死代码导出（Z2）**：移除 `optimizeNoteImages` / `deleteImage` /
  `countBase64Images` 及其测试（保留 `storeImage` / `getImage` /
  `restoreNoteImages` / `replaceMissingImageRefs`）。
- **i18n 死键（Z3）**：移除三端共 83 个未引用 key（web 31 / mobile 36 /
  miniprogram 16），保留动态取词的 `settings.theme_*`；`pnpm i18n:check` 全绿。
- **注释与文档漂移（Z4/Z5/M6）**：小程序设置页头注释改为已实现功能；迁移
  id 16 跳号加说明；`docs/client-core-migration.md` 不再声称 web 已迁移
  SyncEngine（web 仅复用 OfflineQueue，重放仍在 `flushQueue`）；
  `client-core/README.md` 修正 sync-engine 的职责描述。

## [2.5.54] - 2026-10-20

### 变更

- **离线队列容量上限（P0-5）**：`client-core` 的 `OfflineQueue.enqueue` 新增
  条数上限（500 条）与字节上限（5 MB）双闸——长期断网 + 持续编辑会无界入队，
  最终撑爆 IndexedDB 配额后 `save()` 抛 `QuotaExceededError` 且不可逆。
  超限抛 `OfflineQueueFullError`，调用方 catch 后提示「本地待同步队列已满」。
  新增 `client-core/src/offline-queue.test.ts`（入队 / 超限 / 冲突路径）。
- **测试基建全面下沉**：web 新增 `src/test/polyfills.ts`（fake-indexeddb +
  Web Crypto + Worker 兜底，slice 写路径测试不再崩 jsdom），server / web 测试
  目录补 `tsconfig.test.json`，`pnpm typecheck` 显式覆盖测试代码。
  单测文件从 ~30 扩到 150+（server 497 / web 950 全绿），新增 fake-indexeddb
  devDep、`fake-indexeddb` 与 `rollup` override 入根 lockfile。
- **E2E Node 兼容探针**：`scripts/node-compat.mjs`（.sh 包装）自检当前 node
  能否同时加载 rollup（Node 24 NAPI 崩溃）与 better-sqlite3（ABI 不匹配
  `ERR_DLOPEN_FAILED`），不能则回退可用的 Node 22；`e2e/node-resolver.ts` 让
  Playwright webServer 用解析出的 node bin 直起 tsx / vite（替换 `pnpm
exec`，跨平台路径正确），新增 `e2e/notelist.spec.ts`（列表 / 搜索 / 批量删除）。
- **CI 门禁补 2 条**：verify 共 19 条但 CI lint 只映射 17 条——补
  `errtext:check`（文案库漂移）与 `build:site`（官网构建烟雾，断言
  `site/dist/index.html`）。
- **Docker digest pin 双轨**：`pin-base-image-digests.mjs` 新增 Registry HTTP
  API 解析路径（无 docker 的 CI / 国内镜像源可跑，`DUSTNOTE_DOCKER_*` 三个
  环境变量覆盖端点）；新增 `check-docker-pins.mjs` 门禁（不依赖 docker 的
  pin 形式校验）并挂进 `pnpm verify` 与 CI lint job。本次经 daocloud 镜像
  实际把 `Dockerfile` / `server/Dockerfile` / `docker-compose.yml` 的浮动
  tag 钉到 digest（node:22-alpine / caddy:2-alpine，历史提交里这两处一直是
  浮动 tag，门禁落地后首次真正 pin）。
- **发版流水线编排**：新增 `scripts/test-orchestrate.mjs`（文档 → 静态门禁 →
  单测 → 覆盖率门禁 → E2E → 生产冒烟，`--skip/--only/--json`），配
  `coverage-gate.mjs`（工业级 90/90/75/80 目标）/ `prod-smoke-test.mjs`
  （生产模式 server 起健康检查 + 端点 + 安全头）/ `check-docs-full.mjs`
  （文档齐全性 + 版本一致性 + 链接有效性）。
- **文档**：新增 `docs/key-management-runbook.md`（JWT / argon2 pepper /
  DB 字段加密 KEK / GCP 备份账号的保管、轮换、失窃应急）并入 docs 索引；
  `operations-runbook` 补异地备份（GCS）+ 恢复演练台账 + 监控栈章节；
  `DEPLOY.md` 补库增长与 VACUUM 说明（LIFE-022）；`security-model` 修订
  记录指向两份 runbook；安装指南改 `<版本>` 占位符 + 记录 `-Cn` 的
  deploy.ps1/deploy.sh 行为差异；`deployment-guide` 文档对齐 v2.5.53
  形态（一体化 compose 内置 healthcheck）。

### 修复

- **预设模板误判 404**：`PATCH/DELETE /templates/:id` 原先只匹配
  `user_id = ?`，预设模板（`user_id IS NULL`）永远 404——条件改为
  `user_id = ? OR is_preset = 1`。
- **未初始化库时 auth 端点 5xx**：`loadUser` 遇 `no such table`（备份还原
  中途 / 库被替换）优雅返回 undefined → 404 not_initialized，不再抛
  `SqliteError` 500。
- **deploy.ps1 兜底版本陈旧**：包内无 `package.json` 时静默落到 2.5.34，
  兜底值与注释同步刷新。
- **测试 flake 根治（全量并行跑顶穿 5s testTimeout）**：大量用例走
  `await import(...)` 动态加载（server 的 loadModule 模式、web 的
  vi.resetModules + 重导入），全量并行跑时首次 import 的 transform 成本
  在本机实测可达 200s+，间歇性顶穿 vitest 默认 5s（2026-10-20 发版前
  实测：server `update-manifest` 4/16 用例、`notes` 1 条，web
  `use-update-check` 1 条；单文件跑均 <5s 通过）——`server/` 与 `web/`
  的 `vitest.config.ts` 全局 `testTimeout: 30_000` 兜底，不逐测试改写。
- **`check-env-vars.mjs` 假阳性**：测试夹具里的 env 名（如
  `KEY_ALREADY`）被报成「代码读了但清单没登记」——collect 阶段豁免
  `.test.*` 文件。

## [2.5.53] - 2026-10-11

### 变更

- **S-M1：auth 限流按「IP × 路由」分桶**（2026-10-07 审计挂账，部署后建议观察一个窗口）。
  此前 unlock/recover/recovery-params/setup/refresh/rewrap 六端点共用每 IP 20 次/15min
  单桶：共享 NAT 的家庭网络里一人正常解锁会挤占他人预算，refresh 这类 15 分钟一次的
  例行续签还会自己撞死自己（refresh 失败 = 被迫重输主密码）。现拆两桶：防爆破严桶
  （unlock/recover/recovery-params/setup，20/15min，账号级 lockout 6 次锁 15 分钟不变）
  - 例行宽桶（refresh/rewrap，60/15min）。新增 2 条限流分桶回归测试。
- **server 覆盖率阈值上提**：S-M1 批次后实测 lines/stmts 39.51% / funcs 65.11% /
  branches 72.55%，阈值从 34/55/70 提到 36/60/68（按实测留 ~4% 余量防抖动）。
- **工程文档补缺**：新增 `docs/update-signing-runbook.md`（minisign 验签 +
  Windows/macOS 代码签名的完整实施手册，R1 遗留的可落地部分）与
  `docs/handover.md`（维护者交接手册：发版全流程、资产清单、backup maintainer
  移交清单——回应 roadmap §8「能独立发版人数 = 1」）。
- 复检审计报告归档：`docs/audit-report-2026-10-10.md`（10-07 修复项全部在位，
  基线全绿；W-L1~8 核实已于 10-08 commit 93bdc0c 修复）。
- `bump-version.mjs`：RESIDUAL_ALLOW 按惯例补两条（审计报告的基线叙事、
  app.test 的版本夹具），v2.5.53 bump 实战抓出。

## [2.5.52] - 2026-10-07

### 变更

- **Web 解锁屏品牌位改用 logo**。上一批还原的 🔓 实为误读——用户要的是品牌 logo。
  改为 `<Logo>`（`logo.png`，加载失败自动回退图标）；emoji 门禁对解锁屏的豁免随之撤除。

### 修复

- **Web 宽屏内容区左右空白过大＝没做显示器适配**。默认分屏态按视口铺到 88%
  （tokens.css 里它的 max-width 是写死的 `calc(92ch)`、不吃 `--mn-measure`，必须直接
  覆写百分比）；单栏编辑/预览态温和抬高 `--mn-measure`（每断点约 +16ch，到可读上限
  即止，不牺牲行长可读性）。实测 900/1280/1440/1920/2560 断点：分屏填充率稳定 85–88%。
- **Web 设置弹窗宽度不随屏幕变化**。此前恒为 `max-w-md`（约 512–672px），在 1920 屏上
  仍是小盒。加 `md/lg/xl/2xl` 响应式 max-w 阶梯，超宽屏达 768px。

## [2.5.51] - 2026-10-07

### 变更

- **Web：侧栏文件夹展开即见笔记**。两栏改造把笔记只留在右侧列表、树里只剩子文件夹，
  用户要求恢复旧版「展开文件夹即见笔记」的动线：顶层与二级文件夹展开后平铺其直接
  笔记（按更新时间倒序），点击即在舞台打开该笔记；空标题回落「(无标题)」，解密未
  完成显示省略号，当前打开的笔记在树内高亮。

## [2.5.50] - 2026-10-07

### 修复

- **小程序：返回/后台 load 把列表拽回顶、刷新圈卡死**（同版本覆盖上传期间的用户实录）。
  weapp 的 `refresherTriggered=true` 会强制撑开下拉刷新头并把 scroll-view 拽回顶部，
  folders / trash / share-mgr 三页仍把它绑在共享 `loading` 上——`useDidShow`（每次
  返回进页）与 `dustnote:data-changed`（编辑保存广播/离线重放/WS）触发的后台 load
  一翻就发作。首页在 2.5.49 已修，本批移植到三页：`refreshing` 只由用户下拉翻转；
  `load` 加**尾随补跑锁**（并发记一笔、跑完补跑，操作后的 `await load()` 不被并发
  窗口吞掉）。首页同步把跳过式锁升级为尾随补跑。

- **小程序：搜索框过小、输入文字不随高度居中**。`.search-input` 是全仓库唯一没按
  「固定高度+同值行高」惯例写的输入框；改为 76rpx 并对齐安卓端搜索框尺寸（26→28rpx）。

- **小程序：搜索清除按钮点击无反应**。× 绝对定位叠在原生 Input 右端上方，输入聚焦态
  原生层吃掉重叠区域点击。改为胶囊外壳 + flex 兄弟节点（永不重叠），清除时递增 key
  重挂载 Input（聚焦态受控置空回显不可靠）。

- **Web：点击侧栏文件夹后舞台仍停留在上一条笔记的详情**。`selectFolder` 不清
  `selectedNoteId`，而 stage 状态机优先详情——文件夹的列表永远出不来（本地浏览器
  实测复现）。切作用域即导航，与 `setViewMode` 同口径关详情。

- **Web：解锁屏品牌位还原**。头部 🔓 在图标批次被换成 lucide 图形，按用户要求还原
  原版（两处解锁屏一致）；emoji 门禁对这两个文件开文件级豁免并写明理由。

### 说明

- 用户实录的「返回按钮失灵/内容区留白过大/分享列表加载失败/图标色块」四项在 2.5.49
  已修（返回键 Bug#3、纸张留白收紧、分享 isTauri 守卫、插画 rect 描边），若仍复现
  请硬刷新（Ctrl+F5）或重开标签页——长开旧标签会继续跑升级前的旧 bundle。

## [2.5.49] - 2026-10-06

### 修复

- **小程序自 2.5.47 起无法通过微信上传编译**（2.5.48 首次实际上传时发现）：
  降低动效档（`.motion-flat`）用了通配选择器 `*`，微信服务端的 WXSS 编译直接报
  `app.wxss(1:105650): unexpected token '*'` 拒收整包。本地 Taro 构建、CI、开发者工具预览
  都不报——上传编译只在微信服务端做，属于"只有真上传才现形"的缺陷。
  修复：动效时长已全部收敛在 `--duration-*` 令牌，平面档改为把三档令牌清零（等价于
  全树动效归零）；9 处硬编码时长并入令牌（`0.12s`→fast 为精确相等，`0.2s`→med、
  `0.3s`→slow 各差 20/60ms）；转圈与极光漂移两个无限动画补显式 `animation: none`。
  新增 `miniprogram/src/wxss-compat.test.ts`：判定器对四种事故形态判红、对注释星号与
  `calc()` 乘法不误伤，并扫描全部 scss 源文件（46 例全绿含新 3 例）。

#### Web

- **左侧栏点文件夹的展开箭头之后没内容**：`Sidebar.tsx` 的 chevron 只 `toggleExpand` 不调
  `selectFolder`；"展开块"按两栏改造的设计意图（L315 注释「树只放导航、笔记列表在舞台」）
  本就不渲染笔记叶子——对"有笔记、无子文件夹"的文件夹，点箭头 → 舞台纹丝不动，看起来
  "展开是空的"。L508-515（一级）与 L609-616（二级）：chevron 与名称按钮同口径，两个动作一起做。
- **顶栏左上角"返回全部笔记"点了没反应（Esc 有效）**：`StageHead` 只在 detail 态渲染
  （`web/src/lib/stage.ts` 里 `selectedNoteId` 非空即 detail），旧 `back()` 的 `else` 支只
  `selectFolder(null)` 不碰 `selectedNoteId`，`resolveStage` 仍返回 detail——视觉"点了没反应"。
  Esc 走 `nextOnEscape → 'close-detail' → selectNote(null)`；把 back 也对齐成 `selectNote(null)`，
  顺手删掉不再引用的 `selectFolder/setSelectedTag` selector（防 unused-var 挂 CI）。
- **联机模式"分享列表：地址加载失败"、页面空白**：`SharesManager.tsx` 里 `!serverUrl` 无条件
  早退本是 Tauri 桌面专属防御（webview origin 是 `tauri://localhost`，相对 `/api/v1` 会命中
  资源服务器返回 HTML）；web 部署下的联机模式同源就是合法形态，`apiBase()` 已回退 `/api/v1`。
  改成 `!serverUrl && isTauri()`；补一条回归用例锁死这个语义（serverUrl=null + 非 Tauri → 走
  同源 fetch 并渲染列表）。
- **页面图标渲染成"黑灰椭圆色块"**：v2.5.47 三端同源插画落地时留下的一处未收敛——
  `web/src/components/Illustration.tsx` 里 `common.strokeWidth = n.w ?? ILL_STROKE` 对 `p/l/c`
  语义是笔宽，对 `r` 语义却是 rect 的**宽度**（`shared/src/illustrations.ts` 里节点表就是
  如此）；一个 `w:26` 的卡片被 26px 粗的居中外扩描边糊死，`rx` 让它圆润、dash 在超粗描边
  下不可见，就成"椭圆色块"。RN 渲染器（`mobile/src/components/Illustration.tsx` L78-79）
  与样张生成器（`scripts/render-illustrations.mjs`）早就把 rect 钉回 `ILL_STROKE`；给 web 补
  同款。**小程序生成器 `scripts/gen-mp-illustrations.mjs` 有同 bug**（`stroke-width="${w}"`），
  已一并修并重生成 `miniprogram/src/styles/mp-illustrations.scss`——线上 2.5.48 小程序遮罩
  里所有 rect 的描边从 24/26 → 1.5。
- **右侧笔记内容区左右空白过大**：`shared/styles/tokens.css` 的 `--mn-paper-pad: 88px`
  是"正文铺满纸面"时代遗留；改成居中 68ch 纸张后它和 `margin-inline: auto` 的外侧余量
  **双份计费**——1440 屏单侧 ≈ 240px。不动 shared（会牵连桌面观感、桌面用户没提这个），
  只在 `web/src/index.css` 对 `.paper-sheet` 局部覆写为 `clamp(20px, 3vw, 40px)`；
  分屏 44px 与窄屏 20px 的局部覆写继续生效。
- **Web 解锁屏 logo 保持原样**（用户约束、非 bug）：解锁屏图形是 lucide
  `Icon name="unlock"` 瓷片、自 `2e5879d` 起未变；`web/public/logo.png`（尘心笔记.webp）
  完好，两枚解锁屏（`UnlockScreen.tsx` / `StandaloneUnlockScreen.tsx`）本次**一行未改**。

#### 小程序

- **搜索框 / 文件夹栏 / 切换栏随列表一起滚走**：`.page` 只写了 `min-height:100vh`、
  `.flex-1` 没设 `min-height:0`——weapp 里 `scroll-view` 需要**确定高度**才会自己滚；无限高
  flex 父级把长列表撑破视口、页面 body 反成真正滚动区，`.topbar` 的 `position:sticky` 在
  嵌套 View 里不可靠、其它头块根本没设 sticky 就一起滚走。`.page` 补
  `height:100vh; box-sizing:border-box; overflow:hidden`；`.flex-1` 补 `min-height:0`。
  极光层在 `app.tsx` 内联根 View、位于 `.page` 之外，`overflow:hidden` 不影响它。
- **列表下滚之后再上滚加载卡死、回不去顶**：`ScrollView` 的 `refresherTriggered` 绑到了全局
  `loading`——`loading` 会被 `useDidShow`、`dustnote:data-changed`（WS 广播）、收藏 / 置顶 /
  批量的 load 一起翻起来；weapp 里 `refresherTriggered=true` 会强制打开下拉刷新头、一把把
  scroll-view 拽回顶部；用户在列表中部时任何后台 load 都会 snap 视图回顶、spinner 亮着、
  因重入交错留在那儿不动。拆出专用 `refreshing`（只由 `onRefresherRefresh` 触发），
  `load()` 加 `loadInFlightRef` 重入锁防并发把 flag 撕成"一个 finally 关掉、另一个还开着"。
- **按钮图标与文字错位**：`mp-icons.scss` 生成的 `.mp-icon` 是 `display:inline-block;
line-height:0`；`.menu-item / .backlink-item / .view-tab-action` 三个是 `display:block`，
  图标基线退到底边、整条下沉。三处改 `display:flex; align-items:center; gap`；`.mp-icon`
  补 `vertical-align: middle` 兜底（写在 `app.scss` 里，位于 `mp-icons.scss` 之后源序胜出）。
- **每次保存都要下拉列表才生效**：编辑器 `useUnload` 的 `void save()` 与列表页 `useDidShow`
  的 `load()` 在赛跑——PATCH 还没落、列表 `loadAll()` GET 先跑完，看到的是旧 title/content；
  save 本身从不广播，用户只能靠手动下拉才看到自己刚改的。`save()` 三个成功分支（正常 PATCH、
  409 自愈重放、离线入队）各触发一次 `dustnote:data-changed`——列表已监听此事件会自动重刷，
  PATCH 落地时数据就会正确显示。

#### 手机端

- **解锁失败弹"目标不存在或已被删除"**（把路由/服务器配置问题伪装成"资源不存在"）：
  `mobile/src/state/auth.ts` L372 的 `/auth/status` 未包 try，打到 Express 兜底 404
  （`server/src/app.ts` L341 `{error:'not_found'}` 无 message）；RN 的 `fetch` 又**不填
  statusText**（浏览器填），于是 `shared/src/api.ts` L158 `message ?? statusText` 塌成空串，
  中文 UI 分支 `errorReason = raw || translate(bucket)` 落进 `errors.not_found` 桶。三处合修：
  `shared/api.ts` 兜到 `?? errObj.error` 让 raw 至少带错误码；`UnlockScreen.tsx` 特判解锁路径
  的 404 / `*_not_found` 直接归 `errors.server_unreachable`；`auth.ts` 里 `unwrapKey` 失败
  （AEAD 抛英文 `decryption failed`）改写为 `auth.wrong_password`（"主密码错误"），
  与 `unlockStandalone` 分支既有语义对齐。

### 影响面 & 边界

- 手机端 UnlockScreen 的 404 特判**只覆盖解锁动作**；其它页面若真拿到 `user_not_found`
  仍走通用 `errorText`，行为不变。
- Web 分享列表守卫放宽到"仅 Tauri 且无 serverUrl"；Tauri 桌面用户若没配 serverUrl 依旧
  按 `shares.error_no_server` 报错，与原语义一致。
- `--mn-paper-pad` 只在 web 局部覆写；`shared/styles/tokens.css` 里的值未变，桌面端观感
  保持不变。
- `.mp-icon { vertical-align: middle }` 是行内混排场景的兜底；已被 flex 摆正的三处不受影响。
- `web/src/components/Sidebar.tsx` L597-662 的"展开块不渲染笔记叶子"是**设计意图**（树只放
  导航、笔记在舞台），不是漏改——本次不动这块结构，只让 chevron 也执行"选中该文件夹"。

## [2.5.48] - 2026-10-03

### 修复

- **v2.5.47 的服务端包起不来（部署阻断）**：`docker-compose.yml` 里 8080 被声明了两次——
  R1 收口那次（`0b5f547`）加了回环绑定，却没删旧的 `'${PORT:-8080}:8080'`。两条绑定互斥，
  容器 `up -d` 必定 `failed to bind host port 127.0.0.1:8080/tcp: address already in use`。
  CI 全绿也拦不住：没有任何一道检查渲染过 ports，这类缺陷只在**真部署**时现形，
  而那一刻 `upgrade.sh` 已经 down 掉旧容器。线上实测中断 **约 2.5 分钟**
  （21:12:22 失败 → 21:14:45 恢复），期间服务不可用。本版删掉多余绑定，并补上"以后不会再发生"
  的证据：`scripts/check-compose-ports.mjs`（挂进 `pnpm docker:check` 第二段），
  纯函数判定 + 7 条单测；对"不可静态判定"的端口声明显式计数，避免把"没查"读成"没事"。
- **发版脚本改写状态页的探针生成区（页面"假绿"）**：`bump-version.mjs` 为 `docs/status.md`
  写了"只改渠道表"的专用正则，但该文件同时还在 `VERSION_FILES` 全局替换清单里——
  全局替换先跑，专用正则空转。v2.5.47 发版提交实测把生成区改成
  「最近拨测：2026-10-03 03:20 UTC · 期望版本 v2.5.47 / 线上 **v2.5.47**（探针判定）」，
  而彼时线上跑的是 2.5.46——发版动作替探测说了话，4 小时后被真拨测判红并开单。
  修复：生成区逐字节保留 + 写盘前断言 + 残留自检按生成区之外判定（`scripts/status-page.mjs`，
  6 条单测 + 变异验证）；`docs/status.md` 若混回全局清单，脚本直接 `exit 1`。
  顺带两处：渠道表归一的判据放宽为容忍任意空白——prettier 对齐会给短版本号补空格
  （`| Web / PWA | 2.0.0  |`），原先只认单个空格的写法会**静默漏掉**这种行；
  测试夹具改用与仓库解耦的假版本（2.0.0 / 7.7.7），不再每次发版都逼着人改测试。

### 新增

- **`deploy/upgrade.sh` 失败自动回滚**：`up -d` 或健康验证失败时把旧栈原地拉回
  （迁移是 cp 不是 mv，旧目录与旧卷全程保留），不再只打印一行回滚指引——
  那一刻服务正在中断中，指引没有读者。边界写进脚本头：回滚会把旧包的端口绑定一并带回来
  （旧包可能弱于新版，如 0.0.0.0 暴露），日志里有提示；失败路径保险，未在产线实跑
  （不为此故意制造一次失败升级）。
- **门禁 `pnpm docker:check` 扩为两段**：Dockerfile `COPY` 白名单 + compose 端口冲突。

### 测试

- 运维脚本测试 +13（`compose-ports.test.mjs` 7 条、`status-page.test.mjs` 6 条），
  `pnpm test:monitoring` 合计 **110 例**。
- 变异验证两次：把 compose 端口判定改成"不比较宿主 IP"→ 红；把生成区处理还原成
  "整文件替换"→ 红（毒丸行：生成区里一条"整格版本号"的表格行）；均还原即绿。
- 本轮 2.5.47 → 2.5.48 的真实 bump 就是生成区保护的第一次实跑：diff 里 `docs/status.md`
  只有渠道表 5 行变化，生成区原样。

## [2.5.47] - 2026-10-03

### 修复

- **应用内导航丢未保存内容**（数据丢失级）：打字后 800ms 自动保存防抖窗口内切换视图
  （概览 / 全部笔记 / 收藏 / 文件夹），草稿被 `clearTimeout` 掉且无人补存——实测只 POST
  了空笔记、之后没有任何 PATCH，内容永久丢失。`beforeunload` 只管关页面，管不了应用内导航。
  现在卸载时若有脏草稿会补存（回收站只读除外）。
- **开发与 e2e 环境实时同步链路不通**：`web/vite.config.ts` 的 `/api` 代理没开 `ws: true`，
  而 vite 默认不代理 WebSocket 升级。生产由 nginx 带 Upgrade 头转发所以线上正常，
  但开发里「1 秒同步」这条链路根本连不上，客户端只会静默退避重连。
- **状态页不再停在旧数据**：`Status Probe` 作业现在带 `--update` 跑，并新增 `publish` job
  把生成区提交回 `main`（提交带 `[skip ci]`）。此前页面自称「下一次拨测会覆盖」，
  实际 09-27 → 10-01 停着 4 天前的数据、期间 10 多次拨测一次没落笔。
  `publish` 失败会单独开「状态页发布失败」的 issue，与「线上挂了」分开。
  合并后真跑又暴露一处：`download-artifact` 的 `path` 写成 `.`，而单文件产物会被拍平，
  文件落到 `./status.md` 而非 `./docs/status.md`——作业全绿而 `git diff` 为空，
  「无变化不提交」把路径错误读成了正常情形。已改为 `docs`，并加一条自检：提交前断言
  生成区时间戳距本次运行不超过 1 小时。**流水线绿不等于事情做成了。**

### 新增测试

- `e2e/realtime-sync.spec.ts`：两端实时同步（A 写 → B 不刷新、不切视图就能看到，并验反向）
  - 上述数据丢失的回归用例。本机实测端到端 0.9–2.0s（含 1.5s 保存防抖 + 0.3s 广播防抖）。
- `e2e/image-triage.spec.ts`：图片止血的集成面证据（联机插入提示、引用还原成带 MIME 的
  data URL、无本体时渲染占位图）——此前只有纯函数单测覆盖不到 IndexedDB 那一段。
- 拨测测试 13 → 15 条：生成区标记丢失必须 exit 1（旧实现会静默不命中却报成功）。
- e2e 汇总：8 passed → **10 passed**。

### 新增：项目官网

- `site/` 工作区包（Vite + Tailwind + 原生 TS）发布到 GitHub Pages：
  <https://hermitweb.github.io/dustnote/>。复用产品的设计令牌与 mist-blue 主题种子，
  正文为全静态 HTML（不开 JavaScript 也能读全），零第三方请求。
- 官网内容由测试钉住：版本、平台表、安全结论、工程承诺、文档卡片可达性、
  锚点落点、配色与产品同源、品牌中文名与 i18n 一致、HTML 标签配对。
  官网写歪比没有官网更糟——所以它每条声明都得可证。

### 新增：文档与门禁

- `docs/README.md` 成为全部 markdown 的唯一索引；新增 `docs/architecture.md` 与 `docs/adr/`（5 篇决策记录）；
  `docs/api.md` 改为从路由代码生成（57 条路由 / 13 条公开），不再手抄。
- 四条新门禁：`docs:check`（死链/锚点/孤儿文档）、`api:check`（端点清单漂移）、`action:pins`（钉版可解析性）、
  `workflows:check`（workflow 结构合法性：缺 `runs-on` 会让整份文件被 GitHub 拒绝加载）。
- `pnpm verify` 补齐 CI 里跑着、本地却漏掉的三条（`i18n:check`、`sw:check`、`readme:check`），
  现在 17 条命令串成一条：本地能跑完的才算规矩。
- 测试：单测 607 例（八包）、运维脚本测试 61 例。

### 新增：环境变量清单门禁与目录级文档

- `pnpm env:check`（第 18 条门禁）：代码/compose 读了但清单没登记的变量、
  清单登记了但没人读的变量，双向都算不一致；主栈与监控栈分面各查各的清单。
- 补 `.env.example` 缺的 9 项并写明默认值与不设的后果：`DB_PATH`、`BACKUP_DIR`、
  `BACKUP_RETENTION`、`DOWNLOADS_DIR`、`FIELD_ENCRYPTION_KEY`、`COOKIE_SECURE`、
  `SENTRY_DSN`、`APK_MIRROR`、`NPM_REGISTRY`。
- 补齐 8 个目录级 README（shared / server / web / client-core / site / scripts / e2e /
  extensions），并在 `docs/README.md` 增加「想知道某个目录的事看哪儿」对照表。
- 拨测明文收口项改为按端口逐个探测（只验 80 会得到假绿：8080 绕过前置代理）。
  测试：单测 607 例（八包）、运维脚本测试 68 例。

### 修复（界面）

- **主按钮文字对比度不达标**（2.5.46 起存在）：引擎给 `accent-strong` 定的契约是
  「容得下白字」，但组件写成了 `bg-accent-strong` + `text-accent-on`——`on-accent` 是对
  `accent` 算的另一档前景。7 主题 × 2 模式实测 **1.43 ~ 3.85:1**，深色档基本看不见。
  补上缺的那一档令牌 `on-accent-strong`（`text-accent-strong-on`），全仓 38 处
  `text-white` 一并换掉归零；审计从"容得下白字"升级为"容得下它自己声明的前景"。
- **暗色高亮从未生效**：`index.css` 的 `.dark mark` 是死选择器（Tailwind 配的是
  `darkMode:'class'`，而主题引擎只写 `html[data-mode]`，全站没有任何一处加过 `.dark`）。
  改为 `html[data-mode='dark'] mark`。
- **小程序深色档两处文字压不住底色**：`.folder-chip-active` 白字压浅蓝 `--primary`
  实测 **1.67:1**、`.device-item-kick` 白字压浅红 `--danger` **1.31:1**。分别改吃
  `--primary-on` 与 `--danger-solid` + `--on-danger-solid`。
- **小程序冲突弹窗的主按钮是薄荷绿**（`#3aa675`，品牌改蓝之前的遗留色），且自带一套
  9 色平行调色板、与主题引擎无关。全部改为从种子派生。
- **页面底色被手抄成三个互不相同的值**（`#EAEFF8` / `#eaeff8` / `#FAFCF9`，而令牌
  `--bg` 其实是 `#e4ebf8`；深色同理 `#0a1128` vs `#091128`）。新增
  `miniprogram/src/lib/theme-chrome.ts`，导航栏 / 页面底色 / 极光底色 / 原生确认框
  按钮色统一从同一份种子派生。
- **RN 崩溃屏不走主题引擎**（`#FEF2F2` 底 / `#16A34A` 按钮 / `#FFFFFF` 字），深色档下
  会给出一屏白底。改为读 `useColors()` 并复用统一的状态版面。
- **RN 回收站的分支标记丢失**：`BRANCH_ICON` 把 work / personal 两个分支都写成同一个
  破折号，界面上分不出来。换成真图标。
- **10 个 i18n key 在词典里不存在**（9 个是既有缺陷）：表现是界面上直接印出
  `notes.pick_folder` 这类字符串。`check-i18n` 此前只扫 `web/src`，两端词典只查中英
  对称、从不查用到的 key 是否存在——补上后当场抓到。词典 469/454 → 474/459。

### 新增（界面）

- **状态版面 `StatePlate`**：空 / 加载 / 错误三态此前各自起版，现在钉死同一节奏
  （图版 →12→ 标题 →6→ 提示 →12→ 详情 →12→ 动作），两档只差体量（plate / card）。
  三端各自实现并接入 web 5 处、小程序 7 处、RN 6 处。
- **插画语言**：图标是"图形"而不是"插画"，三态只有版面统一、图版仍是一枚图标。
  现在几何只有一份（`shared/src/illustrations.ts`），三端各自映射（RN 走
  `react-native-svg`，小程序用两层 mask 以保留"唯一那处强调"）。落地 5 张：
  `first-use` / `empty-scope` / `no-results` / `plain` / `error`。
- **三端图标单一事实源**：`shared/src/icons.ts` 83 条名字表，web / RN / 小程序同名同图；
  此前 web 的映射表比共享表少 11 条而无人报错（漏配只会渲染成空白图标）。
- **界面 emoji 166 → 0**：三端界面源码里的 emoji 图标全部换成 `<Icon>`，词典内嵌图标
  改由 `LABEL_ICON`（i18n key → 图标名）提供，棘轮上限钉在 0。
- **顶栏常驻作用域标题**：图标轨档（1024–1279）把侧栏收成 56px 后，"我现在在哪个作用域"
  只能靠哪个图标亮着反推。浮层解决的是"我指着哪个"，答不了这个；56px 里也放不下标签，
  所以常驻标题落在顶栏，顺带修好抽屉态（<1024 侧栏整个收起）。
- **小程序「降低动效」开关**：weapp 不吃 `prefers-reduced-motion`，此前那个设置项
  只存不用（是坏的）。现在落到根类 `motion-flat`。
- **动效时长三端同源**：`shared/src/motion.ts` 唯一事实源，小程序令牌由生成器发出，
  RN 直接 import。此前小程序自有一套 160/240/340ms 且曲线不同。

### 变更（界面）

- **深色档遮罩由 0.55 变暗到 0.62**：四端原本各写各的（web `bg-black/55` ×17、
  小程序 `rgba(0,0,0,.45)` ×3、RN `.4/.5` ×4，共 5 种值）。引擎本来就按明暗算
  `scrim`（浅 `.42` / 深 `.62`）却从没被暴露——值自带 alpha，Tailwind 的
  `rgb(var(--x) / <alpha>)` 接法吃不下。现在收进一个 `.scrim` 工具类，四端同源。
  **深色弹窗的遮罩会比以前更暗一点，这是有意的。**
- **删除 121 处从不生效的 Tailwind `dark:` 变体**：构建产物 CSS 的 `.dark` 规则
  35 → 0，体积 −1 837 B。害处不是体积，是它让人以为暗色档做过适配。
- **RN 23 处压在强调色上的硬写 `white` 改为 `onAccent`**；36 个无引用的 StyleSheet 键删除。

## [2.5.46] - 2026-09-27

### 设计系统落地（UI 阶段 0-2）

- **全新布局（Web）**：216px 导航轨（视图 / 文件夹树 / 标签常驻）+ 舞台三态
  （概览 → 列表 → 详情，`Esc` 逐级回退、`Ctrl+K` 搜索、结果集内 `←/→` 翻篇）；
  未选中笔记时不再是整屏空白，改为**概览首屏**（统计 + 最近编辑 + 快捷入口）
- **主题引擎三端同源**：7 套皮肤改由主题 seed 派生（shared 单一真源），
  默认主色定稿雾霭蓝调；小程序 token 由脚本生成，三端配色结构性一致；
  时间格式统一走 shared（修 iOS/JSC 解析差异的根）
- **图标体系**：界面标签 emoji 全部剥离为真图标，check-i18n 新增
  「词典禁 emoji」硬规则门禁；玻璃材质收敛为三档且设置内可关
- **阅读纸张**：正文 68ch 版式 + 分屏双栏；1280 以下自动收图标轨 / 抽屉导航

### 测试与工程

- **三端测试清零 `echo [skip]`**：miniprogram（42 例）、desktop（Tauri mock
  基建）、mobile 主题测试落地；全仓 479+ 用例、7 包 lint 0 警告
- e2e 新增 **a11y 对比度门禁**与视觉基线 spec；官方端点文档统一为
  `napi.iniess.cn`（HTTPS 真证书）

## [2.5.45] - 2026-09-25

### 新增

- **Web / 桌面端错误自动上报**：与安卓同契约（错误摘要回你自己的服务器，
  脱敏+截断，绝不含笔记内容），错误不再只有插线才能发现；设置页新增
  「错误诊断上报」开关（三端），关闭即清空待发送队列
- **外部拨测告警链路**：服务器侧 Prometheus + Alertmanager + ntfy 推送
  （`deploy/monitoring/`，含宕机/5xx/备份停摆/锁定激增规则与端到端演练
  脚本）；GitHub Actions 每 6 小时从外部网络拨测，失败自动开 issue、
  恢复自动关闭
- **状态页改由拨测驱动**：`docs/status.md` 的绿/红来自真实探测结果
  （`node scripts/status-probe.mjs`），不再由发版动作刷绿

### 修复与合规

- 图片止血：联机插入图片时明确提示「暂不跨设备」；导出（MD/HTML/PDF/JSON）
  与全量备份先还原图片本体；缺图在三端统一显示「未同步」占位而非破图；
  修复非 PNG 图片导出后 MIME 损坏
- 强制升级响应不再指向无服务的占位域名（`DOWNLOAD_PAGE_URL`/WEB_ORIGIN 可配）；
  beta 灰度默认关闭且未配置时一律回退 stable
- 小程序批量操作如实报告失败条数；死状态接线防重入；文档 5 处失效链接、
  GitHub issue 模板假邮箱清零；14 个 lint 警告清零，miniprogram 补 lint 脚本

### 内部

- `scripts/bump-version.mjs` 三次实战迭代（基线行归一、历史叙事白名单、
  数组真值 bug 修复）；CI 触发面补 `fix/**`

## [2.5.44] - 2026-09-25

### 新增（安卓）

- **自动诊断采集**：应用内未捕获错误与关键网络失败现在会脱敏（剥离 URL、
  截断长度、不含笔记内容）后排队回传到你自己的服务器，回前台自动补投——
  排障不再依赖连接数据线抓日志。服务器提供鉴权后的查看/清空端点
  （`GET /api/v1/diagnostics`），上报通道保留 30 天自动修剪

### 内部

- 发版工具链落地：`scripts/bump-version.mjs`（26 文件版本清单程序化 +
  全仓残留自检）与 `deploy/upgrade.sh`（服务器一键升级：label 反查旧目录、
  零停机构建顺序、卷迁移、downloads 三件套同步、健康版本断言）
- 诊断接收端点为匿名可达 + 独立限流（崩溃多发生在登录完成之前）

## [2.5.43] - 2026-09-24

### 修复（全端）

- **服务器不可达时永久卡在鉴权检查**：安卓联机探测失败后界面永久转圈、
  网络恢复不自愈（5s 兜底超时被提前清除）；现显示「无法连接服务器」
  错误页 + 重试按钮，回到前台自动重探。小程序同款问题一并修复
  （不再永显「加载中」，自动退避重试 + 手动重试入口）
- **安卓解锁页/列表反复静默重挂载**：屏幕注册处每次渲染生成新组件，
  导致当前页反复卸载重挂并重放全部网络请求（弱网/同步频繁时肉眼可见
  抖动、耗流）；已提升为稳定组件类型
- **网络错误不再直出英文技术原文**（signal is aborted without reason /
  Failed to fetch 等）：解锁失败、加载失败、解锁提交失败等提示统一改为
  「无法连接到服务器」等语义化文案（安卓/Web/小程序三端，Web 桌面端
  复用 Web 同步生效）
- Web 端 API 请求补充 30 秒超时，断连黑洞不再长时间停在加载页

### 内部

- 服务器探测失败状态位与错误文案分桶进入跨端审计台账（bf1f275/fa0da1a/0421d25）

## [2.5.42] - 2026-09-22

### 修复（安卓）

- **解锁界面渲染崩坏**：液态玻璃卡片使用的原生 BlurView（@react-native-community/blur）
  在安卓各 GPU/ROM 上普遍渲染成黑屏、花屏或直接崩溃——安卓端改为统一走半透明
  主题色降级路径（视觉与玻璃基调一致且稳定），iOS 保留真模糊不受影响
- 同批次小程序修复（暗色列表透白）已随 2.5.41 覆盖上传，不含于本版

## [2.5.41] - 2026-09-21

### 安全

- **Android release 构建禁止静默回退 debug 签名**：gradle 守卫硬失败（本地
  调试可 `-PallowDebugSigningForRelease=true` 豁免）+ release.yml keystore
  缺失即失败；发布门禁 `continue-on-error` 移除，任一平台失败不再发版
- **Web 单机锁定状态改 localStorage**：新开标签页/重启浏览器无法绕过失败锁定
- **冲突不再落盘**：修复安卓端把含解密笔记明文的冲突记录持久化到未加密
  AsyncStorage 的问题，统一为内存态（未裁决冲突重启后丢弃，数据无损）
- **容器内消除 root 进程**：nginx 改非特权端口 8080，supervisord/nginx/node
  均以 `dustnote` 运行；Caddy/compose/文档同步（自定义过 ports 映射的部署需
  把容器侧端口 80→8080）
- Sentry 脱敏补全（exception.value / extra 剥离）+ 隐私政策如实披露；
  /metrics 抓取端点 Bearer 保护；安全联系切换 GitHub Private Vulnerability
  Reporting，全仓假域名邮箱清理

### 修复

- **小程序 H5 无法完成主密码初始化**：H5 端等待微信随机池超时导致「创建
  主密码」永久卡死；现走浏览器原生 crypto
- 安卓端 emptyTrash 未分页（回收站 >500 条静默漏删）、导入备份不吞 409
  且顺序错误、未知版本发 version=0 伪装成版本冲突
- 全部导出的文件为明文（此前文档误称加密 ZIP）：导出 UI 增加明文警告
- 迁移水位（PRAGMA user_version）拒绝降级启动；每日备份后 checkpoint +
  周期 VACUUM 物理回收删除数据

### 变更

- **默认主题改为「雾霭蓝调」**（新账号；老用户已选主题不受影响）
- **UI 回退**：视觉重构（新配色/图标系统/动效）整体撤销，恢复原版界面
- 跨端架构收敛：RemoteRepository、冲突裁决、模式状态机、i18n 运行时下沉
  @dustnote/client-core 单一实现（消除三端漂移）
- 默认主题改动涉及四处默认值（web/desktop/mobile/服务端兜底）
- 隐私政策/条款/cookie 政策口径与实现对齐（明文导出、立即删除、Sentry 披露）

### 工程

- 测试门禁：supertest 集成测试、三包覆盖率阈值、Node 20/22/24 矩阵、
  CodeQL、mode-slice/RemoteRepository/新 store 共 35+ 新测试（全仓 388 例）
- e2e 接入本地验证全绿；check-i18n 扩展 mobile/miniprogram 词典对称性校验
- 基础镜像 digest 固定工具（`pnpm pin-digests`）

## [Unreleased]

### 计划中

- iOS 客户端正式构建（待 macOS 硬件 + Apple 签名）
- CRDT 实时协同编辑
- AI 助手（写作润色、自动标签、问答）
- 知识图谱
- 插件系统

## [2.5.40] - 2026-09-10

### 修复（安卓）

- **解锁页标题跟随语言**：解锁页/单机解锁页大标题与指纹弹窗提示此前在
  中文环境仍显示英文 DustNote——改为「尘渊笔记」（英文环境不变），与
  小程序端 2.5.39 同语义
- **生物识别解锁跳转提速**：指纹/面容通过后不再等待网络刷新 token——
  立即恢复持久化凭据切解锁态，过期由 401 静默刷新自愈；此前弱网/代理
  环境下验证通过后会在解锁页停留数秒
- 解锁页生物识别按钮即时切换「解锁中…」反馈态并防重复点击（联机/
  单机两处统一）

## [2.5.39] - 2026-09-10

> 全端深度审计修复版：严重×1（静默丢数据）、高×8、中×18 及约 20 项低危
> 全部闭环，服务端/web/desktop/client-core/miniprogram/mobile 共 56 文件。

### 修复（数据安全 · 严重/高）

- **离线队列 429 不再丢数据**（三端）：写限流触发时此前被当作"不可恢复
  4xx"永久丢弃——离线攒批重放超过 60 条/分钟即静默丢失后续笔记。现归入
  可重试（指数退避），服务端写限流同步放宽到 300/分钟
- **服务端导出端点坏死**（H1）：/account/export 引用了 notes 表不存在的
  created_at/updated_at 列，100% 返回 500；已修复并新增"真实迁移产物建库"
  的 schema 漂移回归测试
- **失效分享清理从未生效**（H2）：NOT NULL 约束使密文清除 UPDATE 必然失败，
  且"当日无可清理笔记时提前返回"使清理任务静默跳过——双重根因修复，
  改为失效超 30 天整行删除（服务端最小化留存承诺兑现）
- **大库笔记消失**（H3，三端）：GET /notes 单页上限 500 且无续传，笔记
  超过 500 条后最旧的从 UI 消失——服务端新增游标分页（hasMore/nextCursor），
  web/安卓/小程序 loadAll 全部循环拉取至尾页
- **笔记创建幂等**（H4）：弱网重放同 id 二次提交不再 500×8 次后被队列丢弃，
  服务端 ON CONFLICT 收敛返回现状
- **幽灵笔记根治**（H7）：命令面板/快捷键/快速记事/模板创建在未选文件夹时
  本地与服务端归属分叉；移动弹窗移除「未分类(null)」陷阱选项
- **批量模式全选误伤**（H6）：「全部」视图树形模式下全选曾可盲选全库批量
  删除——现限定当前文件夹范围
- **文件夹删除级联闭环**（H8）：删除前确认弹窗（含波及笔记数）、本地一次性
  级联清理后代文件夹、单机库同步级联；侧栏新增「未分类」节点使无归属
  笔记重新可见可达
- **Service Worker 不再缓存 API 响应**（H5）：明文文件夹名与 wrappedMasterKey
  曾被写入 Cache Storage 且无清理路径；现完全绕过 /api/，离线体验由加密
  IndexedDB 缓存承担

### 修复（安全加固）

- 2FA 开启/关闭端点换用防重放 TOTP 校验（M7，对齐解锁路径）
- 软删除笔记时事务内吊销其全部活跃分享链接（M6）
- update-manifest sha256 缓存按 mtime+size 失效，同版本覆盖产物不再给出
  旧 hash（M1）
- 多标签页并发刷新用 Web Locks 串行化，不再互踢回解锁页（M12）
- 移动端 refresh token 从 AsyncStorage 明文迁 Keychain（M10）；公网明文
  HTTP 服务器地址配置时提示风险（M16）
- WYSIWYG 富文本进入 TipTap 前过 DOMPurify 白名单（M15）
- 桌面更新白名单信任模型文档化（M11）；compose 容器内存上限 1g（M8）；
  nginx /downloads/ 独立限流；audit_log 180 天自动修剪（M3）；破坏性迁移
  强制当日备份门槛（M4）；优雅停机强断残留连接

### 修复（体验）

- 桌面端编辑器内右键菜单恢复（剪切/复制/粘贴此前被全局拦截，M17）
- 批量操作失败条数明确告知（此前静默吞掉，M14）；移动/恢复补 409 自愈重试
- 切换模式时清理离线队列/缓存/旧 refresh token（M13）
- 小程序模式迁移失败条数如实披露并自动重试，重试不再重复建文件夹（C1b/M9）
- ShareDialog 网络失败给出提示；首次访问默认联机副作用的 StrictMode 双跑

### 工程化

- SW_VERSION 与应用版本一致性纳入 CI 门禁（此前停滞 4 个版本未推进）
- compose/.env.example 版本默认值随发版对齐（默认部署不再静默漏产物，M5）
- 运维文档校准：runbook/self-hosting 的备份与监控章节对齐实际实现，
  移除虚构的 Prometheus/backup.sh 描述；DEPLOY.md 框架名纠正
- WebAuthn 死代码与依赖移除；DELETE 软删幂等化；列表查询补索引

## [2.5.38] - 2026-09-08

### 新增（小程序 · 对齐安卓端）

- **联机恢复码找回密码**：解锁页新增「忘记密码？」入口，恢复码+新主密码
  三步找回（recovery-params / recover / rewrap），原 masterKey 不变，
  历史笔记不受影响
- **指纹解锁（微信 SOTER）**：设置页开关（开启需当次指纹验证），解锁页
  指纹按钮直达；前置双检（支持矩阵+已录入）；密码解锁成功自动续写缓存，
  手动锁屏不清缓存；存储弱于 Keystore 的取舍已由产品确认接受
- **分享管理**：复制/分享访客可直开链接（本地解封 shareKey）、列表显示
  笔记标题、展示过期时间/永久有效
- **编辑器**：底部菜单新增「应用模板」（预设模板插入正文）；历史版本
  点击可预览 600 字内容，确认后直接恢复
- **导出 Markdown / 从文件导入 .md/.txt / 粘贴 JSON 导入**（与安卓端
  格式互认：# 标题 / > 标签： / --- 分隔）
- **模式切换数据迁移**（DM-7 延迟迁移+重加密）：切换前导出备份并暂存
  旧 masterKey，新模式首次鉴权成功后自动重加密导入，导入失败下次解锁
  自动重试——不再出现迁移后全部 🔒
- **列表下拉刷新**：首页/回收站/分享管理/文件夹管理四个列表页

### 修复（小程序 · 数据安全）

- **解密失败不再覆盖原密文**：解密失败置位后禁止一切保存路径（此前
  「解密失败」标题+空正文会被自动保存加密提交，永久覆盖原笔记）
- 自动保存 dirty 守卫（消灭打开笔记后必触发的冗余 PATCH/version+1）
  - 离开页面冲刷防抖窗口内未保存修改
- 单机模式修改密码轮换恢复码（旧码失效）并展示+复制新码
- 离线队列重放失败不再产生未处理拒绝上报（request:fail timeout 类）
- FAB 新建笔记网络失败自动入离线队列；首页加载失败空态可重试

### 交互统一（全端标准核查）

- 输入框聚焦时隐藏占位提示：web 全局 CSS、安卓 26 处 TextInput 换
  FTextInput、小程序 20 处换 FInput（核查确认 web/安卓无收藏双星、
  重复返回键、深色页头白条问题）
- 移除编辑/设置/文件夹/回收站/分享管理页内重复返回箭头（统一走原生
  导航栏返回，标题居中）
- 深色模式页内标题栏白条：毛玻璃覆写按主题着色（webview 同样命中
  @supports 查询，此前注释误标 H5 专享）
- 首页收藏按钮双星、文件夹管理 ➕ 点击反馈增强、首页文件夹筛选改
  路径式下钻 + 记住上次选中、文件夹管理目录树 + 行内操作（对齐安卓端）

## [2.5.37] - 2026-09-07

### 修复（小程序）

- **笔记列表恒空**：2.5.34 搜索重构时丢失「无搜索词放行全部」守卫，
  searchRank 空 Map 导致所有笔记被过滤——列表永远空白（服务器数据
  实际已正常返回，纯客户端过滤层问题）
- **页头颜色与应用主题相反**：darkmode 开启但缺 theme.json，微信原生
  导航栏按自己的默认色跟随系统，与页面内容主题（应用偏好）脱钩；
  补 theme.json 成对配色 + ThemeVars 全分支挂载（此前锁定/加载早退
  分支不渲染，导航栏无人设置）+ 导航栏颜色延迟重试与 weapp 原生
  wx 直调（Taro 封装在部分启动时序下静默丢调用）

## [2.5.36] - 2026-09-06

### 新增（全平台能力同步：分享 / 收藏 / 置顶）

**Android**

- 笔记列表长按弹出操作菜单：置顶 / 收藏 / 分享（联机）/ 批量选择，
  与 web 右键菜单对齐；此前长按只能进多选，列表层无任何单条操作入口
- 操作失败改为弹窗提示（此前静默失败体感为「点了没反应」）

**小程序**

- 列表行操作区补齐：置顶切换、分享（联机，一键创建分享并复制链接；
  密码/有效期等进阶选项仍在编辑页分享弹窗）

**桌面**

- 更新白名单按 URL origin 归一化：修复反代域名（或端口书写差异）下
  应用内更新报「非法的下载地址」；放行 manifest 产物自身 origin

### 修复

- 服务器 update-manifest 产物地址改由 WEB_ORIGIN 决定并对齐反代域名
  （napi.iniess.cn），存量 2.5.34/2.5.35 客户端无需重装即可应用内更新

## [2.5.35] - 2026-09-05

### 新增

**Web/桌面**

- 笔记右键菜单新增「收藏 / 取消收藏」「置顶 / 取消置顶」「分享」（联机模式
  打开编辑器分享对话框）
- 快捷键补齐：Ctrl+N 新建笔记、Ctrl+S 立即保存（web 端启用，覆盖浏览器
  默认行为）；Delete 将当前选中笔记移入回收站（带确认）

### 修复

- 幽灵笔记根治：命令面板/快捷键新建笔记时若未指定文件夹，自动归入第一个
  文件夹（此前产生无归属笔记，列表不可见）

## [2.5.34] - 2026-09-05

### 修复（全平台功能审计修补——三代理交叉审计发现）

**Web/桌面**

- **token 15 分钟过期风暴**：API 401 → 单飞 /auth/refresh(cookie)→ 新 token
  重放原请求；刷新失败回解锁页并清密钥——修批量操作/历史版本/设备管理
  的「token 无效或已过期」连环报错
- 离线队列 401/403 不再丢弃待同步操作（防数据丢失）
- 编辑器工具栏 flex-wrap：窄窗口自动换行不挤压
- 桌面分享链接改用服务器地址（tauri origin 链接访客无法打开）
- 分享创建失败给出错误提示（此前静默）；分享密码输入框改密码型

**小程序**

- 修复 3 页 hooks 顺序违规（分享页每次成功加载必崩、列表/模式选择状态
  跃迁可崩）
- 模板/文件夹选择弃用 showActionSheet（6 项硬上限，7 个预设模板必失败），
  改用无上限的半屏选择面板
- 回收站笔记纳入列表明文（trash 标签标题与搜索不再全空）
- 深色模式补 .theme-light 反制类（手动浅色+系统深色不再拼色错乱）
- 搜索提出过滤循环（500 笔记场景从每键 500 次检索降为 1 次）
- common.select 等键归位（列表「选择」按钮此前显示字面量）

**Android**

- 语音听写双杀修复：回调注册方式改为赋值式（此前运行时必 TypeError）；
  最终识别结果正确映射正文追加（此前只显示不落正文）；错误态复位+
  页面卸载清理
- 联机写路径补乐观锁 version：置顶/收藏/移动文件夹/回收站恢复此前
  全部 400
- 历史版本恢复补 clientUpdatedAt（此前必 400）
- 直连保存 409 自愈：基线未变（仅版本落后）自动用新版本重放，
  修 1.5 秒循环弹窗
- 截屏偏好 SharedPreferences 持久化（重启/重建后不再回退为禁止）
- 离线队列旧密文（a=0）解密不再无条件传 AAD

## [2.5.33] - 2026-09-05

### 小程序功能补齐(追赶 Web 端)

- **分词全文搜索**:中文二元组倒排索引(weapp 无 Intl.Segmenter 的移植方案),
  标题加权、结果按相关性排序,替代原子串匹配
- **标签体系**:编辑页标签编辑器(逗号分隔);列表页标签筛选 chips
- **自定义模板**:联机拉取服务端自定义模板(密文存储、使用时解密);
  编辑页「存为模板」一键保存当前笔记为模板
- **WebSocket 实时同步**:监听 note_changed/share_changed,多端编辑 300ms
  防抖自动刷新(断线指数退避 5s→60s)
- **备份导入(weapp)**:从微信聊天记录选择备份 JSON 导入(联机跳过已存在,
  失败如实上抛);导入前二次确认
- **图片渲染**:Markdown 预览渲染 http(s) 图片;本地引用(dustnote-img://)
  显示可读占位(跨设备不同步的架构限制)

### 其他

- 全端版本号对齐 2.5.33(此前 2.5.31/32 仅小程序先行)

## [2.5.30] - 2026-09-04

### 修复（桌面端，回退 v2.5.29 的 WebView2 启动参数）

- **更新后窗口全透明占位**：v2.5.29 引入的 `additionalBrowserArgs`
  （禁用遮挡挂起/后台节流）在部分机器上导致 WebView2 完全不渲染——
  窗口存在、可聚焦、但零像素（全透明且阻挡点击）。全量回退该参数，
  恢复与 v2.5.28 一致的启动行为
- 「长时间空闲后窗口空白/透明」的原问题回归为已知问题，后续改用
  替代方案（wry 升级或恢复显示时重建 WebView）解决，不再通过
  additionalBrowserArgs 规避

### 其他

- 小程序 2.5.30 同步：联机鉴权竞态修复、深色模式手动切换、真机
  TextEncoder 垫片、ActionSheet 取消报错过滤

## [2.5.29] - 2026-09-04

### 修复（Windows 桌面端）

- **长时间空闲后窗口空白/全透明**：WebView2 遮挡挂起（CalculateNativeWinOcclusion）
  导致渲染恢复失败——禁用该特性与后台节流，托盘/任务栏唤醒不再出现透明占位死窗
- **安装向导语言又变英文**：NSIS 语言显式钉 SimChinese/English，跟随系统自动选择
- CI：create-release 与 build-mobile 的 APK 产物名对齐（android-apk-true/false），
  修复 Release 资产静默缺失 APK

### 文档

- README/安装指南/兼容性矩阵/FAQ/服务状态页全面对齐当前实况：Tauri NSIS 双架构、
  自托管更新链、PBKDF2 100000 + 10 位恢复码、真实部署状态（单节点 154.217.234.125:8080）

## [2.5.28] - 2026-09-03

### 新功能

- **全平台设置自动回填服务器地址**：已联机时，web/desktop 设置弹窗「服务器地址」
  输入框、mobile 设置页新增展示行 + 切换模式弹窗与模式选择页、小程序设置行与
  模式选择页均自动填入当前实际连接地址，无需重打
- **mobile 语音听写**：编辑页 🎤 按钮（@react-native-voice/voice），实时转写追加正文
- **动线深度优化**：编辑预览防抖 300ms、反向链接索引 WeakMap 缓存（输入不再卡顿）、
  新建笔记记住上次所在文件夹、列表页模板新建入口

### 修复

- **web 批量选择入口状态机缺陷**：经按钮退出选择模式后残留全选状态，导致再次
  点「选择」被瞬间弹回、批量操作无法进入；改为进入默认全选/未全选补全/已全选退出
- **miniprogram 暗色主题跟随系统**：WXSS 不支持 CSS 变量切换，改用
  `@media (prefers-color-scheme: dark)` 注入深色变量；设置页主题切换在 weapp
  端给出跟随系统的说明提示
- 外部审计消化：Android debug 签名降级链补告警、CSP 边界声明、敏感响应
  Cache-Control no-store、宽限期口径收紧、测试治理

## [2.5.27] - 2026-09-03

### 修复（审计待办收尾）

- **desktop 更新链 fail-closed（双层）**：TS 层 hash 缺失拒绝下载执行；
  Rust 层下载改随机临时文件名 + create_new（防本机抢占/预置），启动安装器
  改经 opener 插件
- **web 图片预览接线**：预览/分屏渲染前还原 dustnote-img:// 引用
  （image-store 异步读 IndexedDB）——修复图片在预览中永不渲染
- **web 离线 409 三方合并接线**：updateNote 入队携带 conflictCtx
  （base=改前明文/local=编辑结果）——SyncEngine 字段级合并从死代码
  变为可用，离线编辑撞 409 不再静默丢弃
- shared 诊断兜底值 310000 → 100000（一致性）

## [2.5.26] - 2026-09-03

### 修复（审计待办消化）

- **server 安全**：TOTP 失败计入防爆破锁定并落库窗口计数器防重放；每日自动
  备份调度上线（此前备份卷从未被调度）+ 备份 API 补 await；失效/吊销分享
  30 天后清除密文；nginx body 上限对齐应用层（修大笔记 413）；COOKIE_SECURE
  env 支持非 HTTPS 部署显式关 Secure cookie
- **web/桌面**：loadAll 并发单飞 + 锁定中止（自动锁屏后明文不再驻留内存）；
  保存 409 自愈重试（本地密文+服务端最新 version），修复保存链路瘫痪；
  桌面更新 hash 缺失 fail-closed（TS 层）
- **mobile**：改密/恢复派生沿用账号 KDF 参数（防 rewrap 后跨端锁死）；自动
  保存 dirty 守卫；iOS 仅 background 锁定；refresh 失败分类处理
- **miniprogram**：importBackup 跳过回收站笔记；placeholder 文案去硬编码 IP

### 界面

- 模式选择页排版修正（输入框高度/标题/按钮居中）；解锁按钮提交态「解锁中…」
- 全端更名「尘渊笔记」（英文 DustNote 不变）；新小程序 AppID 正式启用

## [2.5.25] - 2026-08-31

### 变更：密码长度策略放宽

- **主密码最短 8 → 6 位**：三端注册/恢复/修改密码的全部校验点与文案
  （含 shared 单机认证共享校验、强度条最低档）；既有账号不受影响
- **分享密码最短 8 → 4 位**：服务端 CreateShareSchema 与 web/小程序
  预校验、4-64 提示文案同步

## [2.5.24] - 2026-08-31

### 修复：初始文件夹/引导笔记创建两份（三端）

- 安卓列表页 useEffect 与 useFocusEffect 首挂双跑 load，并发的
  ensureDefaultContent 都读到「0 文件夹」各建一份初始内容；
  小程序（useEffect + useDidShow）与 web（unlock effect 重入/StrictMode）同病
- 三端 ensureDefaultContent 加并发单飞（共享同一 Promise，完成后重入由
  folders 检查挡住）；安卓列表页移除叠加的 useEffect，载入统一由 focus 驱动

### 变更：全端新账号默认 KDF 统一为 PBKDF2-100k

- web/desktop 注册从 Argon2id 切换为 PBKDF2-SHA256 100000——浏览器
  WebCrypto 原生实现，注册与解锁亚秒级；miniprogram 走纯 JS 约 1-2s；
  历史 Argon2id 账号按服务端记录参数解锁，不受影响
- 客户端不再把服务端 KDF 参数映射到本地常量，直接采用记录值

### 界面（Android）

- 移除解锁页诊断小字（历史使命完成）；解锁按钮提交态文案改为「解锁中…」

## [2.5.23] - 2026-08-31

### 修复（Android，关键）：PBKDF2 直连原生绑定

- 真机证据：诊断显示「原生(JSI)」但解锁仍分钟级——`install()` 后
  `globalThis.crypto.subtle` 存在**不代表**它是 quick-crypto 原生实现
  （其它 polyfill 的加载顺序可能污染/覆盖全局对象）
- 现在 deriveKey 最优先走 `setPbkdf2NativeImpl` 注入的 Node 风格
  `quickCrypto.pbkdf2`（应用启动时直接从原生绑定注入，与全局状态无关）
- 诊断小字显示真实派生路径（native-node / webcrypto-subtle /
  noble-fallback）与耗时、迭代数，数据可定位

## [2.5.22] - 2026-08-31

本版为 Windows 双架构发布 + 更新链路完全自托管批次。

### 新特性：Windows ARM64 安装包

- 新增 `DustNote_<ver>_arm64-setup.exe`（Surface Pro X / Snapdragon 设备）；
  发布资产按架构区分：x64 / arm64
- 客户端按本机 CPU 架构（Rust `std::env::consts::ARCH`）自动选择对应安装包，
  Windows ARM64 上浏览器 UA 伪装 x64 的坑已绕开；旧清单无 ARM64 字段时回退 x64

### 修复：应用内更新完全自托管（脱离 GitHub 依赖）

- 更新清单产物改为**服务器自托管下载**（`/downloads/` 静态伺服）+ 现场计算
  真实 SHA-256——修复安卓端因 hash 空串占位被严格校验拒绝的
  "Invalid manifest"，以及下载直连 GitHub 在部分网络不可达的问题
- 桌面端下载白名单放宽：GitHub Releases 前缀 + 用户配置的服务器地址，
  应用内更新直接从服务器下载安装包

### 其他

- 安装包命名统一去掉 `-nsis` 后缀（`DustNote_<ver>_x64-setup.exe`）

## [2.5.21] - 2026-08-30

本版为安卓解锁性能根治 + 全平台本地化批次。

### 修复（Android，重要）

- **加密引擎接入（根治解锁分钟级耗时）**：quick-crypto 此前仅在依赖中声明，JS 侧从未调用 `install()`，RN 无 WebCrypto 导致密钥派生始终走纯 JS 回退（310k 迭代分钟级、派生期间界面冻结）。现已在应用入口接入原生 JSI 引擎并写入诊断状态——密码解锁降至 1 秒内，生物识别不再被派生阻塞
- **PBKDF2 迭代 310000 → 100000**（OWASP 2021 档位；新注册/新设主密码生效，存量账号按服务端记录参数派生）
- 批量操作：长按笔记进入多选，底部操作栏全选/移动/删除（软删除进回收站），移动目标弹层按文件夹列出
- 8 处裸 fetch 补 `X-Client` 头（修复笔记版本 http400、分享失败缺参数）

### 新特性：全平台本地化

- **web/桌面**：补齐组件层硬编码文案（35 处）、修复 6 个组件引用不存在词典 key 导致的裸 key 显示
- **Android**：全部页面接入 i18n（约 285 处），词典扩至 438 key
- **小程序**：从零搭建轻量 i18n（零依赖），13 个页面约 500 处双语化，设置页新增语言切换
- 词典中英双侧程序化比对对齐

### 新特性：双语产品名（中文「尘心笔记」/ 英文「DustNote」）

- web 标签页标题、桌面窗口标题/托盘 tooltip/系统通知跟随语言
- Android 中文系统桌面图标名「尘心笔记」，其他语言 DustNote
- 小程序导航栏标题跟随语言
- 安装包名称/元数据与桌面原生菜单保持英文；NSIS 安装向导语言跟随系统

## [2.5.20] - 2026-08-30

本版为安卓端体验改造批次：文件夹层级导航、文件夹管理页重做、加密引擎诊断。

### 改进（Android）

- **文件夹层级导航（路径式下钻）**：顶部面包屑（🏠 全部 ▸ 一级 ▸ 二级）可点任意一级回跳；下方展示当前层的子文件夹；笔记列表只显示当前层——类似文件路径逻辑，替代原"全部+平铺文件夹"的扁平筛选
- **排序分类精简**：移除时间/标题/字数分类（固定按更新时间倒序，置顶优先）
- **文件夹管理页重做**：每个文件夹占满一行（含子文件夹计数），右侧四个操作（➕ 添加子文件夹 / ✏️ 重命名 / 📁 移动 / 🗑️ 删除，均带命中区扩展）；点击行展开/折叠子文件夹；行内 ➕ 弹出创建子文件夹 Modal
- **解锁页加密引擎诊断**：底部小字显示加密引擎状态（原生 JSI / 兼容模式），用于定位密码派生耗时过长的根因（quick-crypto 回退嫌疑待实锤）
- 根层空态文案区分："进入文件夹查看笔记"（新规则下笔记归文件夹）

### 修复（Web/桌面）

- 侧栏新增「📋 全部笔记」视图返回入口（收藏/回收站 → 文件夹树）

## [2.5.19] - 2026-08-30

本版为体验与分发大版本：Windows 安装体系重构（NSIS + 自研应用内更新）、文件夹优先的产品规则，以及全平台问题对照修复。

### 新行为：文件夹优先

- **首次使用自动初始化**：创建默认文件夹「关于尘心笔记」+ 引导笔记（产品简介与使用方法，可编辑可删除）
- **笔记必须归属文件夹**：「未分类」分组从产品移除；历史未分类笔记自动迁入默认文件夹（迁移时 toast 提示）
- **创建笔记强制归文件夹**：Web 未选中文件夹时提示先选；Android「全部」视图拦截提示；小程序未选时 ActionSheet 必选（无文件夹自动初始化默认内容）
- **删除文件夹**时其中笔记移入默认文件夹（默认文件夹被删则下次自动重建），笔记永远有归属

### 修复

- **Windows 桌面包联机/更新全部不可用的两个根因**（真机 "Failed to fetch" 的真正来源）：
  1. Tauri 生产包 CSP `connect-src` 不含用户自填服务器地址 → WebView2 拒绝一切外联；放宽为允许任意 http(s)（自托管服务器地址本就任意）
  2. 服务端 CORS 白名单缺 Tauri v2 Windows 实际源 `http://tauri.localhost`；已补入
- **桌面应用内更新 SHA-256 必失败**：manifest hash 为占位空串却被客户端当作期望值比对；双侧归一（空串视为未提供跳过校验）
- **切换模式误报成功**：checkStatus 失败不抛错导致"先报成功、再跳错误页"；改为读取最终状态给出准确结果；确认弹窗文案如实描述"不自动迁移数据"（消除误清数据风险）
- **switchMode 设计缺口**：旧实现切联机时对未注册的远端执行清库/导入，必然网络失败回滚（"Failed to fetch"）；重设计为只切通道不自动迁移，原模式数据保留，迁移走导出/导入

### 新功能（桌面）

- **Windows 新增 NSIS 传统安装包**：使用许可声明页、安装路径选择、WebView2 环境检测/自动安装、控制面板卸载程序（PerUser/PerMachine 可选）
- **移除 Velopack，应用内更新自研内置**：检查走自建服务器 update-manifest（无 GitHub API 限流问题），下载走 GitHub Releases 直链（CDN 域不限流）+ SHA-256 校验 + 启动 NSIS 向导
- ⚠️ 迁移说明：旧 Velopack 安装（2.5.17/18 Setup.exe）不会被自动更新到本版，请从 Release 页下载 `*_x64-setup-nsis.exe` 覆盖安装（数据保留）；安装包产物有变化：不再产出 Setup.exe/MSI/RELEASES/nupkg

### 改进

- Android 恢复码页新增"复制恢复码"按钮（全局防截屏特性下替代截图保存）
- 分享密码客户端预校验统一为 8-64 位（与服务器一致，消除"设 4-7 位被拒"误导）
- 桌面单机模式下启动不再白跑更新检查；分享页密码/错误分支矮视口不再裁剪；Clipboard 换用项目统一库

## [2.5.18] - 2026-08-30

本版集中修复真机调试与 Windows 真机反馈的一批阻断性问题。

### 修复

- **Windows/桌面端无法切换联机模式（两层叠加）**：
  1. `switchMode` 未解锁时硬抛"切换模式前需先解锁"——全新安装点切换必失败；改为无本地数据（未建金库/未登录）时直接切换并重新探测鉴权流，有数据则提示先解锁
  2. 设置页服务器地址输入框只在联机模式下显示——单机用户切联机时无处填地址，切过去 serverUrl 为空、联机不可用；改为始终显示并按场景提示，切联机时地址必填校验（缺失则报"请先填写服务器地址"）
- **联机首装竞态导致"假注册"到本地**：主 store 的 mode 仅在模块加载时快照一次，首装选联机后路由仍按单机渲染（StandaloneSetupScreen），账号被创建进本地 IndexedDB 而服务端 users 为 0，随后出现双重注册。修复：mode-store → 主 store 订阅同步 + `initRepository` 直读 mode-store 自愈（web/桌面端）
- **Android 解锁界面永久卡死"正在派生密钥"**：mobile ApiClient 未设超时，移动网络抖动时 unlock 前置的 /auth/status 探测 fetch 无限挂起且无任何提示；全链路补 30s 超时
- **Android 锁屏后再解锁报"token 已失效"**：access token 15 分钟过期，生物识别解锁直接复用过期 token 且无续签路径（服务端 refresh 走 HTTP-only cookie，RN 无法持久化）。修复：服务端 /auth/refresh 兼容 `X-Refresh-Token` header 且 setup/unlock/refresh 响应携带 refreshToken；mobile 自管 refresh token + 401 静默刷新重放；生物解锁先续签再进入，失败回退密码解锁
- **Android"测试连接"始终假失败**：旧实现先写 serverUrl 再走 api 单例，依赖 resolveBaseUrl 读到的 mode——首装时 mode 仍为 standalone，请求实际打到 localhost:3210。改为独立 ApiClient 直接测用户输入的地址（与"连接服务器"路径解耦）
- **Android 点"+"创建笔记后不进编辑器**：只刷新列表，用户面对一篇未打开的空笔记；创建成功后直接导航到编辑页（与 Web 行为一致）
- **本地 Android 构建必挂**：gradle 硬编码 `../../node_modules`，pnpm hoisted 布局下依赖在仓库根 node_modules；改双路径探测，CI 与本地环境均兼容
- **deploy 脚本 PowerShell 5.1 解析失败（存量）**：deploy.ps1/install.ps1 为无 BOM UTF-8，中文 Windows 按 GBK 误读导致 6 处语法错误——一条命令安装引导在中文 Windows 上从未可用；补 UTF-8 BOM

### 改进

- **Android 解锁性能（方案 3）**：移动端 PBKDF2 迭代 600000 → 310000（OWASP 2023 推荐档位），中端真机派生耗时约减半；存量账号不受影响（服务端按设备记录 kdfParams）；解锁按钮文案改为"正在派生密钥（约 2-4 秒）…"明确等待预期
- **连接失败提示细分**：不再把所有 fetch 失败笼统报"网络不可达，请检查地址"，改为列出地址错误/服务器不可达/系统按应用联网管控三种可能（vivo i管家拦截场景真机实测）
- **生物解锁诊断增强**：keychain 写入失败不再静默，读取失败区分"条目不存在"与"校验失败"并输出分类日志
- deploy.sh/ps1：新增 `--origin`/`-Origin` 覆盖 WEB_ORIGIN，默认按本机 IP 推导 CORS 白名单（原为 http://localhost）；compose 构建日志重定向避免淹没关键输出；修正"内网"措辞误导
- DEPLOY.md：环境变量默认值表与 .env.example 对齐；补充 Docker 发布端口绕过 ufw/firewalld INPUT 规则的安全提示；install 引导脚本分支说明
- Dockerfile：server 依赖部署加 `--prod` 剔除 devDependencies（减小镜像体积）

## [2.5.17] - 2026-08-29

### 新功能（多端同步）

- **双向链接全端贯通**：Miniprogram + Mobile 的 `[[标题]]` wikilink 由「仅展示」升级为可点击跳转（解密全库按标题定位，找不到给提示），预览模式底部新增反向链接面板（列出引用当前笔记标题的其他笔记，点击直达），与 Web 端语义一致
- **Mobile 历史版本支持解密预览**：版本列表点击先解密展示标题+内容摘要，可在预览中直接选择恢复（对齐 Web/Miniprogram 的「先看再恢复」体验）
- **Web 编辑模式悬浮说明**：编辑/分屏/预览/WYSIWYG 四个模式按钮增加悬浮提示（中英双语），WYSIWYG 补上此前缺失的 i18n key

### 修复

- **Miniprogram 语法错误（阻断 CI typecheck 门禁）**：`note/edit.tsx` 三元表达式分支缺 Fragment 包裹导致 `tsc` 编译失败，连带暴露的 `totp-client.ts` 类型错误（引用了 store 上不存在的字段）改走标准 `getApi()` 通道
- **Web 分屏/预览模式滚动穿透**：`main#main-content` 缺 `min-h-0`，长笔记把 flex 容器撑到内容高度，顶栏/侧栏跟着整体滚动；补齐约束链后预览面板恢复内部滚动
- **Web Sidebar 陈旧过滤**：`visibleNotes` 的 useMemo 缺 `folderScope` 依赖，文件夹同步后列表仍按旧范围过滤
- **Mobile 死代码清理**：5 个 lint 警告清零（未使用 import / 变量），连带修复被增量缓存掩盖的 `styles.modalButtonDisabled` 未定义引用

### 依赖

- **安全治理**：`pnpm.overrides` 新增 webpack-dev-server ^5.2.6、fast-xml-parser ^5.7.0、uuid ^11.1.1，`pnpm audit` 从 11 项降至 3 项（剩余 swiper critical + image-size ×2 high 为 Taro/RN 工具链无补丁项，CI 豁免清单已登记）
- **仓库卫生**：`desktop/src-tauri/gen/schemas/`（tauri 构建生成物）不再入库；清理根目录 14 个调试遗留日志；`.opencode/`、`.mimosa/` 加入 gitignore

## [2.5.16] - 2026-08-28

### 修复

- **Mobile 创建笔记继承当前选中文件夹**：不再默认归类到"未分类"，当前选中哪个文件夹就创建到哪个
- **Mobile 文件夹管理改进**：去掉内置分支分类（work/personal）、树形展开/折叠、弹窗添加 X 关闭按钮
- **Mobile 生物识别解锁修复**：锁定时不再清除 AsyncStorage 中的 token，生物识别解锁可正常读取缓存
- **Shared 测试连接完善**：三端统一添加 10s 超时 + URL 预校验 + 错误消息区分（超时/不可达/服务器错误）
- **Mobile unlock/changePassword 使用 PBKDF2**：所有 deriveSecrets 调用统一传 KDF_PARAMS_MOBILE，避免 Argon2id 阻塞主线程

## [2.5.15] - 2026-08-28

### 新功能（多端同步）

- **Mobile + Miniprogram 同步 v2.5.13 核心功能**：
  - TOTP 两步验证：设置页启用/禁用，解锁时自动检测并显示验证码输入
  - 双向链接 `[[标题]]`：Markdown 渲染器支持 wikilink 语法，显示为可点击链接
  - 斜杠命令：编辑器输入 `/` 弹出命令菜单（日期/标题/列表/待办/代码块/引用/分割线/表格/链接）
- **Mobile 无障碍改进**：UnlockScreen 添加 accessibilityLabel + accessibilityRole

### 依赖

- Mobile 新增 `totp-client.ts`、`slash-commands.ts`、`SlashCommandMenu.tsx`
- Miniprogram 新增 `totp-client.ts`、`slash-commands.ts`

## [2.5.14] - 2026-08-28

### 修复

- **Android 明文 HTTP 流量被系统静默拦截**：Android 9+ 默认阻止非白名单的明文 HTTP 请求，`network_security_config.xml` 仅包含 localhost 和 `10.0.2.2`，导致 React Native fetch 请求到公网 HTTP 自建服务器时被系统拦截（请求从未离开设备，表现为「卡在鉴权状态」）。添加 `usesCleartextTraffic=true` + 扩展 `network_security_config.xml`。

## [2.5.13] - 2026-08-27

### 新功能

- **WYSIWYG 编辑器模式**（TipTap 集成）：所见即所得编辑，支持标题/粗斜体/代码块/链接/图片/待办列表/引用/分割线，与 Markdown 模式并列切换
- **WebAuthn/Passkey 无密码认证**：FIDO2 注册/认证完整实现，支持 platform authenticator（指纹/面容/PIN）
- **网页剪藏浏览器扩展**：Chrome Manifest V3 扩展，提取页面标题+正文 → 发送到 DustNote 创建笔记

### 改进

- **双向链接 `[[笔记标题]]`**：自定义 marked extension 解析 wikilink 语法，预览模式点击跳转，反向链接面板显示引用源
- **斜杠命令系统**：编辑器输入 `/` 弹出命令菜单（日期/标题/列表/待办/代码块/引用/分割线/表格/双向链接），键盘导航+模糊搜索
- **TOTP 两步验证**：服务端 TOTP 实现（RFC 6238，纯 Node crypto），客户端 setup2fa/enable2fa/disable2fa API，unlock 支持 totpCode
- **图片存储优化**：粘贴/拖拽图片时 base64 存入 IndexedDB，笔记内容只保留 `dustnote-img://id` 引用（~40字节 vs 原始 1.37MB）
- **Playwright E2E 测试框架**：单机模式全流程测试 + HTTP 环境提示 + 健康检查
- **组件测试补充**：wikilink 提取/反向索引、斜杠命令过滤/替换、图片统计
- **无障碍改进**：skip-to-content 链接、`<main>` landmark、`role=navigation`、`prefers-reduced-motion` 媒体查询

## [2.5.12] - 2026-08-26

### 修复 — 版本更新功能全面加固

- **Rust `is_newer_version` 完整 SemVer 2.0.0 支持**：正确处理预发布标签（`2.5.12-beta.1` < `2.5.12`），数字段按数值比较、混合段按字典序比较
- **GitHub API 限流处理**：检测 403 + `x-ratelimit-remaining=0`，友好提示「请约 N 分钟后重试」
- **`set_proxy_env` 线程安全**：`OnceLock` 保证仅首次调用写入 env var，消除多线程竞争
- **mobile `APP_VERSION` 去重**：新增 `mobile/src/lib/version.ts` 单一来源，`use-update-check.ts` + `api.ts` 统一 import，消除两处独立硬编码的同步风险
- **server 小程序版本号自动跟随**：`update-manifest.ts` 改用 `config.serverVersion`，消除手动同步遗漏风险

## [2.5.11] - 2026-08-23

### 优化 — HTTP 直连（非安全上下文）环境适配集中化

- **新增 `lib/env.ts` 统一环境能力检测**：`isSecureContext` / `isPlainHttp` / `canReadClipboard` / `canRegisterServiceWorker`，集中管理此前散落各处的安全上下文 API 判断
- **读剪贴板预检**：Editor.tsx 从剪贴板插入前先检测能力，HTTP 环境下明确提示「浏览器禁止读取剪贴板」而非走异常路径
- **Service Worker 注册**：main.tsx 改用统一检测（语义化，行为不变）
- **HTTP 环境用户提示**：App.tsx 解锁后一次性 toast 说明受限功能（PWA 离线/读剪贴板/语音输入），localStorage 标记避免重复打扰
- **文档**：DEPLOY.md 新增 §7.4「HTTP 直连功能差异」对照表
- **测试**：新增 env.test.ts（4 用例）与 clipboard.test.ts（4 用例，jsdom 无 execCommand 已桩化）

## [2.5.10] - 2026-08-23

### 修复 — HTTP 直连下复制分享链接崩溃（阻断性）

- **`navigator.clipboard.writeText` 非安全上下文不可用**：与 crypto.randomUUID 同类问题，`navigator.clipboard` 仅在 HTTPS / localhost 存在，经 `http://<公网IP>` 访问时 Editor.tsx / SharesManager.tsx 复制分享链接直接抛 `TypeError: Cannot read properties of undefined (reading 'writeText')`。新增 `lib/clipboard.ts` 的 `copyText()`：优先 Clipboard API（可选链 + try-catch），降级 `document.execCommand('copy')`（非安全上下文可用）

## [2.5.9] - 2026-08-23

### 修复 — HTTP 直连（非安全上下文）无法创建笔记（阻断性）

- **`crypto.randomUUID` 非安全上下文不可用**：该 API 仅在 HTTPS / localhost 存在，用户经 `http://<公网IP>` 访问时 `window.crypto.randomUUID` 为 undefined，`createNote` 抛 `TypeError: crypto.randomUUID is not a function`。新增 `randomUuid()`（基于 `crypto.getRandomValues` + `Math.random` 回退）替代，覆盖 store.ts 两处笔记创建与 local-repo.ts 单机 ID 生成，彻底移除 web 端 crypto.randomUUID 依赖

## [2.5.8] - 2026-08-23

### 修复 — 跨域 Web 客户端完全不可用（阻断性）

- **CORS 预检请求（OPTIONS）被中间件拦截**：authMiddleware 返回 401 missing_token、versionCheckMiddleware 返回 400 missing_client_headers。浏览器跨域预检按规范不携带 Authorization 与自定义头，导致自定义域名部署 web / 桌面端联机模式访问远程服务器时所有 API 调用失败（同源部署不发预检故此前未暴露）。两中间件均放行 OPTIONS，实际权限校验仍由实际请求方法承担

## [2.5.7] - 2026-08-23

### 修复 — 服务端部署包开箱即坏（阻断性）

- **Dockerfile / server/Dockerfile 移除陈旧 `COPY patches`**：仓库无 `patches/` 目录、package.json 亦无 `patchedDependencies`，此前任何人 clone 源码或下载部署包构建镜像都必然失败
- **顶层 Dockerfile 补齐 client-core 构建链**：web 声明 `@dustnote/client-core: workspace:*` 但镜像构建既未 COPY 也未构建，导致 tsc 报 6 处 TS2307、web 构建失败
- **release.yml 服务端打包补 web/、client-core/、.npmrc**：v2.5.6 及更早的 dustnote-server 部署包缺失一体化 Dockerfile 必需文件，解压后无法构建

### 修复 — Web 端运行时缺陷

- **创建文件夹必然 400（invalid_body）**：web 端创建顶层文件夹时永远发送 `branch: null`，服务端 zod schema（`z.enum().optional()`）拒绝 null；schema 改为 `nullish()`，客户端发送端同步对齐（store.ts / remote-repo.ts 为 null 时不发送）
- **PWA 离线能力从未生效**：index.html 的 Service Worker 注册写在内联 `<script>`，被 nginx CSP（`script-src 'self'`）拦截；已移至 main.tsx 模块内
- **合成键盘事件崩溃防御**：部分浏览器插件会派发无 `key` 属性的合成 KeyboardEvent，`e.key.toLowerCase()` 读取 undefined 抛 TypeError；快捷键系统与 main.tsx 均加防御

### 测试

- 新增端到端部署验证（真实加密流程）：setup/unlock/refresh 会话、笔记与文件夹 CRUD、乐观锁冲突、软删除回收站、分享创建/公开访问/吊销、CORS、CSP、设备管理、容器重启数据持久性——70 项断言全部通过

## [2.5.6] - 2026-08-21

### 安全 — 依赖漏洞治理（high/critical 33 → 6 项无补丁豁免）

pnpm audit 全量扫描后系统性治理：**修复 27 项、豁免 6 项（全部为官方无修复版本）**，运行时依赖漏洞清零，CI 审计豁免清单从 27 收缩至 6。

#### 直依赖升级（A 类）

- **vitest ^1.6.0 → ^3.2.6**（critical GHSA-5xrq-8626-4rwp）：全 workspace 6 包（shared/client-core/server/web/desktop/miniprogram），264 项测试全部通过
- **vite ^5.3.1 → ^6.4.3**（high GHSA-fx2h-pf6j-xcff 等 3 项）：web + desktop，构建产物验证一致

#### 传递依赖精确锁版本（B 类 16 项，pnpm.overrides 精确版本键）

采用精确版本键（如 `vm2@3.11.5: ^3.11.6`）只重定向漏洞实例，不触碰同包健康实例与旧 major 线（minimatch@3 / glob@7 等 15 个老实例不受影响）：

- **vm2 3.11.5 → 3.11.6**（critical ×3 + high ×2，@tarojs/webpack5-runner）：原维护者 2026-08-14 发布的真实补丁（此前报告误判为空头版本）
- **form-data 2.3.3 → 2.5.6**（critical + high，@tarojs/cli > request）
- minimatch 9.0.3 → 9.0.9（×3）/ nanoid 3.3.15 → 3.3.18（×2）/ js-yaml 3.15.0 → 3.15.1 与 4.3.0 → 4.3.1 / svgo 2.8.2 → 2.8.3 / serialize-javascript 6.0.2 → 7.0.7 / tmp 0.0.33 → 0.2.7 / http-cache-semantics 3.8.1 → 4.1.1 / adm-zip 0.4.16 → 0.6.0 / glob 10.2.6 → 10.5.0
- **postcss 困局破解**：postcss 8 移除 `postcss.plugin()`（Taro 的 autoprefixer 9 依赖），成对替换 postcss@7 → 8.5.26 + autoprefixer@9 → 10.4.27，Taro H5/WeApp 双构建 CSS 产物字节级一致
- 已有 override 上调：brace-expansion ^1.1.16 → ^1.1.18、fast-uri ^3.1.4 → ^3.1.5

#### moderate 顺手修复（运行时漏洞清零）

- **body-parser 1.20.5 → 1.20.6**（全项目唯一运行时依赖漏洞，express 链路）
- qs 6.5.5 → 6.15.3、esbuild 0.19.12/0.14.54 → 0.25.12（与 vite 6 链路统一）

#### 审计豁免清单（ci.yml，27 → 6 项，全部无补丁）

swiper（Taro 3.6 钉死 6.x）、decompress / git-clone（download-git-repo 废弃链路）、html-minifier（webpack5-runner）、image-size ×2（less / metro，<=2.0.2 全线无修复）——均位于构建期工具链，不进入运行时产物，待 Taro 主版本升级根治。

### 工具链 — CI 门禁修复

- **prettier 全仓统一**（246 文件纯格式化）：修复 format:check 在 dev 分支长期红门禁（stash 对照验证为历史遗留）
- 清理被 stderr 污染的 audit-raw.json；audit.json / audit-raw.json 加入 .gitignore（CI 审计步骤会生成 audit.json，防止误提交）

### 回归验证

264 项单测、typecheck、lint（0 errors）、format:check、web/desktop（vite 6）构建、miniprogram H5/WeApp（Taro webpack）构建、CI 审计门禁模拟全部通过。

### 版本号同步

全端版本号同步至 2.5.6（package.json ×8、tauri.conf.json、Cargo.toml + Cargo.lock、Android versionCode 28→29、server env/update-manifest、mobile/miniprogram 源码内嵌 APP_VERSION、release.yml、sw.js、.env.example、docker-compose、deploy 脚本与文档）。

## [2.5.5] - 2026-08-21

### 新增 — @dustnote/client-core 跨端内核 + 目录结构范式 + 全端功能对齐

#### 架构：client-core 跨端客户端内核（新包）

把 web/mobile/miniprogram 各自维护的离线队列、同步编排、加密信封、409 冲突合并抽成框架无关的纯逻辑包（`offline-queue` / `sync-engine` / `envelope` / `conflict` / `crypto-backend`），四端共享同一套同步与冲突语义：

- **409 冲突处理升级**：旧版静默丢弃（多设备离线编辑同一笔记会静默丢数据）→ 字段级 3-way 合并；无歧义字段自动合并并静默 re-PATCH，有歧义字段由全局 ConflictDialog 让用户裁决（local / server / merged），三端 + desktop 全部接入
- **miniprogram 新增离线队列**（此前网络失败直接丢失请求）
- **mobile 队列旧 key 无缝迁移**（dustnote_offline_queue → 新格式，load 时兼容转换）

#### 目录结构范式（v2.5.5 规范落地）

按 `docs/note-system-folder-structure-spec.md` 落地「扁平优先、浅嵌套、容器隔离」：

- 顶层二元隔离：文件夹必属 work（💼 业务·项目）/ personal（🌿 个人·沉淀）分支，子文件夹继承父分支
- 最大嵌套深度 2 级，服务端代码层拦截；新增 `renameFolder` / `moveFolder` API
- web Sidebar 按新范式重写；mobile / miniprogram 文件夹页补齐新范式 UI（分支选择、深度拦截、重命名/移动菜单、移动合法性校验）
- server folders 路由 handler 具名导出，新增数据层单测

#### 功能对齐（以 web 为基准）

- **删除账户 UI（GDPR Article 17）**：服务端 DELETE /account 早已就绪，本次补齐 web / mobile / miniprogram 三端入口（两步确认 + 成功后自动回到初始化流程）
- **设备管理 UI**：mobile / miniprogram 补齐（服务端 GET/DELETE /devices 已就绪，web 原有）
- **miniprogram 搜索升级**：标题搜索 → 标题 + 内容全文搜索
- **miniprogram 历史版本**：编辑页新增版本列表 + 恢复（拉密文解密 → 服务端 restore，与 mobile 同路径）
- 标签独立页从三端移除（检索交由搜索/筛选）

### 修复 — 测试与工具链

- **web 组件测试 React 双实例修复**：hoisted 布局下 web react@18.3.1 与 RN 钉死的 react@18.2.0 共存导致 useState 崩溃（30 项测试失败）。web 的 react/react-dom 统一钉到 18.2.0，全仓单一物理 react；删除永远 no-op 的 ensure-react-junction pretest 脚本
- **offline-queue 测试迁移**：mock 从 idb-keyval 迁到 client-core（MemoryQueueStorage 替换 IndexedDB）
- **better-sqlite3 ^11 → ^12**：原生支持 Node 24（11.x 在 Node 24 下 `Statement::~Statement()` 崩溃），删除本地 patch，engines 放宽 node <25，.nvmrc 钉 Node 20
- **CI Android 构建改硬门禁**（移除 continue-on-error）
- 修复 3 个未定义 i18n key（common.continue / import_export.file_too_large / settings.save_fail），i18n 450 keys 全部通过校验

### 版本号同步

全端版本号同步至 2.5.5（package.json ×8 含 client-core、tauri.conf.json、Cargo.toml、Android versionCode 27→28 / versionName、server env/update-manifest、mobile/miniprogram 源码内嵌 APP_VERSION、release.yml、sw.js、.env.example、docker-compose、deploy 脚本与文档）。

## [2.5.4] - 2026-08-18

### 新增 — 一条命令安装部署（从 GitHub 拉取）

- **install.sh / install.ps1 入口**：新增一条命令入口脚本，从 GitHub Release 拉取部署包并自动完成部署（无需先 clone 仓库）。Linux/macOS：`curl -fsSL .../deploy/install.sh | bash`；Windows：`powershell ... "iwr .../deploy/install.ps1 | iex"`。
- **脚本按平台分类**：`deploy/` 目录明确区分 `install.*`（拉取 + 部署入口）与 `deploy.*`（部署执行），`nginx.conf` / `Caddyfile` / `supervisord.conf` 为通用反代 / TLS / 进程配置。
- **部署文档更新**：README / DEPLOY.md / deploy/README.md 按平台补充一条命令安装部署说明，GitHub Release 正文同步更新。

## [2.5.3] - 2026-08-18

### 新增 — 跨平台一键部署

- **一键部署脚本**：新增 `deploy/deploy.sh`（Linux / macOS）与 `deploy/deploy.ps1`（Windows），一条命令完成「检测/安装 Docker → 配置镜像源 → 生成随机 `JWT_SECRET` → 构建启动 → 等待健康检查 → 输出访问地址」。
- **中国网络镜像源**：`--cn` / `-Cn` 参数自动切换 aliyun apk 源、npmmirror npm 源、docker 镜像加速。

### 修复 — 部署与版本声明

- **Node 版本声明收紧**：`engines.node` 改为 `>=20 <24`，明确禁止 Node 24（better-sqlite3 11.x 不兼容导致 `Statement::~Statement()` 崩溃）。
- **Docker 一体化部署**：`docker-compose.yml` 默认使用根 Dockerfile（web + nginx + API 单容器），Caddy 反代到 `dustnote:80`。
- **镜像源参数化**：Dockerfile 新增 `APK_MIRROR` / `NPM_REGISTRY` 构建参数，`--cn` 下自动注入国内源。

## [2.5.1] - 2026-08-13

### 修复 — 跨端环境差异导致的加密功能缺失（恢复码页不显示/崩溃）

对「无 WebCrypto / 无 btoa-atob / 无 TextEncoder / kdfParams 不完整」等环境假设进行全端审查与加固，恢复码展示流程在三端（web / mobile / miniprogram）实测通过。

#### 小程序（P1）

- **无 WebCrypto 环境加密修复**：基础库不提供 `crypto.subtle` / `getRandomValues` / `btoa` / `atob`，首次搭建生成恢复码时全部加密操作失败。修复：新增 `crypto-polyfill`（`wx.getUserCryptoManager().getRandomValues` 安全随机池 + shared 注入同步取用），shared 层补纯 JS 回退（PBKDF2/HMAC/AES-GCM 经 @noble），`mode-select` 能力检测放行 weapp。
- **kdfParams 缺失修复**：`LocalAuthBlob.kdfParams` 记录 `algorithm`（argon2id/pbkdf2）与 `iterations`，避免解锁时误用 Argon2id 崩溃（`p should be 1 <= p < 2^24`）。

#### Shared / 跨端（P1）

- **TextEncoder/TextDecoder 惰性化**：此前模块顶层 `new TextEncoder()`，缺该全局对象的运行时在 import 阶段整体崩溃。改为首次使用实例化 + 缺失时清晰报错。
- **randomBytes 兜底**：平台注入随机源失败时尝试 noble 兜底，并保留「随机池未就绪」原始错误便于定位。
- **kdfParams 补全**：mobile `buildLocalAuthBlobForMasterKey`、server auth 路由两处构造点补齐 `algorithm`/`iterations`。

#### 部署（P2）

- **服务器完整版部署**：API-only 容器无 web 前端导致「输入密码后不跳恢复码页」。改用根 Dockerfile（web+nginx+API 一体），web:8091 / api:8090，浏览器端到端实测恢复码流程通过。构建环境修复：apk 阿里云镜像、npm npmmirror 源、docker 镜像源切换、构建容器 DNS 域名钉死。

## [2.4.4] - 2026-08-05

### 修复 — 首席架构师 SOP 零故障加固（服务端一致性 + 跨端健壮性 + 安全纵深）

以四步 SOP（需求差异分析 → 深度代码扫描 → 静默修复 → 自动化验证闭环）对全端代码再次地毯式排查，修复 20+ 处真实问题，覆盖 server / web / mobile / miniprogram / desktop 全栈。

#### 服务端（P1/P2）

- **增量同步失效修复（P1）**：`server_updated_at` 此前在所有写路径（PATCH/DELETE/restore）都不更新，`GET /notes?since=` 增量同步恒拉不到变更。修复：三条写路径均显式 `strftime('%Y-%m-%dT%H:%M:%fZ','now')` 更新，与 version 同步递增。
- **回收站提前清理修复（P1）**：`deleted_at` 历史混用 `datetime('now')`（空格分隔）与 ISO 格式，SQL 字符串比较导致「同日时空格 < 'T'」的字节序偏差，删除满 29 天即被永久清理（最多提前 ~24h）。修复：`trash-cleanup` 改用 `julianday()` 解析比较，两种格式均正确；软删除统一写 ISO。
- **JWT_SECRET 弱占位绕过修复（P1）**：`.env.example` 占位值 `change-me-to-a-32-char-random-string`（长度 36 ≥ 32）可绕过生产环境强校验，导致以公开密钥签名任意 token。修复：加入 `KNOWN_WEAK_DEFAULTS` + 弱模式正则（change-me/your-secret/random-string 等）双重拒绝，`.env.example` 占位改为空值并注明生成方式。
- **锁定计数丢失更新修复（P2）**：auth unlock/recover、分享密码校验的「读→await verifyPassword→写」模式存在并发丢失更新（可绕过锁定阈值）。修复：新增 `recordFailureAtomic`，单条 UPDATE 原子完成「+1 计数 + 达阈值置锁」。
- **deletedAt 空串绕过保留期修复（P2）**：`deletedAt:""` 会恒小于 cutoff 被立即永久删除。修复：ISO-8601 格式校验，非法值 400。
- **WebSocket token 泄漏修复（P2）**：access token 从 URL query 迁移到 `Sec-WebSocket-Protocol` 子协议，避免进入 nginx/Caddy access log（升级握手不经 pino-http 脱敏）。
- **纵深防御补齐（P2/P3）**：auth 公开路由 deviceId/platform 头校验；`touchDevice` UPDATE 补 user_id；`DELETE /note-tags` 校验 tag 归属；文件夹删除包事务；`/export/notes/:id` UUID 校验；ciphertext/content 长度上限；`since` 游标格式校验；update-manifest channel 头校验；错误处理器保留 400/413 语义；health 不回传内部错误；jwt.ts 改走 pino 日志；setup 不再泄漏 zod schema。

#### Web 端（P1/P2）

- **笔记历史对话框修复（P1）**：`fetchVersions`/`selectVersion` 改用 `apiBase()` 绝对路径（桌面端 webview origin 为 `tauri://localhost`，相对路径命中资源服务器），并加 JSON content-type 校验与请求竞态防护。
- **宽限期免密解锁假解锁修复（P1）**：联机模式 `graceUnlock()` 恢复 masterKey 但 accessToken 已被 lock() 清空 → 所有 API 401 假解锁。修复：联机模式宽限恢复时走 `/auth/refresh` 重新取 token，失败回退密码解锁。
- **分享页异源部署修复（P2）**：PublicShareView 硬编码同源 `/api/v1`，改为从 mode-store 读 serverUrl。
- **切笔记丢数据修复（P2）**：autoSave 防抖窗口（800ms）内切笔记，cleanup 仅清定时器导致未保存输入被新笔记覆盖丢失。修复：render 期 ref 检测切笔记，cleanup 立即补存。
- **日志脱敏失效修复（P2）**：diagnostics.ts 正则带锚点匹配不到 `accessToken/masterKey` 等组合键名，且 console 输出原始 ctx。修复：包含匹配 + 递归脱敏 + 输出脱敏后值。
- **其他（P3）**：WS 广播防抖合并；空回收站改顺序删除；离线队列 5xx 指数退避；MigrationWizard 模式/URL 校验；分享有效期输入校验；crypto 非安全上下文回退；语言 key 常量统一。

#### Mobile / Miniprogram / Desktop（P1/P2）

- **单机模式锁屏后无法解锁修复（P1）**：mobile `lock()` 清空内存 `localAuthBlob` 后，`unlockStandalone`/`recoverStandalone` 直接判空抛「未初始化」，必须杀进程重启。修复：从持久化层兜底重新加载 blob。
- **移动端导入备份后导航中断修复（P2）**：`navigation.reset('Unlock')` 在单机模式无此路由。修复：按 appMode 选择 `StandaloneUnlock`/`Unlock`。
- **小程序 H5 分享链接修复（P2）**：硬编码 `http://localhost:10086` 指向访客本机。修复：用 `window.location.origin` 拼同源链接。
- **版本号硬编码统一（P2）**：mobile api/use-update-check/SettingsScreen、miniprogram auth 内嵌 `2.4.0/2.4.3` 漂移导致「检查更新」恒误报新版本（版本倒挂）。修复：全端统一 2.4.4。
- **其他（P3）**：mobile ErrorBoundary 生产隐藏堆栈；解锁页空密码校验（避免浪费失败配额）；NoteEditScreen 卸载前 flush 未保存内容；mobile local-repo version 单调递增（与 miniprogram 一致）；resolveBaseUrl 尾部斜杠处理；desktop 删除残留 `greet` 调试命令。

#### 版本号同步

全端版本号同步至 2.4.4（package.json ×7、tauri.conf.json、Cargo.toml/Cargo.lock、Android versionCode 22/versionName、server env/update-manifest、mobile/miniprogram 源码内嵌 APP_VERSION、release.yml、smoke-test.sh、sw.js、.env.example、docs/installation-guide.md）。

## [2.4.0] - 2026-08-04

### 新增 — 全端安装/卸载/部署流程规范化 + 品牌统一

按各平台「安装、卸载、部署流程目标」对全端分发能力进行系统性补齐，统一项目品牌标识，并新增 Web PWA 与 Windows MSI 安装包。

#### Web 端 PWA（新增）

- **manifest.json + Service Worker**：Web 端正式支持 PWA 安装。`index.html` 链接 manifest 并在 HTTPS 环境注册 `sw.js`。
- **离线能力**：SW 缓存策略为静态资源 stale-while-revalidate、API/导航 network-first，断网下仍可访问已缓存笔记。
- **安装入口**：新增 `use-pwa-install.ts` hook 监听 `beforeinstallprompt`，设置对话框增加「📲 安装为桌面应用」按钮；已安装状态显示「✓ 已安装为独立应用」。

#### Windows MSI 安装包（新增）

- **默认 Program Files**：`release.yml` 新增独立 vpk pack 步骤生成 PerMachine MSI（`--msi --instLocation PerMachine`），默认安装到 `Program Files\DustNote`。vpk 内置 WiX 5，CI 无需单独安装。
- **自定义安装路径**：MSI 交互 UI 可修改目录；静默部署通过 `msiexec /i X.msi /qn VELOPACK_INSTALLDIR="<DIR>"` 指定。
- **不阻断发布**：MSI 步骤 `continue-on-error: true`，WiX/MSI 生成失败时一键 Setup.exe（PerUser，无需管理员）仍正常发布，二者共用同一 `Update.exe` 自动更新通道。
- **静默部署**：`msiexec /i DustNote.msi /qn`（安装）/ `msiexec /x DustNote.msi /qn`（卸载），支持 `VELOPACK_INSTALLDIR` 与 `/L*v` 日志。

#### Linux 桌面集成（新增）

- **.desktop 文件 + 安装/卸载脚本**：新增 `desktop/linux/dustnote.desktop`、`install.sh`、`uninstall.sh`，支持用户级（`~/.local/share`，无需 sudo）与系统级（`/usr/share`，需 sudo）两种集成方式。
- **release.yml 桌面集成包**：create-release 作业打包 `DustNote_<ver>_linux-desktop-integration.tar.gz`（.desktop + 图标 + 脚本），不依赖 Linux 二进制构建是否成功。

#### 品牌统一（新增）

- **全端统一 logo / 软件图标**：以「尘心笔记.webp」为源，通过 `scripts/generate-icons.py` 生成全平台图标（Desktop Tauri icon.png/ico/icns、Android ic_launcher、Web favicon/apple-touch-icon、Miniprogram logo）。
- **UI logo 替换**：Web（7 文件含 App.tsx、Sidebar）、Mobile（6 文件含 UnlockScreen、App.tsx）、Miniprogram（5 页面）将 emoji 🌿 统一替换为图片元素；新增 `images.d.ts` 类型声明。

#### Android 权限最小化

- **移除未使用的 RECEIVE_BOOT_COMPLETED 权限**：项目无对应 BroadcastReceiver，声明违反最小权限原则。现有权限（INTERNET / ACCESS_NETWORK_STATE / USE_BIOMETRIC / USE_FINGERPRINT / READ_EXTERNAL_STORAGE(maxSdkVersion=32)）均有实际用途。

#### 部署文档

- **新增 [docs/installation-guide.md](./docs/installation-guide.md)**：覆盖 Windows（MSI/Setup.exe/便携版）、Linux（AppImage + 桌面集成）、macOS、Android、Web（PWA）全平台安装、卸载、静默部署、自动更新、数据存储位置与卸载后清理。

### 涉及文件

- `web/public/manifest.json`（新）、`web/public/sw.js`（新）、`web/index.html`、`web/src/lib/use-pwa-install.ts`（新）、`web/src/components/SettingsDialog.tsx`
- `desktop/linux/dustnote.desktop`（新）、`desktop/linux/install.sh`（新）、`desktop/linux/uninstall.sh`（新）
- `.github/workflows/release.yml` — vpk pack 拆分 Setup.exe + MSI、create-release 增加 .msi 与 linux-desktop-integration 资产、发布说明
- `mobile/android/app/src/main/AndroidManifest.xml` — 移除 RECEIVE_BOOT_COMPLETED
- `scripts/generate-icons.py` 与全端图标资源、UI logo 替换（63 文件）
- `docs/installation-guide.md`（新）
- 全端版本号同步至 2.4.0（package.json ×7、tauri.conf.json、Cargo.toml、Android versionCode 18/versionName、server env/update-manifest、mobile/miniprogram 源码内嵌 APP_VERSION、release.yml、smoke-test.sh、sw.js）

## [2.3.8] - 2026-08-01

### 修复 — 首席架构师 SOP 零故障加固（跨端健壮性 + 安全 + 日志脱敏）

延续 v2.3.7 的四步 SOP，本轮聚焦跨端代码健壮性、安全纵深与日志脱敏的补强。修复客户端与服务端共 17 个文件，覆盖 Web / Desktop / Mobile / Miniprogram / Server 全栈。

#### 客户端健壮性（P1）

- **小程序单机模式重定向死循环修复（P1）**：standalone-setup / standalone-unlock / standalone-recover 三个页面此前直接调用 shared 层 `setupLocalAuth` / `unlockLocalAuth` / `recoverLocalAuth`，仅写存储 + 发事件，**未更新 auth store 的 `authState`**。页面跳回首页时，index 页读取 `authState` 仍为 `needs_unlock`，触发重定向回 unlock 页 → 死循环。修复：三页改为调用 auth store 的 `setupStandalone` / `unlockStandalone` / `recoverStandalone` action，由 store 统一负责持久化 blob + 缓存 masterKey + 更新 `authState='unlocked'`。
- **小程序单机模式 KDF 参数修复（P1）**：小程序 WebCrypto 不支持 Argon2id，单机模式鉴权应使用 PBKDF2（`KDF_PARAMS_MOBILE`）。此前部分路径未传入移动端 KDF 参数，导致解锁失败。修复：`setupStandalone` / `unlockStandalone` / `recoverStandalone` 全部显式传入 `KDF_PARAMS_MOBILE`。
- **小程序 lock() 清理持久化 token（P1）**：lock() 此前未清除持久化的 access token，锁定后重启仍可能绕过解锁。修复：lock() 调用 `clearPersistedToken()`。
- **移动端自动保存死循环修复（P1）**：NoteEditScreen 的 useEffect 将 `save` 函数放入依赖数组，每次 note 更新都重建 save → 重新触发 effect → 死循环。修复：用 `useRef` 持有最新 save 函数，effect 依赖仅保留 `title` / `content`。
- **Web 键盘快捷键 Shift/Alt 修饰键修复（P1）**：`use-keyboard-shortcuts.ts` 此前只处理 Ctrl/Meta，导致 Ctrl+Shift+N（快速捕获）无法触发。修复：补全 Shift / Alt 修饰键识别。
- **Web NoteHistoryDialog Tauri origin 修复（P1）**：桌面端 `location.host` 为 `tauri.localhost`，相对路径 API 请求异常。修复：使用 `apiBase()` 构造绝对路径。
- **Web sync-ws URL 修复（P1）**：桌面端 WebSocket URL 使用 `location.host` 导致连接失败。修复：从 mode-store 读取 `serverUrl` 构造绝对 URL。
- **Web store.ts lock 清理 token（P1）**：lock() 清空 `accessToken` 防止锁定后请求继续带 token。

#### 服务端安全纵深（P1/P2）

- **进程级优雅关闭（P1）**：`index.ts` 新增 `uncaughtException` / `unhandledRejection` 处理器，触发 `shutdown()` 优雅关闭（含 shutdown guard 防重复），避免异常时数据损坏。
- **WebSocket DoS 防护（P1）**：`sync-ws.ts` 新增 `maxPayload`（64KB）、频道白名单校验（`ALLOWED_CHANNELS`）、单用户连接数限制（5）、消息速率限制（10/s）。
- **日志 URL 敏感参数脱敏（P2）**：`app.ts` 新增 `redactSensitiveUrl()`，对 URL query 中的 `password` / `token` / `access_token` / `refresh_token` / `secret` / `key` / `auth` 参数值替换为 `[REDACTED]`。
- **404 路径泄漏修复（P2）**：404 响应不再回显完整请求路径，改为通用提示。
- **WebSocket 连接限流（P2）**：新增按 IP 的 WS 连接速率限制。
- **GDPR 数据可携带性补齐（P0）**：`account.ts` 用户数据导出补齐 v2 加密列（`pw_salt` / `rc_salt` / `wrapped_master_key_pw` / `wrapped_master_key_rc`），确保导出后新实例可解密。
- **分享吊销事务化（P1）**：`shares.ts` 吊销操作包裹事务 + 审计日志。
- **笔记历史/版本端点 LIMIT（P2）**：`notes.ts` 历史与版本查询补 `LIMIT` 防 DoS。

### 涉及文件

- `miniprogram/src/state/auth.ts` — KDF_PARAMS_MOBILE + lock 清理 token
- `miniprogram/src/pages/standalone-setup/index.tsx` — 改用 auth store action
- `miniprogram/src/pages/standalone-unlock/index.tsx` — 改用 auth store action
- `miniprogram/src/pages/standalone-recover/index.tsx` — 改用 auth store action
- `mobile/src/screens/NoteEditScreen.tsx` — 自动保存 useRef 修复
- `web/src/lib/use-keyboard-shortcuts.ts` — Shift/Alt 修饰键
- `web/src/components/NoteHistoryDialog.tsx` — apiBase() 绝对路径
- `web/src/lib/sync-ws.ts` — serverUrl 构造 WS URL
- `web/src/lib/store.ts` — lock 清理 token
- `web/src/lib/io-client.ts` / `web/src/lib/remote-repo.ts` — 配套调整
- `server/src/index.ts` — 进程级优雅关闭
- `server/src/app.ts` — URL 脱敏 + 404 修复 + WS 限流
- `server/src/services/sync-ws.ts` — WS DoS 防护
- `server/src/routes/account.ts` — GDPR 导出补齐
- `server/src/routes/shares.ts` — 吊销事务化
- `server/src/routes/notes.ts` — LIMIT 防 DoS
- `server/src/middleware/version-check.ts` / `server/src/routes/auth.ts` / `server/src/routes/devices.ts` — 配套调整
- 全端版本号同步至 2.3.8（package.json ×7、tauri.conf.json、Cargo.toml、Android versionName、server env/update-manifest、mobile/miniprogram 源码内嵌 APP_VERSION、release.yml、smoke-test.sh）

## [2.3.7] - 2026-08-01

### 修复 — 首席架构师 SOP 零故障加固（服务端安全 + 设备吊销核心漏洞）

以四步 SOP（需求差异分析 → 深度代码扫描 → 静默修复 → 自动化验证闭环）对全端代码进行地毯式排查。经逐行核实源码（修正扫描 Agent 关于 IDOR 的误报——notes/tags/folders/shares/templates/preferences 路由全程 `WHERE user_id = ?`，越权访问复核通过），确认真实可修复缺口全部集中在服务端，共修复 8 项。

#### 安全红线（P0/P1）

- **设备吊销失效核心漏洞修复（P1）**：`devices.refresh_token_hash` 列此前**从不被写入**，导致设备吊销（`DELETE /devices/:id` 清空 `refresh_token_hash`）形同空操作——被吊销设备的 refresh token 仍能正常续签 access token。修复：`issueSession` 签发 refresh token 时写入其 SHA-256 哈希；`/auth/refresh` 改为恒定时间校验传入 token 哈希与库中存储值一致，并轮换更新哈希。吊销（清空哈希）后 refresh 立即失效。
- **JWT_SECRET 生产环境强制校验（P0）**：`server/src/env.ts` 此前对未设置 JWT_SECRET 静默回退开发默认值，生产环境若忘记配置即可被离线伪造任意 token。新增启动期校验：`NODE_ENV=production` 时，使用开发默认值或长度 < 32 直接拒绝启动。测试与开发环境不受影响。
- **/account/export 单独限流（P1）**：全量导出是重 IO 操作，此前无独立限流。新增按用户维度的限流（5 分钟最多 3 次，允许失败重试与多设备，同时阻止脚本化拉取）。

#### 数据可携带性（P0）

- **导出补齐 note_versions + note_tags（P0）**：`GET /account/export` 此前遗漏笔记历史版本表与笔记-标签关联表，导出后客户端无法重建笔记历史与多对多标签关系。补齐两表导出（`note_tags` 无 user_id 列，通过 JOIN notes 限定到当前用户）。

#### 纵深防御与细节（P2/P3）

- **countUserData 表名白名单（P2）**：`server/src/routes/account.ts` 表名拼接改为编译期常量集合 + `Set.has` 二次校验，杜绝 SQL 注入风险（虽原值来自常量已安全，但显式白名单更规范）。
- **logger 脱敏扩展（P2）**：`server/src/logger.ts` pino redact 路径补齐 `refresh_token_hash` / `masterKey` / `master_salt` / `pw_salt` / `rc_salt` / `auth_hash` / `recovery_hash` / `recovery_salt` / `password_hash` / `wrapped_master_key` / `shareKey` / `wrapped_share_key` / `secret` 及其通配形式。
- **export 显式列替代 SELECT \*（P3）**：folders/tags/preferences 导出改为显式列，避免未来新增内部字段时意外泄漏。

#### 细枝末梢核实结论（已确认无问题）

- **越权访问（IDOR）**：所有用户态表查询均带 `WHERE user_id = ?`（notes/folders/tags/shares/templates/preferences/devices/account），复核通过。
- **事务一致性**：notes PATCH 历史快照+清理+主表更新、notes restore、account delete/export、auth setup 均包裹 `db.transaction()`。
- **乐观锁**：notes PATCH / restore 校验 version 防并发覆盖。
- **入参校验**：所有路由均 zod 校验，无 `z.any()`；SQL 全部参数化。
- **速率限制**：全局 600/min、auth 20/15min、公开分享 60/min、export 3/5min。
- **CORS `!origin` 放行**：经分析为**有意设计**——微信小程序 `wx.request` 不发送 Origin 头，生产环境禁用会阻断小程序端。保留并已由现有注释说明（审计该项建议对本应用多端客户端不适用）。

### 涉及文件

- `server/src/env.ts` — JWT_SECRET 生产强制校验 + 版本号 2.3.7
- `server/src/auth/jwt.ts` — 新增 `hashRefreshToken` / `safeEqualHash`
- `server/src/routes/auth.ts` — issueSession 写入 refresh 哈希 + /auth/refresh 校验轮换
- `server/src/routes/account.ts` — countUserData 白名单 + export 补 note_versions/note_tags + 显式列
- `server/src/logger.ts` — 脱敏路径扩展
- `server/src/app.ts` — /account/export 限流
- 全端版本号同步至 2.3.7（package.json ×7、tauri.conf.json、Cargo.toml、Android versionCode 16→17 / versionName 2.3.5→2.3.7、server env/update-manifest、mobile/miniprogram 源码内嵌 APP_VERSION、release.yml）

## [2.3.6] - 2026-07-31

### 修复 — 跨平台三端 Bug 修复（安卓功能补全 + Windows 弹窗/菜单/更新 + 小程序白屏）

- **安卓端功能补全**：文件夹创建/删除/回收站操作迁移到 `createRepository` 工厂；标签编辑 UI（chips + 输入框 + 添加按钮）并加载/保存 tags；`NotesListScreen` 增加 `useFocusEffect` 修复标题修改后列表不刷新；`emptyTrash` 改为 `for...of` 顺序删除避免请求风暴；`use-update-check.ts` 实现 10s 超时 + `SettingsScreen` "检查更新"入口。
- **Windows 桌面端**：收藏/置顶图标点击无反应修复（`updateNote` 乐观更新补 `isPinned`/`isFavorite`）；检查更新超时卡死修复（updater 10s `Promise.race`）；编辑菜单英文改中文；原生 `confirm()`/`alert()` 替换为 `ConfirmDialog` + `toast.error()`。
- **微信小程序**：`app.tsx` 注册 `Taro.onError`/`onUnhandledRejection`/`onPageNotFound` 全局错误兜底修复白屏；`getApi()` 在 serverUrl 未配置时显式抛错；`app.config.ts` 主包 8 页 + 6 分包 + `preloadRule`；`networkTimeout` 配置。
- **桌面端恢复码流程修复**：`setup`/`setupStandalone`/`recoverStandalone` 不再自动设 `authState='unlocked'`，新增 `confirmSetupComplete()` 由用户确认已保存恢复码后再切 unlocked，避免恢复码界面被提前卸载。
- **加密修复**：`shared/src/crypto.ts` HMAC-SHA256 移动端改用 `createHmac`（react-native-quick-crypto JSI），web/小程序回退 `subtle.sign`，处理 `react-native-buffer` 的 `byteOffset`。
- **Android 平板适配**：`values-sw600dp`/`values-sw720dp` 尺寸资源 + `useResponsiveLayout` Hook。

### 涉及文件

- `mobile/src/screens/*.tsx`、`mobile/src/state/auth.ts`、`mobile/src/lib/use-update-check.ts`
- `web/src/components/{AboutDialog,SharesManager}.tsx`、`web/src/lib/i18n.ts`、`web/src/lib/use-keyboard-shortcuts.ts`
- `desktop/src-tauri/src/lib.rs`、`desktop/src-tauri/tauri.conf.json`
- `miniprogram/src/app.tsx`、`miniprogram/src/app.config.ts`、`miniprogram/src/state/auth.ts`
- `shared/src/crypto.ts`

## [2.3.5] - 2026-07-31

### 修复 — 安卓启动崩溃 "Cannot read property 'useRef' of null"（P0 根因修复）

v2.3.4 发布后用户仍反馈安卓启动即崩溃。经 CI 日志取证确认：v2.3.3/v2.3.4 的修复（polyfill require 化 + extraNodeModules 映射 + CI 条件符号链接）**均未触及根因**——双 React 物理实例依然存在。

#### 根因分析

pnpm `node-linker=hoisted` 布局下存在两份不同的 React 物理副本：

1. **根 `node_modules/react`**：pnpm hoisted 的物理目录（react-native 等原生模块经 hierarchical lookup 解析到此）
2. **`mobile/node_modules/react`**：pnpm 自动创建的 junction，指向 `.pnpm/react@18.2.0/node_modules/react`（pnpm virtual store 副本，App 代码经 `nodeModulesPaths` 优先解析到此）

两份副本虽版本相同（18.2.0），但物理路径不同 → Metro bundle 内出现两份 `ReactSharedInternals` 实例 → 组件用 A 实例创建、渲染器用 B 实例调度 → hook dispatcher 为 null → `useRef`/`useState` 等 hook 调用抛 "Cannot read property 'useRef' of null"。

**为什么之前的修复无效**：

- `extraNodeModules: { react: ... }` 仅在默认解析失败时作为 fallback 触发；当 `mobile/node_modules/react` 已存在（pnpm junction）时，Metro 直接命中本地副本，extraNodeModules 根本不执行
- CI `release.yml` 的 `if [ ! -e "mobile/node_modules/react" ]` 守卫——pnpm install 已创建 junction，守卫条件为假，符号链接步骤被跳过，pnpm store 副本残留
- v2.3.4 CI 构建日志确认：symlink 步骤的 `if` 条件未通过，react 链接未创建 → APK 内双 React 实例 → 崩溃

#### 修复方案（三层防御）

1. **`mobile/metro.config.js` — resolveRequest 显式拦截（核心修复）**
   在 resolver 入口添加自定义 `resolveRequest`，拦截所有 `react` 及 `react/*`（含 JSX transform 产生的 `react/jsx-runtime`、`react/jsx-dev-runtime`）导入，强制经 `require.resolve` 解析到 workspace root 的同一份实例。无论物理布局如何（junction 存在与否），均保证 bundle 内单一 React 实例。非 react 模块委托内置解析器（`context.resolveRequest`，非递归）。

2. **`.github/workflows/release.yml` — 强制重建 react 符号链接**
   移除 `[ ! -e ]` 守卫，改为 `rm -f` 先删除 pnpm 创建的 junction，再 `ln -s` 指向 root 的同一份 react。确保 CI 产物中 mobile 与 root 的 react 指向同一物理目录。

3. **本地 stale junction 修复**
   删除 `mobile/node_modules/react` 指向 pnpm store 的旧 junction，重建为指向 `node_modules/react`（root hoisted 副本），本地开发环境同样保证单一实例。

#### ErrorBoundary 增强

- 新增"显示详情"开关：可展开查看完整错误栈 + 组件栈（之前仅显示 4 行 error.message），便于无 adb 环境就地排查
- 新增"退出应用"按钮（`BackHandler.exitApp`）：重新加载无效时的兜底退出
- "复制日志"改为"输出日志"并明确提示通过 `adb logcat | grep DustNote` 查看（项目未链接 `@react-native-clipboard/clipboard`，无法真正写入剪贴板）

### 涉及文件

- `mobile/metro.config.js` — 新增 resolveRequest 强制 react 单实例解析
- `.github/workflows/release.yml` — 强制重建 react 符号链接 + fallback 版本号 v2.3.5
- `mobile/src/components/ErrorBoundary.tsx` — 显示详情/退出应用/输出日志增强
- 全端版本号同步至 2.3.5（Android versionCode 16）

## [2.3.4] - 2026-07-31

### 修复 — 全端产物审计与加固

以资深 QA + DevOps 视角对安卓、Windows 桌面、Web、iOS（静态）各端构建产物进行全面审计，修复潜在崩溃风险与配置缺陷，新增 Android 平板适配。

#### 安卓端

- **缺失 proguard-rules.pro 文件**（P1 潜在构建失败）：`build.gradle` 在 `release` buildType 中引用了 `proguardFiles ... "proguard-rules.pro"`，但源码树中该文件不存在。当前 `minifyEnabled=false` 不影响构建，若未来启用代码缩减/R8 会导致 `FileNotFoundException`。新建完整的 keep 规则文件，覆盖 React Native 核心（bridge/uimanager/fabric/turbomodule/soloader）、Hermes 引擎、JSI native 方法、所有 autolinked 第三方模块（keychain/biometrics/safe-area/fs/quick-crypto/gesture-handler/reanimated/screens/svg/navigation）、Parcelable CREATOR、Enum 方法、泛型签名。
- **平板适配缺失**（P2 体验缺陷）：无 `values-sw600dp` / `values-sw720dp` 资源目录，也无 JS 层响应式布局。新建 `values-sw600dp/dimens.xml`（7" 平板）和 `values-sw720dp/dimens.xml`（10"+ 平板）提供原生组件尺寸；新建 `useResponsiveLayout.ts` Hook 检测屏幕宽度并提供适配参数（isTablet / maxContentWidth / cardPadding / fontSize / useSplitView）；集成到 `NotesListScreen.tsx`（平板上限制内容宽度居中显示、增大间距与字号）。

#### Windows / 桌面端

- **托盘图标 unwrap() panic 风险**（P0 潜在崩溃）：`lib.rs` 第 291 行 `app.default_window_icon().unwrap().clone()` 在窗口图标缺失（配置异常或资源加载失败）时会 panic 导致应用启动崩溃。改为条件赋值模式：图标存在则 `.icon(icon.clone())`，不存在则打印警告并跳过，托盘使用系统默认图标仍可正常工作。

#### iOS 端

- 确认无 iOS 项目目录（仅 Tauri 代码中有 `#[cfg(target_os = "ios")]` 占位 stub）。iOS 暂不支持，无需修复，列入后续计划。

#### 共性问题

- **无调试代码残留**：全项目 `console.log` 仅存在于 `diagnostics.ts` 诊断工具（按日志级别路由，非调试残留）；Rust 代码仅剩 `.expect()` on `.run()`（Tauri 标准模式，无法优雅恢复）。
- **依赖与缓存**：pnpm hoisted node-linker 配置正确；`.npmrc`、`pnpm-workspace.yaml`、`.gitignore` 配置完整。
- **配置文件**：`AndroidManifest.xml` 权限声明齐全（INTERNET / ACCESS_NETWORK_STATE / USE_BIOMETRIC / USE_FINGERPRINT / READ_EXTERNAL_STORAGE maxSdkVersion=32 / RECEIVE_BOOT_COMPLETED）；`networkSecurityConfig` 正确限制明文流量至 localhost + 10.0.2.2；`usesCleartextTraffic=true` 为 API 23 向后兼容保留（networkSecurityConfig 在 API 24+ 覆盖此值）。

### 涉及文件

- `mobile/android/app/proguard-rules.pro` — 新建 ProGuard keep 规则
- `mobile/android/app/src/main/res/values-sw600dp/dimens.xml` — 新建 7" 平板尺寸
- `mobile/android/app/src/main/res/values-sw720dp/dimens.xml` — 新建 10" 平板尺寸
- `mobile/src/lib/useResponsiveLayout.ts` — 新建响应式布局 Hook
- `mobile/src/screens/NotesListScreen.tsx` — 集成平板适配
- `desktop/src-tauri/src/lib.rs` — 修复 unwrap() panic 风险
- 全端版本号同步至 2.3.4（Android versionCode 15）

## [2.3.3] - 2026-07-31

### 修复 — v2.3.2 用户反馈问题批量修复

针对 v2.3.2 发布后用户反馈的 7 项问题进行逐一排查与修复。本次重点解决安卓端 React 实例冲突导致的启动崩溃、桌面端锁定/置顶/收藏按钮无响应、原生 alert/confirm 弹窗阻塞 UI 等关键体验问题。

#### 安卓端

- **安卓启动崩溃 "Cannot read property 'useRef' of null"**（P0）：`mobile/polyfill.js` 中 `import { install } from 'react-native-quick-crypto'` 为静态 import，ES module 会在所有后续 import（含 React）之前执行；当 quick-crypto 的 JSI 绑定缺失或 CMake 未编译时，模块加载异常冒泡到 index.js，导致 React 本身加载失败 → `useRef` 等 hook 为 null。改为 `require()` + 双层 try/catch（外层捕获模块加载错误，内层捕获 install 错误），确保即使 crypto 完全不可用 App 也能启动。同时 `metro.config.js` 显式映射 `react` 到 workspace root 的同一份实例，避免 pnpm hoisted 布局下不同原生模块解析到不同 React 副本。CI `release.yml` 新增 react 符号链接步骤，确保 `mobile/node_modules/react` 优先于其他原生模块链接。

#### 桌面端 / Web

- **无法锁定，点击没反应**（P0）：`App.tsx` 中存在一个自动 grace unlock useEffect，`lock()` 后 authState 变为 `needs_unlock` 时立即自动调用 `graceUnlock()` 恢复 unlocked 状态，导致 lock 按钮看起来"点了没反应"。移除该自动 effect，改为在 `UnlockScreen` / `StandaloneUnlockScreen` 中提供手动"⚡ 继续使用（免密）"按钮，宽限期内用户可主动选择免密恢复。
- **编辑选项列表中文模式还是英文**（P1）：`store.ts loadAll()` 从 SQLite 加载偏好后只更新 `preferences.language` 状态，未调用 `i18n.changeLanguage()` 让运行时 i18n 实例同步切换。补全 `i18n.changeLanguage()` 调用，同时写入 `dustnote_language` localStorage key 保证刷新后一致。
- **关于信息弹窗卡住无法关闭**（P0）：`App.tsx about()` 使用原生 `alert()`，Tauri webview 中 alert 会阻塞主线程导致界面卡死、无法关闭。新建 `AboutDialog.tsx` 组件，提供样式化 modal（支持 Esc / 点击遮罩关闭），替换原生 alert。
- **删除弹窗样式优化**（P1）：`Editor.tsx` 和 `Sidebar.tsx` 使用原生 `confirm()`，样式与主题不一致且在桌面端可能阻塞。新建 `ConfirmDialog.tsx` 组件（支持 danger/default 两种 variant、Esc/遮罩关闭），替换所有 `confirm()` 调用：单条删除、永久删除、批量删除、批量永久删除、清空回收站。
- **置顶/收藏图标点击没反应**（P1）：`Editor.tsx` 中 pin/favorite 按钮的 `onClick` 直接调用 `updateNote()`（返回 Promise）但未用 `void` 标记，React 事件处理器中的 floating Promise 在严格模式下可能被吞掉。补 `void` 前缀确保 Promise 正常执行。
- **检查更新操作超时（10000ms）界面卡住**（P1）：`SettingsDialog.tsx` 打开时自动调用 `checkForUpdates()` 网络请求，国内访问 GitHub Releases 慢/不稳时最多卡顿 10s。改为打开时仅检查本地磁盘的 `getPendingUpdate()`（毫秒级），网络检查改为用户主动点击"🔍 检查更新"按钮触发，所有 Tauri IPC 调用均带 `withTimeout` 超时保护（5s/10s/600s/15s 分级）。

### 涉及文件

- `mobile/polyfill.js` — 静态 import 改 require + 双层 try/catch
- `mobile/metro.config.js` — 显式映射 react 到 workspace root 实例
- `.github/workflows/release.yml` — CI 新增 react 符号链接 + fallback 版本号更新至 v2.3.3
- `web/src/App.tsx` — 移除自动 grace unlock effect + 接入 AboutDialog
- `web/src/components/AboutDialog.tsx` — 新建样式化关于弹窗
- `web/src/components/ConfirmDialog.tsx` — 新建样式化确认弹窗
- `web/src/components/Editor.tsx` — pin/favorite onClick 补 void + 删除改用 ConfirmDialog
- `web/src/components/Sidebar.tsx` — 批量删除/清空回收站/单条永久删除改用 ConfirmDialog
- `web/src/components/SettingsDialog.tsx` — 移除自动网络检查更新 + 全部 IPC 加超时保护
- `web/src/lib/store.ts` — loadAll 同步 i18n.changeLanguage
- `web/src/lib/i18n.ts` — 新增 locked_retry 翻译 key

## [2.3.2] - 2026-07-30

### 修复 — v2.3.1 用户反馈问题批量修复

针对 v2.3.1 发布后用户反馈的 11 项问题进行逐一排查与修复，并同步扫描全项目类似细节错误。

#### 安卓端

- **安卓启动闪退**（P0）：`mobile/polyfill.js` 中 `react-native-quick-crypto` 的 `install()` 未包裹 try/catch，部分设备/架构下 install 抛异常导致应用启动即白屏崩溃。补 try/catch 后即使 crypto 不可用也能启动并展示 ErrorBoundary。

#### 桌面端 / Web

- **初始设置不显示恢复码**（P0）：`store.ts` 的 `setup()` / `setupStandalone()` 在返回 recoveryCode 前就设置 `authState: 'unlocked'`，导致 App.tsx 立即切换到主界面、SetupScreen 被卸载、恢复码永远不显示。移除 setup 中的 `authState: 'unlocked'` 设置，改为 reload 后由 checkStatus 自然过渡到 needs_unlock。
- **笔记无法解锁**（P0）：`lock()` 清空 masterKey 后未将 authState 切回 `'needs_unlock'`，导致用户卡在主界面但笔记无法解密。补充 `authState: 'needs_unlock'`，并在 App.tsx 新增宽限期免密解锁自动检查（authState 变为 needs_unlock 时自动尝试 graceUnlock）。
- **分享界面关闭无响应 + JSON 解析错误**（P0）：`SharesManager.tsx` 和 `Editor.tsx ShareDialog` 使用相对路径 `/api/v1/shares`，Tauri webview 会请求资源服务器返回 HTML 导致 "Unexpected token '<'" 错误。改用 mode-store 的 serverUrl 拼接绝对地址。底部"关闭"从纯文本改为可点击 button。
- **检查更新超时 + 卡顿**（P1）：`use-update-check.ts` 无超时保护，服务端不可达时无限等待导致 UI 卡顿。新增 10s AbortController 超时，并从 mode-store 获取 apiBase 拼接绝对地址。单机模式（无服务器）下跳过 web 更新检查，由 Velopack 负责桌面端更新。
- **新建文件夹无确定按钮**（P1）：`Sidebar.tsx` 新建文件夹输入框只有 Enter/Esc 键支持，无视觉确认按钮。补充 ✓ 确认按钮和 ✕ 取消按钮。
- **笔记移动逻辑错误**（P1）：`Sidebar.tsx` 批量移动使用 `prompt()` 要求用户输入文件夹 ID（用户不知道 ID，也不支持输入文件夹名称）。改为弹出文件夹选择对话框，列出所有现有文件夹供选择。
- **右键操作不支持**（P1）：`main.tsx` 和 `lib.rs` 全局拦截 contextmenu 事件，导致 input/textarea/contenteditable 中无法使用右键菜单（剪切/复制/粘贴/全选）。改为选择性拦截：仅在非编辑元素上 preventDefault。
- **编辑选项列表 i18n 英文**（P1）：`store.ts setPreferences()` 修改语言时只调用 `i18n.changeLanguage()` 但不更新 `dustnote_language` localStorage key，导致刷新后语言回退。补全 localStorage 持久化，并在 store 创建后同步 i18n 初始语言。
- **环境迁移多余关闭按钮**（P2）：`MigrationWizard.tsx` 底部有一个冗余的关闭按钮，与模态框自带关闭功能重复。移除冗余按钮。
- **自动更新版本回退**（P1）：`release.yml` 中 RELEASE_TAG 和 VPK_VERSION 的 fallback 值过期（v2.2.0 / v2.3.0），更新为 v2.3.2。

### 全项目类似错误扫描

- 扫描所有 `fetch('/api/v1/...')` 相对路径调用 — 已全部修复（SharesManager + Editor ShareDialog）
- 扫描所有 `prompt()` 滥用 — Editor.tsx 的 saveAsTemplate prompt 为合理的文本输入用途，保留
- 扫描所有 contextmenu blanket prevention — 已全部改为选择性拦截

## [2.3.1] - 2026-07-30

### 修复 — 生产级零故障加固（首席架构师 SOP 扫描）

本次以「零故障生产级系统」为目标，对服务端事务一致性、并发竞态、数据可携带性、纵深防御进行地毯式扫描与静默修复。typecheck + lint 全绿，196 项测试通过（shared 57 + server 71 + web 68）。全端版本号同步至 2.3.1（含 7 个 package.json、tauri.conf.json、Cargo.toml、Android versionCode 11→12 / versionName、server env / update-manifest、mobile & miniprogram 源码内嵌 APP_VERSION）。

#### 逻辑健壮性 — 事务回滚

- **notes PATCH 缺事务**（P1）：历史快照插入 + 旧版本清理 + 主表更新改为单事务原子执行，避免「快照已写但笔记未更新」或「版本被清理但快照未插入」的不一致。见 [server/src/routes/notes.ts](./server/src/routes/notes.ts)
- **notes restore 缺事务**（P1）：当前密文快照 + 历史密文覆盖改为事务原子化，避免恢复过程中断导致数据不一致
- **shares create 缺事务**（P1）：分享写入 + 审计日志原子化，避免审计缺失或分享残留

#### 逻辑健壮性 — 并发锁机制

- **auth setup 竞态**（P1）：`loadUser()` 检查与用户写入移入同一事务，消除两个并发 setup 请求双双通过检查、双双插入的竞态。见 [server/src/routes/auth.ts](./server/src/routes/auth.ts)
- **flushQueue 重入**（P1）：离线队列重放加模块级 `flushingRef` 守卫，串行化 online 事件 + 用户手动同步触发的并发重放，避免 peek 到同一批 op 重复执行导致笔记重复创建 / 版本冲突。见 [web/src/lib/store.ts](./web/src/lib/store.ts)
- **编辑器并发保存**（P1）：autoSave 防抖与 Ctrl+S 立即保存加 `savingInFlight` 守卫，避免并发写同一笔记触发服务端 409 版本冲突丢失更新。见 [web/src/components/Editor.tsx](./web/src/components/Editor.tsx)

#### 安全红线 — 数据可携带性

- **account/export 漏导出笔记密文**（P1）：原查询只导出笔记元数据，与 GDPR Article 20「数据可携带权」及文档承诺矛盾。修复后补全 `ciphertext / key_version / folder_id / server_updated_at`，并新增 `shares`、`templates` 导出，实现完整数据迁移。见 [server/src/routes/account.ts](./server/src/routes/account.ts)
- **account/export 误导出凭据哈希**（P2）：原 `SELECT *` 会把 `users.password_hash / master_salt / recovery_hash / recovery_salt` 与 `devices.refresh_token_hash` 一并导出。这些服务端凭据校验产物对迁移无价值（换服务器后重设密码即重新生成），却会在导出文件泄漏时构成离线爆破面。改为显式列：仅保留 `wrapped_master_key`（迁移后用主密码重新解开笔记的唯一凭证）等迁移必需字段，剔除全部哈希/盐。

#### 安全红线 — 纵深防御

- **devices UPDATE 缺 user_id**（P2）：吊销设备 UPDATE 语句补 `AND user_id = ?`，即便上层 SELECT 之外发生并发变更，也不会误改他用户设备。见 [server/src/routes/devices.ts](./server/src/routes/devices.ts)

#### 扫描结论（已确认无问题项）

- 加密参数：Argon2id m=64MB/t=3/p=4 与文档一致；AES-GCM-256 + AAD 绑定；masterKey 零化；常量时间比较 ✓
- 入参校验：所有路由均 zod 校验；SQL 全部参数化 ✓
- 越权访问：notes/folders/tags/shares/devices/account 均校验 `user_id` 归属 ✓
- 速率限制：全局 600/min、auth 20/15min、公开分享 60/min ✓
- 日志脱敏：无 password/token/masterKey 泄漏；错误响应生产环境脱敏 ✓
- 乐观锁：笔记更新 / 恢复均校验 version 防并发覆盖 ✓

## [2.3.0] - 2026-07-30

### 新增 — 懒人化体验 & 异常自我修复

本次发布以「极客用户 & 效率专家」视角，聚焦提升日常使用爽感、降低个人项目维护成本。所有建议已逐一实现并通过 typecheck / lint / 68 项测试验证。

#### 1. 懒人化体验

- **命令面板 Ctrl+K**（A-7）：[web/src/components/CommandPalette.tsx](./web/src/components/CommandPalette.tsx) 模糊搜索 + 键盘导航，一键触达新建/锁定/主题/模式等命令
- **Quick Capture 快速捕获**（S-3）：`Ctrl+Shift+N` 唤起极简浮层，灵感即写即存，不干扰当前编辑
- **编辑器拖拽 / 粘贴图片**（S-2）：[web/src/lib/image-paste.ts](./web/src/lib/image-paste.ts) canvas 压缩（长边 1600px、JPEG 0.82、透明 PNG 保留）内联为 data URL，sanitize-html 已放行
- **语音输入**（B-8）：[web/src/components/VoiceInputButton.tsx](./web/src/components/VoiceInputButton.tsx) 基于 Web Speech API，实时听写插入光标处
- **剪贴板 / URL 模板**（B-9）：编辑器 📎 按钮读取剪贴板，URL 自动转 Markdown 链接；新增 `tpl-bookmark` 书签预设模板
- **桌面端免密解锁宽限期**（S-1）：[web/src/lib/grace-unlock.ts](./web/src/lib/grace-unlock.ts) 锁定后 30 分钟内可一键恢复（仅桌面端、仅内存、可关闭）

#### 2. 数据主权与迁移

- **环境迁移向导**（A-6）：[web/src/components/MigrationWizard.tsx](./web/src/components/MigrationWizard.tsx) 导出/导入 `dustnote-env.json`（主题、模式、服务器地址），换电脑/重装一键恢复
- **每日静默自动备份**（S-4）：[web/src/lib/auto-backup.ts](./web/src/lib/auto-backup.ts) 滚动保留最近 N 份客户端数据快照
- **服务端 SQLite 自动备份**（P0-3）：[server/src/scripts/backup.ts](./server/src/scripts/backup.ts) 在线 backup + 滚动清理（`BACKUP_DIR` / `BACKUP_RETENTION` 环境变量配置）

#### 3. 异常自我修复

- **离线队列指数退避重试**（P0-4）：[web/src/lib/offline-queue.ts](./web/src/lib/offline-queue.ts) `MAX_RETRIES=8`，`delay=min(30s, 1s·2^attempt)+jitter`，网络故障自动重放
- **客户端诊断日志**（P0-2）：[web/src/lib/diagnostics.ts](./web/src/lib/diagnostics.ts) 环形缓冲 + 脱敏 + 一键导出，个人项目无外部监控也能取证
- **Web ErrorBoundary**（P1-3）：[web/src/components/AppErrorBoundary.tsx](./web/src/components/AppErrorBoundary.tsx) 捕获渲染异常，展示用户错误码 + 诊断导出，杜绝白屏
- **IndexedDB 容量监控 + 清理**（P0-1）：[web/src/components/DiagnosticsPanel.tsx](./web/src/components/DiagnosticsPanel.tsx) 存储用量进度条、阈值警告、一键清理离线队列/日志/旧备份

#### 4. 轻量化与防坑

- **CI bundle 体积监控**（P1-2）：[.github/workflows/ci.yml](./.github/workflows/ci.yml) 构建后检查 `web/dist` 体积，超 5MB 告警
- **Docker arm64 多架构**（P2-1）：CI 支持 `linux/amd64,linux/arm64`，可部署树莓派等 ARM 设备
- **.gitattributes 消除 CRLF**（P1-1）：统一 LF 行尾，Windows 本地 format:check 与 Linux CI 一致
- **quick-crypto 体积标注**（P2-2）：[mobile/README.md](./mobile/README.md) 记录原生依赖体积取舍（8–12MB vs Argon2id 200ms 性能）

### 移动端

- 生物识别解锁 UI（A-5）：[mobile/src/screens/StandaloneUnlockScreen.tsx](./mobile/src/screens/StandaloneUnlockScreen.tsx) 已对接 keychain 缓存 masterKey，指纹/面容一键解锁

## [2.2.0] - 2026-07-30

### 新增 — 生产就绪度补强（GDPR + 设备管理 + 安全加固）

本次发布聚焦"可上线生产产品"视角，补齐合规、安全、运维三类缺口。详见 [docs/production-readiness-audit.md](./docs/archive/production-readiness-audit.md)。

#### 1. GDPR 合规

- **账户删除（Article 17 被遗忘权）**：[server/src/routes/account.ts](./server/src/routes/account.ts) 实现 `DELETE /api/v1/account`，事务级联删除用户全部数据（users / devices / notes / note_versions / folders / tags / note_tags / shares / preferences / templates），audit_log 保留以符合合规审计要求
- **数据导出（Article 20 数据可携带权）**：`GET /api/v1/account/export` 导出账户全部元数据 + 密文笔记，支持客户端解密后迁移

#### 2. 设备管理

- [server/src/routes/devices.ts](./server/src/routes/devices.ts) 新增三端点：
  - `GET /api/v1/devices` — 列出当前用户所有登录设备
  - `DELETE /api/v1/devices/:id` — 吊销指定设备（清空 refresh_token_hash）
  - `DELETE /api/v1/devices` — 登出其他设备（一键吊销除当前外全部）
- 路由挂载于 [server/src/app.ts](./server/src/app.ts)，复用 authMiddleware

#### 3. Nginx 生产加固

- [deploy/nginx.conf](./deploy/nginx.conf) 新增：
  - HSTS（max-age=63072000; includeSubDomains; preload）
  - 严格 CSP（default-src 'self'; object-src 'none'; frame-ancestors 'none'）
  - X-Frame-Options: DENY
  - Permissions-Policy（camera/microphone/geolocation 全禁）
  - API 速率限制（20r/s + burst 30）
  - TLS 1.3 only + 现代密码套件

#### 4. i18n 补齐

- [web/src/components/ForceUpdateOverlay.tsx](./web/src/components/ForceUpdateOverlay.tsx) 硬编码中文改用 `useTranslation`
- [web/src/lib/i18n.ts](./web/src/lib/i18n.ts) 新增 `force_update_title` / `force_update_hint` / `banner_subtitle` / `common.loading` 中英双语
- i18n 校验脚本通过：284 keys 全部已定义

#### 5. 审计报告

- 新增 [docs/production-readiness-audit.md](./docs/archive/production-readiness-audit.md)：按 production-checklist 7 维度全面评估，标注代码层就绪度 80%、基础设施就绪度 40%，列出 v2.2.1+ 改进路线

### 修复

- **i18n 检查脚本绕过**：移除 i18n.ts 中行内 `//` 注释（check-i18n.mjs 不跳过注释会导致 key 误判缺失）

### 版本同步

- 全部 package.json / Cargo.toml / tauri.conf.json / build.gradle / env / release.yml / docker-compose / .env.example 同步至 2.2.0
- Android versionCode 9→10
- server/src/env.ts 默认版本号 2.1.1 → 2.2.0
- docker-compose.yml fallback 版本号 2.0.1 → 2.2.0

### 已知缺口（v2.2.1+ 跟进）

- 设备管理 / 账户删除的前端 UI 尚未对接（API 已就绪）
- mobile / miniprogram 端功能未对齐 web（搜索 / 分享创建 / 导入导出 / 历史 / 模板）
- SBOM / Dependabot / CodeQL 未集成
- Lighthouse 性能基线未建立
- Playwright E2E 测试未集成

## [2.1.3] - 2026-07-30

### 修复 — Android

- **react-native-quick-crypto 0.7+ 导入路径变更**：移除 `/auto` 子路径，改用 `import { install } from 'react-native-quick-crypto'; install()`，需独立 side-effect 文件先于 App 加载（ES module imports hoisting）
- **Gradle 签名配置健壮性**：`build.gradle` 改用 `.length() > 0` 校验 keystore 路径 + `signingConfigs.findByName('release')` 安全查找，避免空字符串注入导致 `file("")` 异常

## [2.1.2] - 2026-07-29

### 修复 — Android

- 修复 release keystore 解码与 gradle 环境变量注入流程

## [2.1.1] - 2026-07-29

### 修复

#### 安全加固

- **JWT 非对称签名**：服务端 JWT 从 HS256 对称密钥迁移到 EdDSA / Ed25519 非对称签名，降低密钥泄露风险；保留双算法向后兼容（[server/src/auth/jwt.ts](./server/src/auth/jwt.ts)）
- **E2EE 端到端加密分享**：分享内容以 AES-256-GCM 加密上传，shareKey 由 masterKey 包装，仅持密钥链接可本地解密（[server/src/routes/shares.ts](./server/src/routes/shares.ts)、[web/src/components/SharesManager.tsx](./web/src/components/SharesManager.tsx)）
- **分享密码 POST Body 传输**：分享密码从查询字符串改为 POST body，避免 URL 泄露（[server/src/routes/shares.ts](./server/src/routes/shares.ts)）
- **分享失败锁定**：单分享连续失败 6 次后锁定 15 分钟，防暴力破解
- **AES-GCM AAD 绑定**：加密上下文绑定 AAD，防跨上下文重放
- **密钥使用后清零**：敏感密钥用后立即 zeroize
- **XSS 防护**：新增 sanitize-html 白名单净化，HTML 预览与分享渲染均经 DOMParser 过滤（[web/src/lib/sanitize-html.ts](./web/src/lib/sanitize-html.ts)）

#### 移动端增强

- **i18n 国际化**：移动端接入 react-i18next，支持中英双语 + AsyncStorage 持久化（[mobile/src/lib/i18n.ts](./mobile/src/lib/i18n.ts)）
- **笔记模板**：编辑页新增模板选择入口
- **版本历史**：编辑页新增历史版本查看与恢复入口

#### Web 质量

- **密码强度计**：实时评估密码强度（长度/字符类型/弱口令黑名单）
- **Toast 通知**：统一用户操作反馈
- **无障碍**：分享管理对话框增加 ARIA 语义、焦点陷阱、Esc 关闭
- **移动端响应式**：侧边栏适配窄屏

#### 构建 / 类型修复

- **jest-dom 类型声明**：补充 `toBeInTheDocument` / `toHaveAttribute` 匹配器编译期类型，修复 `tsc -b --noEmit`（[web/src/test/jest-dom.d.ts](./web/src/test/jest-dom.d.ts)）
- **Tauri 防截屏方法名**：`set_protected` → `set_content_protected`（Tauri 2.11 实际 API），修复 cargo check（[desktop/src-tauri/src/lib.rs](./desktop/src-tauri/src/lib.rs)）
- **Tauri 权限名**：`core:window:allow-set-protected` → `core:window:allow-set-content-protected`（[desktop/src-tauri/capabilities/default.json](./desktop/src-tauri/capabilities/default.json)）
- **Android 签名证书**：生成 RSA 2048 / 10000 天有效期 release keystore，写入 build.gradle 签名配置 + CI Secrets 解码流程（[docs/android-signing.md](./docs/android-signing.md)）

### 测试

- shared: 57 tests（+8 wrapKey/unwrapKey、AAD、zeroize）
- server: 71 tests（+10 EdDSA JWT、E2EE shares）
- web: 67 tests（+19 SharesManager、NoteHistoryDialog 组件测试）
- desktop: cargo check 通过

### 版本同步

全部 package.json / Cargo.toml / tauri.conf.json / build.gradle / env / release.yml / update-manifest 同步至 2.1.1

## [2.1.0] - 2026-07-29

### 新增 — P1 功能补齐（8 项）

v2.1.0 落实 production-readiness.md 中全部 8 项代码层 P1 任务，让产品达到「可日常使用」的完整度。

#### 1. i18n 国际化框架接入

- [web/src/lib/i18n.ts](./web/src/lib/i18n.ts)：基于 react-i18next 的中英双语框架，覆盖 auth/sidebar/editor/settings/mode_select/import_export/public_share/admin/cheatsheet/history/templates 命名空间
- 语言切换持久化到 localStorage，设置页提供中英切换

#### 2. 键盘快捷键 Cheatsheet（F1 唤起）

- [web/src/components/Cheatsheet.tsx](./web/src/components/Cheatsheet.tsx)：F1 全局唤起快捷键速查面板
- 覆盖新建/保存/搜索/侧边栏/设置/锁定等快捷键

#### 3. 错误监控接入（Sentry）

- [web/src/lib/sentry.ts](./web/src/lib/sentry.ts)：客户端 Sentry 初始化（DSN 可选）
- [server/src/sentry.ts](./server/src/sentry.ts)：服务端 Sentry 集成，适配 @sentry/node v10 的 `setupExpressErrorHandler` API
- 未配置 DSN 时为 no-op，不影响运行

#### 4. 移动端生物识别解锁

- [mobile/src/screens/StandaloneUnlockScreen.tsx](./mobile/src/screens/StandaloneUnlockScreen.tsx)：单机模式生物识别解锁
- 使用 react-native-keychain 缓存 masterKey，指纹/Face ID 解锁免输密码
- Keychain 不可用时降级为密码输入；MIUI 等设备 `canImplyAuthentication` 异常时 1.5s 超时保护

#### 5. 笔记历史版本管理

- [server/src/migrations.ts](./server/src/migrations.ts) id=9：note_versions 表迁移
- [server/src/routes/notes.ts](./server/src/routes/notes.ts)：历史版本 API（GET 列表 / GET 详情 / POST 恢复）
- [web/src/components/NoteHistoryDialog.tsx](./web/src/components/NoteHistoryDialog.tsx)：历史版本对话框（版本列表 + 预览 + 恢复）
- [shared/src/types.ts](./shared/src/types.ts)：NoteVersionMeta / NoteVersion 类型
- 服务端只存密文，解密预览在客户端完成

#### 6. 模板系统

- [server/src/migrations.ts](./server/src/migrations.ts) id=10：templates 表迁移 + 6 个预设模板 seed（空白/日记/会议/待办/阅读/项目）
- [server/src/routes/templates.ts](./server/src/routes/templates.ts)：模板 CRUD API（预设明文 + 自定义 E2EE 加密）
- [shared/src/templates.ts](./shared/src/templates.ts)：bundled 预设模板（单机模式可用）+ `fillTemplatePlaceholders` 占位符替换
- [web/src/components/TemplatePicker.tsx](./web/src/components/TemplatePicker.tsx)：模板选择对话框
- [web/src/components/Sidebar.tsx](./web/src/components/Sidebar.tsx)：侧栏新增「📋」模板按钮
- [web/src/components/Editor.tsx](./web/src/components/Editor.tsx)：编辑器新增「📋」存为模板按钮
- 预设模板：全用户共享，明文 Markdown；自定义模板：用户私有，masterKey 加密存储

#### 7. 全文搜索 v2（内存倒排索引）

- [web/src/lib/search.ts](./web/src/lib/search.ts)：SearchIndex 类（内存倒排索引 + Intl.Segmenter 中文分词 + 字段权重排序）
- [web/src/components/Sidebar.tsx](./web/src/components/Sidebar.tsx)：搜索改为索引查询，标题命中权重 > 标签 > 正文
- 搜索结果高亮：`highlightMatches` 函数将匹配 token 用 `<mark>` 包裹（XSS 安全）
- 增量更新：笔记变更时单条 reindex，无需全量重建
- [web/src/lib/search.test.ts](./web/src/lib/search.test.ts)：17 个测试用例覆盖分词/索引/搜索/高亮

#### 8. 桌面系统托盘 + 全局快捷键（v1.3 已交付，本次确认）

- [desktop/src-tauri/src/lib.rs](./desktop/src-tauri/src/lib.rs)：TrayIconBuilder + 全局快捷键 ⌘⇧M 唤起
- 单实例插件防止多窗口

### 修复

- **安卓端 ErrorBoundary 闪退**：SafeAreaView 必须在 SafeAreaProvider 内使用，ErrorBoundary 改用普通 View + paddingTop 手动留白
- **Windows 桌面右键菜单**：Rust eval + 前端 window/document 双重事件监听 + CSS user-select 三重防护，所有桌面环境禁用浏览器右键菜单
- **Tauri 2 编译错误**：WebviewWindow 无 init_script 方法，改用 `w.eval()` 注入 JS

### 安全

- v2 认证协议同步：masterKey 随机生成 + KEK 包装 + authKey 认证 + 10 位 Crockford Base32 恢复码
- E2EE 分享：shareKey 本地生成 + URL fragment 传递 + 服务端仅存密文
- XSS 防护：[web/src/lib/sanitize-html.ts](./web/src/lib/sanitize-html.ts) 白名单净化 + [deploy/nginx.conf](./deploy/nginx.conf) CSP 安全头
- 账号锁定：连续失败锁定 + IP 限流双重防护

### 版本号

- 全部 package.json / Cargo.toml / tauri.conf.json / env / Dockerfile / release.yml 同步至 2.1.0
- Android versionCode 5→6
- 数据库迁移版本 9→10

## [2.0.1] - 2026-07-27

### 修复 — 安卓端

- **闪退**：[MainActivity.kt](./mobile/android/app/src/main/java/com/dustnote/MainActivity.kt) `onCreate` 传 `null` 导致状态恢复崩溃 → 改传 `savedInstanceState`
- **应用名称**：[strings.xml](./mobile/android/app/src/main/res/values/strings.xml) `app_name` 为模板默认值 "Hello App Display Name" → "DustNote"
- **启动器图标**：adaptive icon foreground 错误引用 `@color`（颜色非合法 drawable）→ 新建 vector drawable（薄荷绿渐变 + 白色对勾，与 web/favicon 一致）；各密度 PNG 占位符重新生成
  - 新增 `ic_launcher_foreground.xml`、[ic_launcher_background.xml](./mobile/android/app/src/main/res/drawable/ic_launcher_background.xml)
- **版本号**：Android `versionCode` 1→2，`versionName` "0.1.0"→"2.0.1"

### 修复 — Windows 桌面端

- **多窗口**：注册 `tauri-plugin-single-instance` 插件，第二实例唤起已有窗口而非开新窗口
- **卡在加载界面**（v1.0 起存在的问题）：
  - [store.ts](./web/src/lib/store.ts) `api()` 工厂硬编码 `'/api/v1'` → 改读 mode-store `serverUrl`，桌面联机模式可达服务器
  - `checkStatus()` 联机模式无错误处理，服务器不可达时 `authState` 停留 `'unknown'` 卡死 → 加 try/catch，失败时设 `authState='error'`
  - [App.tsx](./web/src/App.tsx) 新增 `error` 状态界面：显示错误信息 + 重试 / 重新选择模式按钮

## [2.0.0] - 2026-07-26

### 重大变更 — 单机/联机双模式架构

DustNote v2.0.0 引入**单机/联机双模式架构**，让客户端在完全没有服务器的情况下也能独立运行。详见 `standalone-mode.md`（standalone-mode.md，早期设计稿未入库）。

#### 新增 — shared 层

- [shared/src/repository.ts](./shared/src/repository.ts)：DataRepository 接口契约（loadAll/createNote/updateNote/moveNote/deleteNote/permanentDeleteNote/emptyTrash/restoreNote/createFolder/deleteFolder/createTag/deleteTag/getPreferences/setPreferences/exportBackup/importBackup/clearBusinessData）
- [shared/src/local-auth.ts](./shared/src/local-auth.ts)：单机模式鉴权工具（setupLocalAuth/unlockLocalAuth/recoverLocalAuth）
- [shared/src/types.ts](./shared/src/types.ts)：新增 AppMode、NoteRow、Folder、Tag、Preferences、LocalAuthBlob、ModeState 类型
- **关键改进**：masterKey 随机生成（不从密码派生），双重包装（passwordWrappedMasterKey + wrappedMasterKey），recover 后 masterKey 保留（笔记密文无需重加密）

#### 新增 — Web 端

- [web/src/lib/mode-store.ts](./web/src/lib/mode-store.ts)：zustand 管理模式状态，持久化到 localStorage
- [web/src/lib/local-repo.ts](./web/src/lib/local-repo.ts)：IndexedDB 实现 DataRepository
- [web/src/lib/remote-repo.ts](./web/src/lib/remote-repo.ts)：封装 ApiClient 实现 DataRepository
- [web/src/lib/repository.ts](./web/src/lib/repository.ts)：工厂函数 createRepository
- [web/src/lib/local-auth-storage.ts](./web/src/lib/local-auth-storage.ts)：LocalAuthBlob + LocalLockoutState 持久化
- [web/src/components/ModeSelectDialog.tsx](./web/src/components/ModeSelectDialog.tsx)：首次启动选择 UI
- StandaloneSetupScreen / StandaloneUnlockScreen / StandaloneRecoverScreen

#### 新增 — Mobile 端

- [mobile/src/lib/mode-store.ts](./mobile/src/lib/mode-store.ts)：zustand + AsyncStorage 持久化
- [mobile/src/lib/local-repo.ts](./mobile/src/lib/local-repo.ts)：AsyncStorage 实现 DataRepository（项目未安装 MMKV，使用 AsyncStorage 替代）
- [mobile/src/lib/remote-repo.ts](./mobile/src/lib/remote-repo.ts)：封装 api 单例
- [mobile/src/lib/repository.ts](./mobile/src/lib/repository.ts)：工厂函数
- [mobile/src/lib/local-auth-storage.ts](./mobile/src/lib/local-auth-storage.ts)
- ModeSelectScreen / StandaloneSetupScreen / StandaloneUnlockScreen / StandaloneRecoverScreen

#### 新增 — Miniprogram 端

- 新增 4 个 lib 文件（mode-store、local-repo、remote-repo、local-auth-storage、repository）
- 新增 4 个页面（mode-select、standalone-setup、standalone-unlock、standalone-recover）
- 修改 [miniprogram/src/app.config.ts](./miniprogram/src/app.config.ts) 注册新页面

#### 修改 — Mobile 端

- [mobile/src/state/auth.ts](./mobile/src/state/auth.ts)：扩展支持双模式鉴权
- [mobile/src/screens/SettingsScreen.tsx](./mobile/src/screens/SettingsScreen.tsx)：实现导入/导出（基于 Repository.exportBackup/importBackup + RNFS + Share）、模式切换、版本号 2.0.0
- [mobile/src/api.ts](./mobile/src/api.ts)：**移除硬编码**，从 mode-store 动态读取 serverUrl
- [mobile/src/App.tsx](./mobile/src/App.tsx)：根据 mode 路由

#### 修改 — Web 端

- [web/src/lib/store.ts](./web/src/lib/store.ts)：支持双模式，添加 mode/repository/localAuthBlob/lockoutState 等
- [web/src/App.tsx](./web/src/App.tsx)：根据 mode 显示不同鉴权流程
- [web/src/lib/i18n.ts](./web/src/lib/i18n.ts)：添加 mode_select 和 settings.app_mode 翻译键
- [web/src/screens/PublicShareView.tsx](./web/src/screens/PublicShareView.tsx)：硬编码 '0.1.0' 改为 **APP_VERSION**

#### 修改 — Desktop 端

- [desktop/src-tauri/tauri.conf.json](./desktop/src-tauri/tauri.conf.json)、[Cargo.toml](./desktop/src-tauri/Cargo.toml)、[package.json](./desktop/package.json)：版本号 2.0.0
- Velopack 更新机制正常，GITHUB_REPO_URL = "https://github.com/Hermitweb/dustnote"

#### 修改 — Server 端

- [server/src/env.ts](./server/src/env.ts)：serverVersion/minClientVersion/recommendedClientVersion 默认 2.0.0
- [server/src/routes/health.ts](./server/src/routes/health.ts)：使用 config.serverVersion
- [server/src/services/update-manifest.ts](./server/src/services/update-manifest.ts)：miniprogram.version=2.0.0、minServerVersion=config.serverVersion
- [server/.env.example](./server/.env.example)、[.env.example](./.env.example)、[docker-compose.yml](./docker-compose.yml)、[deploy/README.md](./deploy/README.md)、[scripts/smoke-test.sh](./scripts/smoke-test.sh)：版本号同步

#### CI/Release 改造

- [.github/workflows/release.yml](./.github/workflows/release.yml) 改造：
  - 资产重命名（`DustNote-<Platform>-<Version>.<ext>`）
  - 三分区 Release body（客户端安装包/服务端部署/自动更新）
  - 新增 build-server-zip job
  - macOS/Linux 桌面构建 `continue-on-error: true`
  - create-release `if: always()`
  - iOS 构建跳过（硬件限制）
- 新增 [DEPLOY.md](./DEPLOY.md)：完整服务端部署文档（Docker Compose + 手动部署 + 反向代理 + HTTPS + 备份恢复 + 升级 + 故障排查）

### 文档

- 新增 `standalone-mode.md`（standalone-mode.md，早期设计稿未入库）（单机模式完整说明）
- 更新 `PRD.md`（PRD.md，早期设计稿未入库）：添加 v2.0.0 双模式需求章节
- 更新 `roadmap.md`（roadmap.md，早期设计稿未入库）：新增 M8 里程碑（v2.0.0 双模式架构）
- 更新 `tech-architecture.md`（tech-architecture.md，早期设计稿未入库）：添加数据访问层抽象、双模式架构、单机鉴权章节
- 更新 `data-flow.md`（data-flow.md，早期设计稿未入库）：添加单机模式数据流、模式切换数据迁移流程
- 更新 `update-strategy.md`（update-strategy.md，早期设计稿未入库）：添加 v2.0.0 资产命名约定、三分区 Release body、单机/联机更新策略
- 更新 `security.md`（security.md，早期设计稿未入库）：添加单机模式安全模型章节（威胁模型、masterKey 双重包装、客户端锁定、与联机模式差异对比）
- 更新 `production-readiness.md`（production-readiness.md，早期设计稿未入库）：版本号 v2.0.0、MMKV/AsyncStorage 选择说明、单机模式生产就绪检查项
- 更新 `v1.1-medium-low-priority.md`（v1.1-medium-low-priority.md，早期设计稿未入库）：标注全部任务完成状态
- 更新 `integrate-velopack.md`（integrate-velopack.md，早期设计稿未入库）：标注集成完成、添加 v2.0.0 Release 工作流改造说明
- 更新 [README.md](./README.md)：双模式介绍、快速开始（单机/联机）
- 更新 [docs/user-guide.md](./docs/user-guide.md)：模式选择、setup/unlock、CRUD、导入/导出、模式切换
- 更新 [docs/self-hosting.md](./docs/self-hosting.md)：链接到 DEPLOY.md
- 更新 [docs/compatibility-matrix.md](./docs/compatibility-matrix.md)：客户端 v2.0.0 ↔ 服务端 v2.0.0
- 更新 [docs/faq.md](./docs/faq.md)：单机数据丢失风险、模式切换注意事项、恢复码丢失

### 跳过项

| 跳过项                   | 原因                          | 影响                                       |
| ------------------------ | ----------------------------- | ------------------------------------------ |
| iOS 构建                 | 需 macOS + Xcode + Apple 签名 | iOS 无安装包；RN 代码已编写，未来可构建    |
| macOS 桌面 vpk pack 实测 | 需 macOS 硬件                 | release.yml 已有 `continue-on-error: true` |

### 安全改进

- masterKey 随机生成 + 双重包装（passwordWrappedMasterKey + wrappedMasterKey）
- recover 后 masterKey 保留，笔记密文无需重加密
- 单机模式客户端锁定（6 次失败锁 15 分钟）
- Argon2id 参数（m=64MB, t=3, p=4）与联机模式一致

## [0.1.0] - 2026-06-27

### 新增

- 项目骨架与产品开发文档
- PRD、技术架构、主题系统、导入导出、安全、研发路线图文档
- Web 端 Vite + React + Tailwind 启动模板
- Tauri 桌面端项目结构
- React Native 移动端项目结构
- Taro 小程序项目结构
- Node.js + Express + SQLite 后端项目结构
- 端到端加密密钥层级方案
- 6 主题 × 2 模式完整色板
- 实时同步（WebSocket）协议定义

### 文档

- `PRD.md`（PRD，早期设计稿未入库）
- `tech-architecture.md`（技术架构，早期设计稿未入库）
- `theme-system.md`（主题系统，早期设计稿未入库）
- `data-flow.md`（导入导出与分享，早期设计稿未入库）
- `security.md`（安全规范，早期设计稿未入库）
- `roadmap.md`（研发路线图，早期设计稿未入库）
- `production-readiness.md`（生产上线检查单，早期设计稿未入库）

[Unreleased]: https://github.com/Hermitweb/dustnote/compare/v2.2.0...HEAD
[2.2.0]: https://github.com/Hermitweb/dustnote/releases/tag/v2.2.0
[2.1.3]: https://github.com/Hermitweb/dustnote/releases/tag/v2.1.3
[2.1.2]: https://github.com/Hermitweb/dustnote/releases/tag/v2.1.2
[2.1.1]: https://github.com/Hermitweb/dustnote/releases/tag/v2.1.1
[2.1.0]: https://github.com/Hermitweb/dustnote/releases/tag/v2.1.0
[2.0.1]: https://github.com/Hermitweb/dustnote/releases/tag/v2.0.1
[2.0.0]: https://github.com/Hermitweb/dustnote/releases/tag/v2.0.0
[0.1.0]: https://github.com/Hermitweb/dustnote/releases/tag/v0.1.0
