/**
 * 桌面端注入 window 的原生能力契约（web 运行时这些字段一律不存在）。
 *
 * 这些桥由 desktop/src/App.tsx 在 Tauri 环境注册，web 组件与桌面端共用同一份
 * 类型。此前每个使用点各自 `window as unknown as { ... }`，桥名或签名一变要改
 * 十几处，漏一处只能等运行时；收拢成一份契约后 tsc 会在所有使用点一次性报出来。
 */

/** 开机自启（@tauri-apps/plugin-autostart） */
export interface AutostartApi {
  isEnabled: () => Promise<boolean>;
  enable: () => Promise<void>;
  disable: () => Promise<void>;
}

/** 更新检查结果（对应 Tauri Rust 侧结构） */
export interface UpdateCheckResult {
  updateAvailable: boolean;
  targetVersion: string | null;
  currentVersion: string;
  isDowngrade: boolean;
  /** 强制升级（低于 forceUpdateVersion / minClientVersion，或服务端 410） */
  forceUpdate?: boolean;
  /** 清单 latest.mandatory */
  mandatory?: boolean;
  /** 服务端提供的下载页/安装包地址（410 场景） */
  updateUrl?: string;
  /** 服务端提示文案 */
  message?: string;
}

/** Velopack 应用更新（Tauri 原生） */
export interface UpdaterApi {
  checkForUpdates: () => Promise<UpdateCheckResult>;
  downloadUpdates: () => Promise<boolean>;
  applyAndRestart: () => Promise<void>;
  getPendingUpdate: () => Promise<string | null>;
  getCurrentVersion: () => Promise<string>;
  onDownloadProgress: (cb: (pct: number) => void) => Promise<() => void>;
}

/** window 上由桌面端注入的字段，全部可选：web 端一个都没有 */
export interface DustnoteWindowBridge {
  /** 打开系统默认浏览器（opener 插件） */
  __dustnoteOpenUrl?: (url: string) => Promise<void>;
  /** 原生保存对话框 + 写文件，返回用户选择的路径（取消为 null） */
  __dustnoteSaveFile?: (filename: string, content: Uint8Array) => Promise<string | null>;
  /** 托盘 tooltip 文案 */
  __dustnoteSetTrayTooltip?: (tooltip: string) => void;
  /** 托盘菜单语言 */
  __dustnoteSetTrayMenuLang?: (lang: string) => void;
  /** 内容保护（true = 禁止截屏/录屏） */
  __dustnoteSetContentProtected?: (protected_: boolean) => void;
  __DUSTNOTE_AUTOSTART__?: AutostartApi;
  __DUSTNOTE_UPDATER__?: UpdaterApi;
}

/**
 * 读取 window 桥。非浏览器环境或 web 端（无 Tauri）返回空对象，
 * 调用方一律按可选字段处理。
 */
export function getWindowBridge(): DustnoteWindowBridge {
  if (typeof window === 'undefined') return {};
  return window as unknown as DustnoteWindowBridge;
}
