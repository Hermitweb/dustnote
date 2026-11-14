/**
 * 模板加载 / 解密测试（M5）
 *
 * 锁定：联机模式会把服务端自定义模板与内置预设合并（且滤掉服务端预设行），
 * 单机模式只给预设；自定义模板 content 是 E2EE 密文，应用前必须解密。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PRESET_TEMPLATES, type Template } from '@dustnote/shared';

const m = vi.hoisted(() => ({ get: vi.fn(), decryptNote: vi.fn() }));
vi.mock('../api', () => ({ api: { get: m.get } }));
vi.mock('./envelope', () => ({ decryptNote: m.decryptNote }));

import { useModeStore } from './mode-store';
import { loadTemplates, resolveTemplateContent } from './templates';

function customTemplate(overrides: Partial<Template> = {}): Template {
  return {
    id: 'tpl-custom-1',
    userId: 'u-1',
    name: '我的模板',
    description: '自定义',
    category: 'custom',
    icon: 'note',
    content: '{"v":1,"payload":{}}',
    isPreset: false,
    sortOrder: 100,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('loadTemplates', () => {
  beforeEach(() => {
    m.get.mockReset();
    m.decryptNote.mockReset();
    useModeStore.getState().setMode('online');
  });

  it('单机模式 → 只有内置预设，不发请求', async () => {
    useModeStore.getState().setMode('standalone');
    const out = await loadTemplates();
    expect(out).toBe(PRESET_TEMPLATES);
    expect(m.get).not.toHaveBeenCalled();
  });

  it('联机模式 → 预设 + 服务端自定义，且滤掉服务端预设行', async () => {
    m.get.mockResolvedValue({
      templates: [customTemplate(), { ...customTemplate(), id: 'tpl-blank', isPreset: true }],
    });
    const out = await loadTemplates();
    expect(out.map((t) => t.id)).toEqual([...PRESET_TEMPLATES.map((t) => t.id), 'tpl-custom-1']);
    expect(out.some((t) => t.id === 'tpl-blank' && t.isPreset)).toBe(true);
    // 服务端预设行不得重复出现
    expect(out.filter((t) => t.id === 'tpl-blank')).toHaveLength(1);
  });

  it('请求失败 → 回退内置预设，不抛错', async () => {
    m.get.mockRejectedValue(new Error('network'));
    const out = await loadTemplates();
    expect(out).toBe(PRESET_TEMPLATES);
  });
});

describe('resolveTemplateContent', () => {
  beforeEach(() => {
    m.decryptNote.mockReset();
  });

  it('预设模板 → 直接取明文并替换占位符，不解密', async () => {
    const preset = PRESET_TEMPLATES.find((t) => t.id === 'tpl-journal')!;
    const out = await resolveTemplateContent(preset, null);
    expect(out).not.toContain('{{date}}');
    expect(m.decryptNote).not.toHaveBeenCalled();
  });

  it('自定义模板 → 用 masterKey 解密后替换占位符', async () => {
    m.decryptNote.mockResolvedValue({ title: 'x', content: '# {{date}} 日记\n正文', tags: [] });
    const out = await resolveTemplateContent(customTemplate(), new Uint8Array(32));
    expect(m.decryptNote).toHaveBeenCalledTimes(1);
    expect(out).not.toContain('{{date}}');
    expect(out).toContain('正文');
  });

  it('自定义模板但未解锁 → 抛错，不静默用密文', async () => {
    // 测试环境 i18n 被桩成 t(key)=>key（见 test/mocks/i18n.ts），断言 key 即可
    await expect(resolveTemplateContent(customTemplate(), null)).rejects.toThrow(
      'common.not_unlocked'
    );
    expect(m.decryptNote).not.toHaveBeenCalled();
  });
});
