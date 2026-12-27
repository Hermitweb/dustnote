# Android 热更新（JS OTA）

> 适用范围：Android 客户端（React Native 0.74，Hermes，旧架构）。Web 端本来就随服务端发版生效；
> 桌面端走现有的应用内整包更新；小程序受平台审核约束，没有热更新。

DustNote Android 支持不重装 APK 更新 JS 代码：服务端在更新清单里挂一个签名的 JS 包，
设备启动时下载、验签、安装，重启后生效。原生代码（Kotlin、Manifest、带原生代码的依赖、RN 版本）
有变动时仍然要装新 APK——热更新只覆盖 JS 这一层，而界面上绝大多数改动都在这一层。

## 1. 先弄清三件事

**它更新什么、不更新什么。**

| 改动                                                 | 热更新能覆盖？                                         |
| ---------------------------------------------------- | ------------------------------------------------------ |
| `mobile/src`、`shared`、`client-core`                | 能                                                     |
| 纯 JS 的 npm 依赖（升级、新增）                      | 能                                                     |
| 新增/升级带原生代码的依赖、Kotlin、Manifest、RN 升级 | 不能，要装新 APK                                       |
| 新增图片资源（`require`/`import *.png`）             | 不能，图片在 APK 里；旧 APK 上该图渲染不出来（不会崩） |
| 替换已有图片的内容                                   | 不能，同上                                             |

「能不能」不是靠人记，是靠**原生指纹**机器判定，见第 3 节。

**第一次仍然要装新 APK。** 现有安装里没有热更新加载器。用户装上任何一个带热更新能力的版本之后，
后续纯 JS 的更新才走热更新。

**版本号会出现两个。** 热更新包有自己的版本号（包内 JS 的 `APP_VERSION`），APK 的 `versionName`
不会变。设备的更新检查用的是前者——所以要让一个装了热更新包的设备去装新 APK（原生变了），
得把服务端的「推荐版本 / 强制升级线」设到**高于热更新包版本**，否则设备会认为自己是最新版。

## 2. 全流程

```
CI 发版 ──► APK（内置：原生指纹 + 验签公钥）
        └─► dustnote-android.bundle + .bundle.json（Release 资产，已签名）

运维 ──► 两个文件放进服务器 /opt/dustnote-downloads/

设备启动 ──► GET /update-manifest ──► artifacts.android.bundle
         ──► 原生层下载 ──► sha256 ──► ECDSA 验签 ──► 安装为 pending
         ──► 提示「更新已就绪，重启后生效」
重启   ──► 加载 pending 包 ──► JS 挂载时调用 markReady() 转正
```

回滚有两条路，效果一样（设备下次启动退回内置包并提示重启）：

- 管理台「配置 → Android 热更新 → 停发」：清单里不再带 bundle，文件可以留在原地。
- 直接删掉 `/opt/dustnote-downloads/` 里的两个文件。

## 3. 安全模型

### 签名

- 算法：ECDSA P-256 / SHA-256（DER 编码）。选它而不是 Ed25519，是因为 Android 13 以下的系统
  JCA 没有 Ed25519，而 minSdk 是 23；P-256 全版本可用，不必为验签再引一个库。
- 公钥：`mobile/android/ota-public-key.hex`，构建时写进 APK（`BuildConfig.OTA_PUBLIC_KEY_HEX`）。
- 私钥：只存在于 GitHub Actions secret `ANDROID_OTA_PRIVATE_KEY`。服务器、Release 资产、仓库里都没有。
- 设备只加载验签通过的包。**服务器被攻破也签不出可加载的包**——这是整套方案的信任根。
- 构建脚本在签完之后会用仓库里的公钥自验一遍，私钥与公钥不是一对时直接失败。

### 原生指纹（runtimeVersion）

`mobile/scripts/ota-fingerprint.mjs` 对以下输入算 SHA-256，取前 16 位十六进制：

1. `mobile/android/**`（Kotlin、Manifest、gradle 配置、资源；排除构建产物与本机文件）
2. `react-native` 版本
3. 所有带 `android/` 目录的依赖及其已安装版本
4. `mobile/react-native.config.js`

APK 构建时算一次写进 `BuildConfig.OTA_RUNTIME_VERSION`，热更新包构建时再算一次写进 meta。
设备只安装两者相等的包。JS 是跟着某一版原生代码打的，原生变了还下发旧 JS 会启动即崩；
反过来，纯 JS 改动不改变指纹——那正是热更新要免装的部分。

