/**
 * config.ts 测试
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  CONFIG_DEFAULTS,
  loadConfig,
  getConfig,
  saveConfig,
  resetConfigStorage,
  generatePlatformConfig,
  downloadConfig,
} from './config';

describe('config', () => {
  beforeEach(() => {
    localStorage.clear();
    resetConfigStorage();
  });

  it('CONFIG_DEFAULTS 出厂值', () => {
    expect(CONFIG_DEFAULTS.apiBase).toBe('/api/v1');
    expect(CONFIG_DEFAULTS.appName).toBe('DustNote');
  });

  it('getConfig 未初始化时返回默认值', () => {
    resetConfigStorage();
    expect(getConfig().apiBase).toBe('/api/v1');
  });

  it('loadConfig: 无 config.json → 返回默认值', async () => {
    // jsdom fetch 默认抛错；mock 让它 resolve null
    global.fetch = vi.fn(
      async () => new Response('not-found', { status: 404 })
    ) as unknown as typeof fetch;
    const cfg = await loadConfig();
    expect(cfg.apiBase).toBe('/api/v1');
    expect(cfg.appName).toBe('DustNote');
  });

  it('saveConfig: 更新配置并持久化到 localStorage', () => {
    const cfg = saveConfig({ apiBase: 'https://api.example.com/v1', appName: '我的笔记' });
    expect(cfg.apiBase).toBe('https://api.example.com/v1');
    expect(cfg.appName).toBe('我的笔记');
    const raw = localStorage.getItem('dustnote_app_config');
    expect(raw).toContain('https://api.example.com/v1');
    // customized 是只写不读的历史字段，已删除：不再写回存储
    expect(raw).not.toContain('customized');
  });

  it('loadConfig: 旧存档里的 customized 死字段被剥离', async () => {
    localStorage.setItem(
      'dustnote_app_config',
      JSON.stringify({ apiBase: '/api/v1', appName: 'DustNote', customized: true })
    );
    global.fetch = vi.fn(
      async () => new Response('not-found', { status: 404 })
    ) as unknown as typeof fetch;
    const cfg = await loadConfig();
    expect('customized' in cfg).toBe(false);
  });

  it('resetConfigStorage 清除缓存', () => {
    saveConfig({ apiBase: 'x' });
    resetConfigStorage();
    expect(getConfig().apiBase).toBe('/api/v1');
  });

  it('generatePlatformConfig: desktop / web 输出 JSON', () => {
    const out = generatePlatformConfig('desktop');
    expect(out).toContain('"platform": "desktop"');
  });

  it('generatePlatformConfig: miniprogram 输出构建命令（相对地址走占位提示）', () => {
    const out = generatePlatformConfig('miniprogram');
    expect(out).toContain('DUSTNOTE_DEPLOY_URL=');
    expect(out).toContain('pnpm build:miniprogram');
    // 旧版这里让用户手改 auth.ts 的 API_BASE；该常量已不存在，不该再出现
    expect(out).not.toContain('API_BASE');
    expect(out).toContain('相对路径');
  });

  it('generatePlatformConfig: miniprogram 绝对地址与 AppID 进构建命令', () => {
    saveConfig({ apiBase: 'https://notes.example.com/api/v1' });
    const out = generatePlatformConfig('miniprogram');
    expect(out).toContain('DUSTNOTE_DEPLOY_URL=https://notes.example.com pnpm build:miniprogram');
    expect(out).not.toContain('DUSTNOTE_APPID=');
    expect(out).not.toContain('相对路径');
  });

  it('generatePlatformConfig: miniprogram 填入 AppID 后注入构建命令与说明', () => {
    saveConfig({
      apiBase: 'https://notes.example.com/api/v1',
      miniprogramAppId: 'wx29cbaab430c2a098',
    });
    const out = generatePlatformConfig('miniprogram');
    expect(out).toContain(
      'DUSTNOTE_DEPLOY_URL=https://notes.example.com DUSTNOTE_APPID=wx29cbaab430c2a098 pnpm build:miniprogram'
    );
    expect(out).toContain('project.config.json');
    expect(out).not.toContain('相对路径');
  });

  it('generatePlatformConfig: ios 输出不含 miniprogramAppId（安卓/iOS 无此字段）', () => {
    const out = generatePlatformConfig('ios');
    expect(out).not.toContain('miniprogramAppId');
    expect(out).toContain('"platform": "ios"');
  });

  it('downloadConfig: 触发下载', () => {
    const createObjectURL = vi.fn(() => 'blob:fake');
    const revokeObjectURL = vi.fn();
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    downloadConfig('test.json', '{}');
    expect(createObjectURL).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalled();
  });
});
