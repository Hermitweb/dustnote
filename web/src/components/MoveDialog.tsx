/**
 * 移动对话框（笔记 / 文件夹 → 目标文件夹）
 *
 * 两处共用：侧栏右键菜单（单条笔记或文件夹）与舞台列表的批量移动。
 * 此前两处各写一个裸按钮列：不显示层级、不能搜索、看不到当前位置，移动文件夹时
 * 还会把自己列为目标。这里做成可搜索的文件夹树：缩进 + 图标 + 「当前位置」标记，
 * 移动文件夹时排除自身与后代；键盘 ↑↓ 选择、Enter 确认、Esc 取消。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Folder } from '@dustnote/shared';
import { Icon, IconOrText } from './Icon';
import { Modal } from './Modal';

export interface MoveDialogProps {
  title: string;
  folders: Folder[];
  /** 笔记当前所在文件夹（null = 未分类）；用于标记「当前位置」并禁用 */
  currentFolderId?: string | null;
  /** 正在移动的文件夹：排除自身与后代，避免移进自己的子树 */
  movingFolderId?: string | null;
  onMove: (folderId: string) => void;
  onCancel: () => void;
}

interface Row {
  folder: Folder;
  depth: number;
}

/** 把文件夹按层级展开成扁平行（顶层在前、子级紧随其后），跳过 excluded 集合 */
export function flattenFolders(folders: Folder[], excluded?: Set<string>): Row[] {
  const byParent = new Map<string | null, Folder[]>();
  for (const f of folders) {
    const key = f.parentId ?? null;
    const list = byParent.get(key);
    if (list) list.push(f);
    else byParent.set(key, [f]);
  }
  const rows: Row[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const f of byParent.get(parentId) ?? []) {
      if (excluded?.has(f.id)) continue;
      rows.push({ folder: f, depth });
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

/** 某文件夹自身 + 全部后代的 id 集合 */
export function collectSelfAndDescendants(folders: Folder[], rootId: string): Set<string> {
  const ids = new Set<string>([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of folders) {
      if (f.parentId && ids.has(f.parentId) && !ids.has(f.id)) {
        ids.add(f.id);
        grew = true;
      }
    }
  }
  return ids;
}

export function MoveDialog({
  title,
  folders,
  currentFolderId = null,
  movingFolderId = null,
  onMove,
  onCancel,
}: MoveDialogProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const rows = useMemo(() => {
    const excluded = movingFolderId
      ? collectSelfAndDescendants(folders, movingFolderId)
      : undefined;
    const all = flattenFolders(folders, excluded);
    const q = query.trim().toLowerCase();
    return q ? all.filter((r) => r.folder.name.toLowerCase().includes(q)) : all;
  }, [folders, movingFolderId, query]);

  // 搜索后选中项可能被过滤掉：失效就清空，避免「确认」移动到一个看不见的文件夹
  useEffect(() => {
    if (selected && !rows.some((r) => r.folder.id === selected)) setSelected(null);
  }, [rows, selected]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const confirm = () => {
    if (selected) onMove(selected);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      confirm();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    if (rows.length === 0) return;
    const idx = rows.findIndex((r) => r.folder.id === selected);
    const step = e.key === 'ArrowDown' ? 1 : -1;
    const start = idx < 0 ? (step > 0 ? -1 : rows.length) : idx;
    let next = start + step;
    // 跳过当前位置（禁用行）
    while (next >= 0 && next < rows.length && rows[next]!.folder.id === currentFolderId) {
      next += step;
    }
    if (next < 0 || next >= rows.length) return;
    setSelected(rows[next]!.folder.id);
  };

  const footer = (
    <>
      <button
        type="button"
        onClick={onCancel}
        className="rounded-lg border border-surface-border px-3 py-1.5 text-sm text-surface-fg transition-colors hover:bg-surface-bg"
      >
        {t('common.cancel')}
      </button>
      <button
        type="button"
        onClick={confirm}
        disabled={!selected}
        className="rounded-lg bg-accent-strong px-3 py-1.5 text-sm font-medium text-accent-strong-on transition-colors hover:bg-accent-strong-hover disabled:cursor-not-allowed disabled:opacity-50"
      >
        {t('move.confirm')}
      </button>
    </>
  );

  return (
    <Modal title={title} onClose={onCancel} size="sm" z={70} footer={footer}>
      <div onKeyDown={onKeyDown}>
        <div className="relative mb-3">
          <Icon
            name="search"
            size={14}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-tertiary"
          />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('move.search_placeholder')}
            aria-label={t('move.search_placeholder')}
            className="w-full rounded-lg border border-surface-border bg-surface-bg py-1.5 pl-8 pr-2 text-sm text-surface-fg focus:border-accent"
          />
        </div>
        {rows.length === 0 ? (
          <p className="rounded-lg border border-dashed border-surface-border p-4 text-center text-xs text-surface-muted">
            {query.trim() ? t('move.no_match') : t('move.empty')}
          </p>
        ) : (
          <ul className="max-h-64 space-y-0.5 overflow-y-auto" role="listbox" aria-label={title}>
            {rows.map(({ folder, depth }) => {
              const isCurrent = folder.id === currentFolderId;
              const isSelected = folder.id === selected;
              return (
                <li key={folder.id} role="option" aria-selected={isSelected}>
                  <button
                    type="button"
                    disabled={isCurrent}
                    onClick={() => setSelected(folder.id)}
                    onDoubleClick={() => {
                      if (!isCurrent) onMove(folder.id);
                    }}
                    style={{ paddingLeft: 12 + depth * 16 }}
                    className={`flex w-full items-center gap-2 rounded px-3 py-1.5 text-left text-sm transition-colors ${
                      isCurrent
                        ? 'cursor-not-allowed text-text-tertiary'
                        : isSelected
                          ? 'bg-accent-soft/40 text-accent-text'
                          : 'text-surface-fg hover:bg-surface-bg'
                    }`}
                  >
                    {folder.icon ? (
                      <span className="flex-none">
                        <IconOrText value={folder.icon} size={14} />
                      </span>
                    ) : (
                      <Icon name="folder" size={14} className="flex-none text-text-tertiary" />
                    )}
                    <span className="min-w-0 flex-1 truncate" title={folder.name}>
                      {folder.name}
                    </span>
                    {isCurrent && (
                      <span className="flex-none rounded bg-surface-3 px-1.5 py-0.5 text-2xs text-text-secondary">
                        {t('move.current')}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Modal>
  );
}