为了让同一份提交在 Windows 开发机与 Linux CI 上算出同一个值，脚本做了三处归一化：
CRLF→LF、`versionCode`/`versionName` 换成占位符（发版 bump 版本号不是原生变动）、
gradle 发行包地址只保留版本号（CI 会把它换成官方源）。

### 服务端把关

`server/src/services/ota.ts` 在下发前检查包文件与 meta 的 hash 是否一致。只替换了一半
（或传输中断）时直接不下发，而不是让每台设备下载完才失败。meta 畸形、算法名不认识同样省略条目。

### 设备侧兜底

- **字节码校验**：安装前检查文件头（magic 与 Hermes 字节码版本，后者与 APK 内置包比对），
  不是本版本运行时能加载的字节码直接拒绝（`invalid_bundle`）。这种文件喂给 Hermes 是原生
  崩溃，应用层接不住——与其让用户连崩几次再回滚，不如装的时候就拦下。
- **启动失败自动回滚**：新包先处于 pending，每次冷启动尝试计数 +1；JS 根组件挂载后调用
  `markReady()` 才转正。连续 3 次启动都没能让 JS 跑起来，判定为坏包，删掉并回到内置包。
  字节码校验拦不住的坏包（比如头合法、内容损坏）靠这一条兜底。
- **磁盘校验**：每次启动对包文件重算 hash，被改坏/写坏就回退，不把坏字节喂给 Hermes。
- **APK 升级**：原生指纹与包记录的不一致（装了新 APK），旧包全部作废。
- **安装中途被杀**：先换文件再记状态。两者之间被杀时，状态里的旧 hash 与新文件对不上，
  下次启动识别出来并回退。
- **体积上限** 64 MB；只接受 http/https。

### 为什么允许明文 HTTP

自托管服务器不少是局域网裸 HTTP，不放行等于对它们关闭热更新。明文传输的风险由签名兜住：
中间人改一个字节，签名就对不上，设备不会加载。

## 4. 运维手册

### 首次配置（仓库维护者，只做一次）

```bash
# 1. 生成密钥对——目录放在仓库之外，私钥务必备份
node mobile/scripts/ota-build.mjs keygen --out-dir ~/.dustnote/android-ota

# 2. 公钥写进仓库（APK 据此验签）
cp ~/.dustnote/android-ota/android-ota-public-key.hex mobile/android/ota-public-key.hex

# 3. 私钥进 CI secret
gh secret set ANDROID_OTA_PRIVATE_KEY < ~/.dustnote/android-ota/android-ota-private-key.pem
```

私钥丢了就只能换一对钥匙并发新 APK（旧 APK 里是旧公钥，验不过新私钥签的包）。

### 本地联调

本地构建 debug APK 时用环境变量换上开发公钥，CI 不受影响：

```bash
export DUSTNOTE_OTA_PRIVATE_KEY_FILE=~/.dustnote/android-ota-dev/android-ota-private-key.pem
export DUSTNOTE_OTA_PUBLIC_KEY_HEX="$(cat ~/.dustnote/android-ota-dev/android-ota-public-key.hex)"
cd mobile/android && ./gradlew assembleDebug          # APK 内置开发公钥
cd ../.. && pnpm --filter @dustnote/mobile ota:build  # 用同一对钥匙签的包
```

debug 包可以用一条 adb 命令让应用走与正式路径相同的整条链路（解析清单 → 决策 → 原生下载 →
验签 → 安装 → 提示重启）。`update-manifest.json` 是一份完整的清单，`bundle.url` 指向本地静态文件：

```bash
adb shell am force-stop com.dustnote     # 已在运行时要先停掉，否则不会重新走 onCreate 读参数
adb shell am start -n com.dustnote/.MainActivity --es ota_debug_manifest http://10.0.2.2:8000/update-manifest.json
adb logcat -s DustNoteHotUpdate ReactNativeJS
```

正常的日志依次是：

```
installed ota bundle <hash> v<版本> (pending first launch)   下载、验签、安装完成，弹出「更新已就绪」
launching with PENDING ota bundle <hash> (attempt 1/3)       重启后，首次加载新包
ota bundle <hash> committed (JS booted)                      JS 跑起来了，转正
```

这个入口是否开启由原生判断（`BuildConfig.DEBUG`），**不看 `__DEV__`**：本项目的 debug 变体按
release 方式打 JS 包（见 `build.gradle` 的 `debuggableVariants`），debug 包里 `__DEV__` 同样是 false。

### 发布热更新

**随发版**（推荐）：`release.yml` 在构建 APK 的同一个任务里顺带产出并签名热更新包，
作为 Release 资产 `dustnote-android.bundle` 与 `dustnote-android.bundle.json` 上传。

