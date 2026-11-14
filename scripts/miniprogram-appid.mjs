/**
 * 小程序 AppID 构建期注入（纯函数，供 miniprogram/scripts/build.js 调用）
 *
 * 背景：AppID 只影响「上传微信时归属哪个小程序」，安卓 / iOS 配置里携带它是
 * 纯粹的噪声（两端代码零引用）。真正的注入点也不在源码 —— Taro 构建会把
 * project.config.json 原样输出到 dist/，所以只需在构建后改写产物里的 appid，
 * 源码仓库始终保持干净，生产部署无需改任何文件。
 */

/** 微信 AppID：wx + 16 位小写十六进制 */
export const MINIPROGRAM_APPID_RE = /^wx[0-9a-f]{16}$/;

/** 空串视为「未填」，合法；否则必须匹配 wx + 16 位小写 hex */
export function isValidMiniProgramAppId(value) {
  const s = String(value ?? '').trim();
  return s === '' || MINIPROGRAM_APPID_RE.test(s);
}

/**
 * 把 AppID 应用到 Taro 输出的 project.config.json 对象上。
 *
 * - 未填：原样返回（官方实例兜底，等于不注入）
 * - 格式非法：抛错，让构建直接失败而不是产出一个上传即报错的包
 * - 合法：返回新对象，不修改入参
 */
export function applyMiniProgramAppId(projectConfig, appId) {
  const id = String(appId ?? '').trim();
  if (id === '') return projectConfig;
  if (!MINIPROGRAM_APPID_RE.test(id)) {
    throw new Error(`DUSTNOTE_APPID 格式非法（应为 wx + 16 位小写 hex）：${id}`);
  }
  return { ...projectConfig, appid: id };
}
