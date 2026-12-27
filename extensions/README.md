# extensions · 浏览器扩展

目前只有一个 **web-clipper**（网页剪藏）：在浏览器里提取正文，用主密码派生的
密钥做端到端加密，再存成笔记。**保存已可用**（SEC-R05 / roadmap R1 已落地）。

## 文件

| 文件                           | 职责                                                          |
| ------------------------------ | ------------------------------------------------------------- |
| `web-clipper/manifest.json`    | MV3 清单                                                      |
| `web-clipper/popup.html`       | 弹窗界面（服务器地址 + 主密码解锁 + 剪藏表单）                |
| `web-clipper/popup.js`         | 解锁编排、抓正文、调主栈 API                                  |
| `web-clipper/crypto.js`        | PBKDF2 / HKDF / AES-GCM 与信封打包（对齐 `@dustnote/shared`） |
| `web-clipper/clipper.test.mjs` | 加密原语固定向量测试（`node --test`）                         |
| `web-clipper/package.json`     | 仅 `{"type":"module"}`，让 `.js` 在 Node 侧按 ESM 加载        |
| `web-clipper/icons/`           | 由 `web/public/logo.png` 生成的 16/48/128 图标                |

## 密钥链路

扩展不保存主密码，只用它当场派生：

```
主密码 ──PBKDF2(pwSalt, 账号 kdfParams)──> ikm ──HKDF──> KEK / authKey
authKey ──POST /auth/unlock──> accessToken + wrappedMasterKey
KEK ──unwrap──> masterKey（仅内存）
masterKey + AAD(noteId||userId) ──AES-GCM──> ciphertext ──POST /notes
```

服务端自始至终拿不到主密码与 masterKey。KEK / authKey / masterKey 用后即
`zeroize`，弹窗关闭即失效。

## 三条边界

1. **权限按需申请**。不常驻 `<all_urls>`，只在解锁时申请用户填的服务器 origin。清单用
   `optional_host_permissions` 声明可申请的范围（`https://*/*` + 本地回环），并用
   `"permissions"` 权限启用 `chrome.permissions` API——少了这两项，`request()` 会直接失败。
2. **服务器只见密文**。扩展的 `crypto.js` 是 `shared/src/crypto.ts` 的等价移植，
   产物与四端客户端同格式（`{v:1,payload:{v,k,n,c,a}}`，AAD 绑定 `noteId||userId`）。
   等价性由 `client-core/src/clipper-parity.test.ts` 用随机输入与 `@dustnote/shared`
   实时交叉验证：扩展加密的信封能被客户端 `decryptNote` 解开，反之亦然。
3. **只走 https**。扩展里出现 `http://` 的目标会被拒（`localhost`/`127.0.0.1` 除外）。

## 使用

1. `chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选 `extensions/web-clipper`。
2. 打开弹窗，填服务器地址（https）与主密码 → **Unlock**。
3. 授权主机权限后，保存按钮变为可用；点 **Save to DustNote** 即写入加密笔记。
4. **Lock** 立即清除内存中的 masterKey；关闭弹窗也会清除。

## 限制（如实写明）

- **仅支持 PBKDF2 账号**。历史 Argon2id 账号会显式提示「暂不支持」——WebCrypto 没有
  Argon2id，静默换 KDF 只会得到不匹配的 authKey。
- **不支持开启了两步验证（TOTP）的账号**。解锁需要 6 位验证码，扩展没有输入入口；
  服务端会回 `totp_required`，扩展提示暂不支持。
- **Chrome API 部分未真机验证**：`storage` / `tabs` / `scripting` / `permissions`
  的运行时行为无法在本环境跑真机，只有密码学契约与 HTTP 链路被验证（见下）。

## 验证

- `pnpm test:extensions`：扩展加密原语固定向量（KDF / HKDF / AAD / 信封 / 拒绝路径）。
- `pnpm test`（client-core）：`clipper-parity.test.ts` 与 `@dustnote/shared` 逐字节比对。
- `pnpm verify`：扩展测试已接入全量门禁。
- HTTP 联调（2026-11-15）：本机起服务端，用扩展 `crypto.js` 走
  `setup → status → unlock → unwrap → encryptNote → POST /notes`，回读服务端密文
  再用 client-core `decryptNote` 解开，明文一致；错误 AAD 被拒。