**两次发版之间**（只改了 JS）：Actions → `Android OTA Bundle` → Run workflow，选分支，
产物在 workflow artifact `android-ota` 里。

两种方式拿到的两个文件都这样发布：

```bash
cp dustnote-android.bundle dustnote-android.bundle.json /opt/dustnote-downloads/
```

服务端每次请求都会重新 stat 文件，不用重启容器。发布后打开管理台「配置 → Android 热更新」
确认状态从「未就绪」变成显示包版本与原生指纹。

发之前想核对包是否合法、与哪个原生版本配对：

```bash
pnpm --filter @dustnote/mobile ota:verify            # 验签 + hash
node -p "require('./mobile/dist/ota/dustnote-android.bundle.json').runtimeVersion"
```

### 回滚

管理台「停发」即可，秒级生效（开关写在 `server_config`，不用重启）。设备下次启动退回内置包并提示重启。
只想确认某台设备的状况：

```bash
adb logcat -s DustNoteHotUpdate
adb shell run-as com.dustnote cat shared_prefs/dustnote_hot_update.xml   # debug 包
```

## 5. 排障

| 现象                                                               | 原因与处理                                                                                          |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| 管理台显示「未就绪」                                               | `/downloads/` 下缺文件，或 bundle 与 `.json` 的 hash 不一致（只替换了一半）。看容器日志             |
| 管理台正常，设备就是不更新                                         | 包的原生指纹与设备 APK 不一致：拿 `ota:verify` 输出的 `runtimeVersion` 对比 `adb logcat` 里的值     |
| 设备日志 `signature_invalid`                                       | 签名的私钥与 APK 内置公钥不是一对：发版时 `DUSTNOTE_OTA_PUBLIC_KEY_HEX` 被覆盖过？                  |
| 设备日志 `hash_mismatch`                                           | 下载不完整或被中间人改动；重试仍失败就查服务端文件                                                  |
| 设备日志 `invalid_bundle`                                          | 发布的不是 Hermes 字节码，或打包用的 hermesc 与 APK 不一致。只用 CI（或 `pnpm ota:build`）产出的包  |
| 设备日志 `launching with builtin bundle`                           | 加载器正常工作，选的是内置包——设备上没有（可用的）热更新包，不是故障                                |
| 设备日志 `pending bundle never reached markReady after 3 launches` | 上次下发的包启动即崩，已自动回滚到内置包。查这个包为什么起不来（多半是依赖了旧 APK 没有的原生模块） |
| 设备回到内置包并提示「已回退到内置版本」                           | 这是回滚生效，不是故障。若不是你发起的，检查是否有人关了开关或删了文件                              |
| 更新后设备提示要装 APK                                             | 清单里的推荐/强制版本高于热更新包版本，属于预期（原生有更新的发版）                                 |
| 用户反馈某张图不显示                                               | 这次热更新新增了图片资源，旧 APK 里没有；随下一个 APK 发版解决                                      |

## 6. 代码地图

| 位置                                                               | 作用                                                                       |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `mobile/android/app/src/main/java/com/dustnote/HotUpdateCore.kt`   | 状态机与安全校验，零 Android 依赖，JVM 单测覆盖                            |
| `mobile/android/app/src/main/java/com/dustnote/HotUpdateModule.kt` | 下载、重启、RN 桥接                                                        |
| `mobile/src/lib/hot-update.ts`                                     | JS 编排：查清单、决策、调原生、提示                                        |
| `mobile/scripts/ota-fingerprint.mjs`                               | 原生指纹（排除构建产物、本机文件、测试代码）                               |
| `mobile/scripts/ota-build.mjs`                                     | 打包 → Hermes → 签名 → meta；`verify` / `keygen` 子命令                    |
| `shared/src/update-check.ts`                                       | 清单契约：`artifacts.android.bundle`                                       |
| `server/src/services/ota.ts`                                       | 下发前的 hash/meta 一致性检查、运行期开关                                  |
| `server/src/routes/admin.ts`                                       | `GET/POST /admin/config/ota`                                               |
| `.github/workflows/release.yml`、`android-ota.yml`、`ci.yml`       | 发版顺带产出并校验包与 APK 指纹一致 / 按需产出 / JVM 单测随 debug 构建执行 |

相关测试：`HotUpdateCoreTest.kt`（JVM，CI 的 `build-android` 任务每次推送都跑）、`hot-update.test.ts`、`ota-fingerprint.test.ts`、
`ota-build.test.ts`（mobile）、`ota.test.ts`、`update-manifest.test.ts`、`admin.http.test.ts`（server）、
`update-check.test.ts`（shared）。
