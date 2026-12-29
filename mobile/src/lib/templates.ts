/**
 * 模板加载与解密（安卓端）
 *
 * 预设模板内置在 @dustnote/shared；联机模式下从服务端 GET /templates 拉取
 * 用户自定义模板（content 是 E2EE 密文信封），与内置预设合并展示。
 * 单机模式没有服务端，只提供预设。
 *
 * 此前安卓端只读内置 PRESET_TEMPLATES，web/小程序创建的自定义模板在安卓上
 * 完全不可见（M5）。
 */

import { PRESET_TEMPLATES, fillTemplatePlaceholders, type Template } from '@dustnote/shared';
import { decryptNote, packEnvelope } from './envelope';
import { api } from '../api';
import { useModeStore } from './mode-store';
import i18n from './i18n';

/** 拉取当前可用模板（预设 + 联机自定义）；失败回退预设，不阻塞列表页 */
export async function loadTemplates(): Promise<Template[]> {
  const mode = useModeStore.getState().mode;
  if (mode === 'standalone') return PRESET_TEMPLATES;
  try {
    const r = await api.get<{ templates: Template[] }>('/templates');
    // 服务端返回含预设行，滤掉以免与内置预设撞 id（重复磁贴 + key 冲突）
    return [...PRESET_TEMPLATES, ...(r.templates ?? []).filter((t) => !t.isPreset)];
  } catch {
    return PRESET_TEMPLATES;
  }
}

export interface CustomTemplateMeta {
  name: string;
  description?: string;
  icon?: string;
  sortOrder?: number;
}

/** 把当前笔记明文保存为自定义模板（E2EE：用 masterKey 加密，无 AAD，与 web 一致） */
export async function createCustomTemplate(
  masterKey: Uint8Array,
  meta: CustomTemplateMeta,
  content: string
): Promise<string> {
  const cipher = await packEnvelope(masterKey, {
    title: meta.name,
    content,
    tags: [],
  });
  const r = await api.post<{ id: string }>('/templates', {
    name: meta.name,
    description: meta.description ?? '',
    category: 'custom',
    icon: meta.icon ?? 'note',
    content: cipher,
    sortOrder: meta.sortOrder ?? 100,
  });
  return r.id;
}

/** 更新自定义模板元数据（可选同时替换加密内容） */
export async function updateCustomTemplate(
  id: string,
  meta: CustomTemplateMeta,
  content?: string,
  masterKey?: Uint8Array | null
): Promise<void> {
  const body: Record<string, unknown> = {
    name: meta.name,
    description: meta.description ?? '',
    icon: meta.icon ?? 'note',
    sortOrder: meta.sortOrder ?? 100,
  };
  if (content !== undefined) {
    if (!masterKey) throw new Error(i18n.t('common.not_unlocked'));
    body.content = await packEnvelope(masterKey, { title: meta.name, content, tags: [] });
  }
  await api.patch(`/templates/${id}`, body);
}

/** 删除自定义模板（预设模板由服务端拒绝） */
export async function deleteCustomTemplate(id: string): Promise<void> {
  await api.delete(`/templates/${id}`);
}

/**
 * 取模板明文内容：预设直接取（含占位符替换）；自定义用 masterKey 解密。
 * 自定义模板由 web/小程序 encryptNote(key, plain) 生成（无 AAD），这里不传 AAD。
 */
export async function resolveTemplateContent(
  tpl: Template,
  masterKey: Uint8Array | null
): Promise<string> {
  if (tpl.isPreset) return fillTemplatePlaceholders(tpl.content);
  if (!masterKey) throw new Error(i18n.t('common.not_unlocked'));
  const pt = await decryptNote(masterKey, tpl.content);
  return fillTemplatePlaceholders(pt.content);
}
