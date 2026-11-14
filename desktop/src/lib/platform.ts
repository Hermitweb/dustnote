/**
 * 平台 / 环境检测工具
 *
 * main.tsx 在 React 渲染前调用，设置 dataset 并按环境注册全局事件拦截。
 * isTauri 是本仓唯一的 Tauri 环境判定（检测 window.__TAURI_INTERNALS__）。
 * 原 lib/tauri.ts 另有一份同款实现，外加 getApiBase / createApiClient /
 * getDeviceId / getPlatformHeaders / invokeWithTimeout —— 桌面端复用
 * @dustnote/web 组件层之后这些只剩测试引用，随 R6 死代码清理一并删除，
 * 判定统一收在本文件，避免两处实现漂移。
 */

/** 是否运行在 Tauri 桌面 webview 中（而非普通浏览器） */
export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** 是否为生产构建（Vite import.meta.env.PROD） */
export function isProduction(): boolean {
  return import.meta.env.PROD;
}
