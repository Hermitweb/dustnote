/**
 * 模板选择对话框
 *
 * 展示预设 + 自定义模板，点击后用模板内容创建新笔记。
 * 自定义模板支持删除（预设模板不可删）。
 */

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from './Icon';
import { useStore } from '../lib/store';
import { UNFILED_ID } from '../lib/store-types';
import type { Template } from '@dustnote/shared';
import { errorText } from '../lib/error-text';
import { IconOrText } from './Icon';

interface TemplatePickerProps {
  onClose: () => void;
}

export function TemplatePicker({ onClose }: TemplatePickerProps) {
  const { t } = useTranslation();
  const templates = useStore((s) => s.templates);
  const createNoteFromTemplate = useStore((s) => s.createNoteFromTemplate);
  const deleteTemplate = useStore((s) => s.deleteTemplate);
  const updateTemplate = useStore((s) => s.updateTemplate);
  const selectedFolderId = useStore((s) => s.selectedFolderId);
  const mode = useStore((s) => s.mode);

  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{
    id: string;
    name: string;
    description: string;
    icon: string;
  } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const presets = templates.filter((t) => t.isPreset);
  const customs = templates.filter((t) => !t.isPreset);

  const handlePick = async (tpl: Template) => {
    setCreating(true);
    setError(null);
    try {
      // 「未分类」视图下归一为 null → data-slice 回退首文件夹
      // （H-A：虚拟 id 曾直接透传，单机模式落库成不可见笔记）
      const target = selectedFolderId === UNFILED_ID ? null : selectedFolderId;
      await createNoteFromTemplate(tpl.id, target);
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (!confirm(t('templates.confirm_delete'))) return;
    try {
      await deleteTemplate(id);
    } catch (err) {
      setError(errorText(err));
    }
  };

  const handleSaveEdit = async () => {
    if (!editing || savingEdit) return;
    setSavingEdit(true);
    setError(null);
    try {
      await updateTemplate(editing.id, {
        name: editing.name,
        description: editing.description,
        icon: editing.icon,
      });
      setEditing(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSavingEdit(false);
    }
  };

  // 注意：必须渲染在侧栏 <aside> 之外（Sidebar 里放在 </aside> 之后）。
  // 侧栏是 glass-1（backdrop-filter）→ 会给 fixed 后代造包含块，嵌在侧栏里时
  // 遮罩只盖住侧栏、面板被压缩在左侧。
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center scrim p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="flex max-h-[72vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-surface-border bg-surface-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="flex items-center justify-between border-b border-surface-border px-6 py-4">
          <div>
            <h2 className="text-xl font-semibold text-text-primary">{t('templates.title')}</h2>
            <p className="text-xs text-surface-muted">{t('templates.subtitle')}</p>
          </div>
          <button
            onClick={onClose}
            aria-label={t('common.close')}
            title={t('common.close')}
            className="rounded p-1.5 text-text-tertiary transition-colors hover:bg-surface-3 hover:text-text-primary"
          >
            <Icon name="close" size={16} />
          </button>
        </div>

        {/* 模板列表 */}
        <div className="flex-1 overflow-y-auto p-6">
          {/* 预设模板 */}
          <div className="mb-6">
            <h3 className="mb-3 text-xs font-semibold uppercase text-surface-muted">
              {t('templates.presets')}
            </h3>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {presets.map((tpl) => (
                <button
                  key={tpl.id}
                  disabled={creating}
                  onClick={() => handlePick(tpl)}
                  className="group flex flex-col items-start rounded-xl border border-surface-border bg-surface-bg p-3 text-left transition hover:border-accent hover:shadow-md disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <IconOrText value={tpl.icon} size={24} className="mb-1" />
                  <span className="text-sm font-semibold text-surface-fg">{tpl.name}</span>
                  <span className="mt-0.5 line-clamp-2 text-xs text-surface-muted">
                    {tpl.description}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* 自定义模板（仅联机模式） */}
          {mode === 'online' && (
            <div>
              <h3 className="mb-3 text-xs font-semibold uppercase text-surface-muted">
                {t('templates.custom')}
                <span className="ml-2 font-normal normal-case text-surface-muted">
                  ({customs.length})
                </span>
              </h3>
              {customs.length === 0 ? (
                <p className="rounded-lg border border-dashed border-surface-border p-4 text-center text-xs text-surface-muted">
                  {t('templates.custom_empty')}
                </p>
              ) : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {customs.map((tpl) => (
                    <div
                      key={tpl.id}
                      className="group relative flex flex-col items-start rounded-xl border border-surface-border bg-surface-bg p-3 text-left transition hover:border-accent hover:shadow-md"
                    >
                      <button
                        disabled={creating}
                        onClick={() => handlePick(tpl)}
                        className="flex w-full flex-col items-start disabled:cursor-not-allowed"
                      >
                        <IconOrText value={tpl.icon} size={24} className="mb-1" />
                        <span className="text-sm font-semibold text-surface-fg">{tpl.name}</span>
                        <span className="mt-0.5 line-clamp-2 text-xs text-surface-muted">
                          {tpl.description || t('templates.custom_desc')}
                        </span>
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditing({
                            id: tpl.id,
                            name: tpl.name,
                            description: tpl.description,
                            icon: tpl.icon,
                          });
                        }}
                        className="absolute right-7 top-1 hidden rounded bg-surface-3 p-1 text-xs text-surface-fg hover:bg-surface-3 group-hover:block"
                        title={t('templates.edit')}
                        aria-label={t('templates.edit')}
                      >
                        <Icon name="pencil" size={14} />
                      </button>
                      <button
                        onClick={(e) => handleDelete(e, tpl.id)}
                        className="absolute right-1 top-1 hidden rounded bg-danger-soft p-1 text-xs text-danger hover:bg-danger-soft group-hover:block"
                        title={t('common.delete')}
                      >
                        <Icon name="trash" size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 模板元数据编辑弹窗 */}
        {editing && (
          <div
            className="fixed inset-0 z-stacked flex items-center justify-center scrim p-4 backdrop-blur-[2px]"
            onClick={() => setEditing(null)}
          >
            <div
              className="w-full max-w-sm rounded-xl border border-surface-border bg-surface-card p-4 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="mb-3 text-sm font-semibold text-surface-fg">
                {t('templates.edit_title')}
              </h3>
              <div className="space-y-2">
                <input
                  value={editing.icon}
                  onChange={(e) => setEditing({ ...editing, icon: e.target.value })}
                  placeholder={t('templates.icon_placeholder')}
                  className="w-full rounded-lg border border-surface-border bg-surface-bg px-3 py-2 text-sm text-surface-fg focus:border-accent"
                />
                <input
                  autoFocus
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  placeholder={t('templates.name_placeholder')}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleSaveEdit();
                    if (e.key === 'Escape') setEditing(null);
                  }}
                  className="w-full rounded-lg border border-surface-border bg-surface-bg px-3 py-2 text-sm text-surface-fg focus:border-accent"
                />
                <input
                  value={editing.description}
                  onChange={(e) => setEditing({ ...editing, description: e.target.value })}
                  placeholder={t('templates.description_placeholder')}
                  className="w-full rounded-lg border border-surface-border bg-surface-bg px-3 py-2 text-sm text-surface-fg focus:border-accent"
                />
              </div>
              <div className="mt-3 flex gap-2">
                <button
                  onClick={() => void handleSaveEdit()}
                  disabled={savingEdit || !editing.name.trim()}
                  className="flex-1 rounded-lg bg-accent-strong px-3 py-2 text-sm font-semibold text-accent-strong-on hover:bg-accent-strong-hover disabled:opacity-50"
                >
                  {t('common.confirm')}
                </button>
                <button
                  onClick={() => setEditing(null)}
                  className="flex-1 rounded-lg border border-surface-border px-3 py-2 text-sm text-surface-fg hover:bg-surface-bg"
                >
                  {t('common.cancel')}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 底部状态 */}
        {(creating || error) && (
          <div className="border-t border-surface-border px-6 py-3">
            {creating && <p className="text-xs text-surface-muted">{t('templates.creating')}</p>}
            {error && (
              <p className="text-xs text-danger">{t('templates.error', { reason: error })}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
