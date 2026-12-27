# DustNote Android (React Native)

> 基于 React Native 0.74 + Android 的 DustNote 移动端

## 原生依赖体积说明（quick-crypto）

`react-native-quick-crypto` 提供 JSI 级 Web Crypto Polyfill（Argon2id / AES-GCM / HKDF），
是端到端加密在 RN 上的性能保障，但代价是原生体积：

- 原生库（librealm + OpenSSL 静态链接）约 **8–12 MB**（arm64-v8a 单 ABI）
- APK 体积因此比纯 JS 实现大约 10 MB；Hermes JS bundle 不受影响
- 取舍依据：Argon2id 在纯 JS 下需 3–8s（m=64MB），JSI 下 200–400ms，体验差距决定保留

**安装位置**：`mobile/polyfill.js` 必须在 `App.tsx` 之前导入（ES module 静态提升，
`install()` 必须先于组件加载执行）。0.7+ 已移除 `/auto` 子路径，使用：

```js
import { install } from 'react-native-quick-crypto';
install();
```

如需进一步缩减体积，可在 `android/app/build.gradle` 启用 `ndk.abiFilters=['arm64-v8a']`
仅打包 64 位（现代 Android 设备全覆盖）。

## 目录结构

```
mobile/
├── android/                    # Android 原生工程
│   ├── app/
│   │   ├── src/main/
│   │   │   ├── AndroidManifest.xml
│   │   │   ├── java/com/dustnote/
│   │   │   │   ├── MainActivity.kt
│   │   │   │   └── MainApplication.kt
│   │   │   └── res/
│   │   └── build.gradle
│   ├── build.gradle
│   ├── gradle.properties
│   └── settings.gradle
├── src/                        # React Native 应用代码
│   ├── App.tsx
│   ├── api.ts
│   ├── theme.ts
│   ├── state/
│   └── screens/
├── index.js                    # RN 注册入口
├── app.json                    # App 元信息
├── package.json
└── tsconfig.json
```

## 环境要求

- Node.js 18+
- JDK 17
- Android Studio Hedgehog | 2023.1.1+
- Android SDK 34
- Gradle 8.x
- React Native CLI 0.74

## 开发

```bash
# 安装依赖
pnpm install

# 启动 Metro bundler
pnpm start

# 构建并安装到 Android 模拟器/真机
pnpm android

# 构建 Release APK
pnpm build:android
# 产物：android/app/build/outputs/apk/release/app-release.apk

# 构建 AAB（Google Play）
pnpm build:aab
# 产物：android/app/build/outputs/bundle/release/app-release.aab
```

## 平台特性

| 特性       | 实现                                                                                    |
| ---------- | --------------------------------------------------------------------------------------- |
| 本地数据库 | react-native-sqlite-storage                                                             |
| 安全存储   | react-native-keychain（保存 wrappedMasterKey）                                          |
| 生物识别   | react-native-biometrics                                                                 |
| 文件系统   | react-native-fs（导入 .txt/.md）                                                        |
| 导航       | @react-navigation/native                                                                |
| 状态       | zustand                                                                                 |
| E2EE 加密  | 复用 @dustnote/shared（Argon2id + AES-256-GCM）                                         |
| 热更新     | 自研 JS OTA（验签 + 原生指纹门控 + 失败回滚），见 [说明](../docs/android-hot-update.md) |

## 后端 API

开发期使用 `adb reverse tcp:3210 tcp:3210` 将真机 localhost 转发到开发机：

```bash
adb reverse tcp:3210 tcp:3210
pnpm start          # 启动 Metro
# 在另一个终端
pnpm android        # 安装并启动 APP
```

生产环境：**不需要改代码**。移动端 baseUrl 是运行时解析的（`src/lib/mode-store.ts`）：
联机模式取用户在应用内「服务器地址」设置里填的 `serverUrl`；未配置时回退
`DEFAULT_BASE_URL`（`localhost:3210`，真机调试用 `adb reverse` 转发）。
本项目官方实例地址见 [docs/status.md](../docs/status.md)。

## 注意事项

- **签名**：v1.0 暂用 debug 签名；上架 Google Play 需生成 release 签名（v1.1 集成）
- **图标**：默认 `android/app/src/main/res/` 是占位说明，需准备 1024×1024 PNG 后用 `npx @react-native-community/cli` 生成
- **权限**：`AndroidManifest.xml` 默认申请网络权限和生物识别权限
