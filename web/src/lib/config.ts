/**
 * 运行时配置系统
 * 优先级：localStorage 覆盖 > config.json > 默认值
 * 支持部署时预置，也支持应用内修改
 */

import i18n from './i18n';

export interface AppConfig {
  /** API 服务器地址 */
  apiBase: string;
  /** 应用名称 */
  appName: string;
  /** 小程序 AppID */
  miniprogramAppId: string;
}

const STORAGE_KEY = 'dustnote_app_config';

/** 出厂默认值。导出给部署管理「恢复默认」用——重置必须与首装行为完全一致，
 *  在调用方手抄一份 DEFAULTS 迟早漂移。 */
export const CONFIG_DEFAULTS: AppConfig = {
  apiBase: '/api/v1',
  appName: 'DustNote',
  miniprogramAppId: '',
};

/** 清除 localStorage 配置覆盖（恢复出厂）。loadConfig 需重新拉取才会生效。 */
export function resetConfigStorage(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
  cached = null;
}

let cached: AppConfig | null = null;

/** 从 localStorage + 远程 config.json 加载配置 */
export async function loadConfig(): Promise<AppConfig> {
  if (cached) return cached;

  // 1. 尝试加载 public/config.json（3 秒超时，避免 Tauri webview 卡死）
  let remote: Partial<AppConfig> = {};
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3000);
    const r = await fetch('/config.json', { signal: controller.signal });
    clearTimeout(timeoutId);
    if (r.ok) remote = (await r.json()) as Partial<AppConfig>;
  } catch {
    /* 无 config.json，用默认 */
  }

  let local: Partial<AppConfig> = {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) local = JSON.parse(raw) as Partial<AppConfig>;
  } catch {
    /* ignore */
  }
  // customized 是只写不读的历史字段，一并剥掉：留着会让每个读到旧存档的人
  // 继续往下传递一个没人消费的键。
  const { customized: _legacy, ...localRest } = local as Record<string, unknown>;

  cached = { ...CONFIG_DEFAULTS, ...remote, ...(localRest as Partial<AppConfig>) };
  return cached;
}

/** 同步读取（需先调用 loadConfig） */
export function getConfig(): AppConfig {
  return cached ?? CONFIG_DEFAULTS;
}

/** 更新并持久化配置 */
export function saveConfig(patch: Partial<AppConfig>): AppConfig {
  cached = { ...(cached ?? CONFIG_DEFAULTS), ...patch };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cached));
  } catch {
    /* ignore */
  }
  return cached;
}

/** 从 apiBase 提取服务器 origin（小程序引导地址必须是绝对地址，相对路径返回 null） */
function serverOrigin(apiBase: string): string | null {
  const m = /^https?:\/\/[^/]+/i.exec(apiBase.trim());
  return m ? m[0] : null;
}

/** 生成各平台配置文件内容 */
export function generatePlatformConfig(
  platform: 'desktop' | 'miniprogram' | 'web' | 'android' | 'ios'
): string {
  const cfg = getConfig();
  const base = {
    apiBase: cfg.apiBase,
    appName: cfg.appName,
  };

  switch (platform) {
    case 'desktop':
    case 'web':
      return JSON.stringify({ ...base, platform }, null, 2);
    case 'miniprogram': {
      // 小程序的部署引导地址在构建期经 DUSTNOTE_DEPLOY_URL 注入
      // （miniprogram/config/index.ts → Taro DefinePlugin），产物上传后新设备
      // 首启自动连线。旧版说明让用户手改 src/state/auth.ts 的 API_BASE——该常量
      // 已随模式选择页下线，照着改不生效，且违背「生产不改源码」。
      // AppID 同理走构建期：miniprogram/scripts/build.js 在 Taro 出包后把
      // DUSTNOTE_APPID 写进产物 project.config.json，源码仓库不动。
      // 说明文案走词典：生成物会展示在部署管理预览里，语言必须跟随界面。
      const origin = serverOrigin(cfg.apiBase);
      const envPairs = [`DUSTNOTE_DEPLOY_URL=${origin ?? 'https://your-server.example.com'}`];
      const appId = cfg.miniprogramAppId.trim();
      if (appId) envPairs.push(`DUSTNOTE_APPID=${appId}`);
      const cmd = `${envPairs.join(' ')} pnpm build:miniprogram`;
      const line = (key: string) => `// ${i18n.t(key)}`;
      const bullet = (key: string) => `// - ${i18n.t(key)}`;
      return [
        line('admin.config_title'),
        '//',
        line('admin.config_build_cmd'),
        `//   ${cmd}`,
        '//',
        line('admin.config_notes'),
        bullet('admin.config_note_url'),
        line('admin.config_note_domain'),
        bullet('admin.config_note_server'),
        bullet('admin.config_note_dist'),
        bullet('admin.config_note_appid'),
        ...(origin ? [] : ['//', line('admin.config_warn_rel'), line('admin.config_warn_action')]),
      ].join('\n');
    }
    case 'android':
    case 'ios':
      // AppID 只属于小程序平台：安卓 / iOS 代码零引用，带上它只会让部署方
      // 以为两端也需要配置（曾经的死数据字段）。
      return JSON.stringify({ ...base, platform }, null, 2);
  }
}

/** 下载配置文件 */
export function downloadConfig(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
