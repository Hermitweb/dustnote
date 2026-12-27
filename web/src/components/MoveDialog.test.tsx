/**
 * MoveDialog 测试
 *
 * 守的是「移动弹窗」改造前缺失的几件事：层级缩进、搜索过滤、当前位置标记并禁用、
 * 移动文件夹时排除自身与后代、选中后确认（或双击 / Enter）才移动。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, cleanup, waitFor, act } from '../test/render';
import type { Folder } from '@dustnote/shared';
import { MoveDialog, flattenFolders, collectSelfAndDescendants } from './MoveDialog';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string) => k,
    i18n: { language: 'zh-CN' },
  }),
}));

const folder = (id: string, name: string, parentId: string | null = null): Folder => ({
  id,
  name,
  parentId,
  icon: null,
  sortOrder: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
});

const FOLDERS = [
  folder('a', '工作'),
  folder('a1', '项目 A', 'a'),
  folder('a2', '项目 B', 'a'),
  folder('b', '个人'),
];

describe('MoveDialog 纯函数', () => {
  it('flattenFolders：顶层在前，子级紧随其后并带 depth', () => {
    const rows = flattenFolders(FOLDERS);
    expect(rows.map((r) => [r.folder.id, r.depth])).toEqual([
      ['a', 0],
      ['a1', 1],
      ['a2', 1],
      ['b', 0],
    ]);
  });

  it('collectSelfAndDescendants：含自身与全部后代', () => {
    expect([...collectSelfAndDescendants(FOLDERS, 'a')].sort()).toEqual(['a', 'a1', 'a2']);
  });
});

describe('MoveDialog', () => {
  afterEach(() => cleanup());

  it('列出文件夹；未选中时确认按钮禁用', () => {
    const { getByText, container } = render(
      <MoveDialog title="移动" folders={FOLDERS} onMove={vi.fn()} onCancel={vi.fn()} />
    );
    expect(getByText('工作')).toBeTruthy();
    expect(getByText('个人')).toBeTruthy();
    const confirmBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'move.confirm'
    ) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);
  });

  it('选中文件夹后确认才调用 onMove', async () => {
    const onMove = vi.fn();
    const { getByText, container } = render(
      <MoveDialog title="移动" folders={FOLDERS} onMove={onMove} onCancel={vi.fn()} />
    );
    fireEvent.click(getByText('个人'));
    const confirmBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'move.confirm'
    ) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(false);
    fireEvent.click(confirmBtn);
    await waitFor(() => expect(onMove).toHaveBeenCalledWith('b'));
  });

  it('当前位置标记并禁用（点了也不会成为选中项）', () => {
    const onMove = vi.fn();
    const { getByText, container } = render(
      <MoveDialog
        title="移动"
        folders={FOLDERS}
        currentFolderId="a"
        onMove={onMove}
        onCancel={vi.fn()}
      />
    );
    expect(container.textContent).toContain('move.current');
    fireEvent.click(getByText('工作'));
    const confirmBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'move.confirm'
    ) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);
    fireEvent.click(confirmBtn);
    expect(onMove).not.toHaveBeenCalled();
  });

  it('搜索过滤文件夹；无匹配时显示提示', () => {
    const { getByPlaceholderText, queryByText, getByText } = render(
      <MoveDialog title="移动" folders={FOLDERS} onMove={vi.fn()} onCancel={vi.fn()} />
    );
    const input = getByPlaceholderText('move.search_placeholder') as HTMLInputElement;
    fireEvent.change(input, '项目');
    expect(getByText('项目 A')).toBeTruthy();
    expect(queryByText('个人')).toBeNull();
    fireEvent.change(input, 'zzz');
    expect(getByText('move.no_match')).toBeTruthy();
  });

  it('移动文件夹时排除自身与后代', () => {
    const { queryByText } = render(
      <MoveDialog
        title="移动"
        folders={FOLDERS}
        movingFolderId="a"
        onMove={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(queryByText('工作')).toBeNull();
    expect(queryByText('项目 A')).toBeNull();
    expect(queryByText('个人')).toBeTruthy();
  });

  it('键盘：↓ 选中下一项、Enter 确认', async () => {
    const onMove = vi.fn();
    const { getByPlaceholderText } = render(
      <MoveDialog title="移动" folders={FOLDERS} onMove={onMove} onCancel={vi.fn()} />
    );
    // 搜索框是自动聚焦的；键盘事件从它冒泡到对话框内的 onKeyDown
    const input = getByPlaceholderText('move.search_placeholder');
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await waitFor(() => expect(onMove).toHaveBeenCalledWith('a'));
  });

  it('双击文件夹直接移动', async () => {
    const onMove = vi.fn();
    const { getByText } = render(
      <MoveDialog title="移动" folders={FOLDERS} onMove={onMove} onCancel={vi.fn()} />
    );
    fireEvent.click(getByText('个人'));
    act(() => {
      getByText('个人').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    await waitFor(() => expect(onMove).toHaveBeenCalledWith('b'));
  });

  it('点取消调用 onCancel', () => {
    const onCancel = vi.fn();
    const { container } = render(
      <MoveDialog title="移动" folders={FOLDERS} onMove={vi.fn()} onCancel={onCancel} />
    );
    const cancelBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'common.cancel'
    ) as HTMLButtonElement;
    fireEvent.click(cancelBtn);
    expect(onCancel).toHaveBeenCalled();
  });
});
