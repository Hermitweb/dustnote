/**
 * 备份形状识别与恢复单测（shared 单一实现）
 *
 * 覆盖三类形状（web 明文 / repo 密文契约 / 服务端导出）的识别，以及明文备份
 * 恢复时的文件夹层级重映射（父先建、子引用新 id；坏引用不成环死循环）。
 *
 * 测试放在 shared 而非 web：判定逻辑已下沉为跨端共用，mobile / 小程序的导入侧
 * 依赖同一套结论，测试必须跟着实现走。
 */

import { describe, it, expect, vi } from 'vitest';
import {
  detectBackup,
  toRepositoryBackup,
  restoreWebBackup,
  type WebBackupPayload,
  type WebBackupRestoreSink,
} from '../src/backup-format.js';

const WEB_BACKUP: WebBackupPayload = {
  format: 'dustnote-backup.v1',
  exportedAt: '2026-11-14T00:00:00.000Z',
  noteCount: 2,
  folders: [
    { id: 'f-root', name: '根', parentId: null, icon: null, sortOrder: 1, createdAt: '' },
    { id: 'f-child', name: '子', parentId: 'f-root', icon: null, sortOrder: 2, createdAt: '' },
  ],
  notes: [
    {
      id: 'n-1',
      title: '一',
      content: '正文',
      tags: [],
      isPinned: false,
      isFavorite: false,
      folderId: 'f-child',
    },
    {
      id: 'n-2',
      title: '二',
      content: '正文2',
      tags: [],
      isPinned: true,
      isFavorite: false,
      folderId: null,
    },
  ],
};

const REPO_BACKUP = {
  version: '2.0.0',
  exportedAt: '2026-11-14T00:00:00.000Z',
  source: 'standalone',
  folders: [{ id: 'f-1', name: 'F', parentId: null, icon: null, sortOrder: 1, createdAt: '' }],
  tags: [],
  preferences: null,
  notes: [
    {
      id: 'n-1',
      ciphertext: '{"v":1,"k":1,"n":"x","c":"y"}',
      keyVersion: 1,
      isPinned: false,
      isFavorite: false,
      deletedAt: null,
      version: 3,
      clientUpdatedAt: '2026-11-14T00:00:00.000Z',
      serverUpdatedAt: '2026-11-14T00:00:00.000Z',
      folderId: 'f-1',
    },
  ],
};

const SERVER_BACKUP = {
  format: 'dustnote-backup.v1',
  exportedAt: '2026-11-14T00:00:00.000Z',
  user: { id: 'u-1' },
  folders: [{ id: 'f-1', name: 'F', parentId: null, icon: null }],
  tags: [{ id: 't-1', name: 'T', color: null }],
  notes: [
    {
      id: 'n-1',
      ciphertext: '{"v":1,"k":1,"n":"x","c":"y"}',
      keyVersion: 1,
      isPinned: 0,
      isFavorite: 0,
      deletedAt: null,
      version: 1,
      clientUpdatedAt: '2026-11-14T00:00:00.000Z',
      serverUpdatedAt: '2026-11-14T00:00:00.000Z',
      folderId: 'f-1',
    },
  ],
};

describe('detectBackup', () => {
  it('识别 web 明文备份（notes 里是 title/content）', () => {
    const got = detectBackup(WEB_BACKUP);
    expect(got?.kind).toBe('web');
    if (got?.kind !== 'web') return;
    expect(got.payload.notes).toHaveLength(2);
    expect(got.payload.folders.map((f) => f.id)).toEqual(['f-root', 'f-child']);
  });

  it('识别 repo 密文契约备份', () => {
    const got = detectBackup(REPO_BACKUP);
    expect(got?.kind).toBe('repository');
    if (got?.kind !== 'repository') return;
    expect(got.payload.notes[0]?.ciphertext).toContain('"v":1');
    expect(got.payload.source).toBe('standalone');
  });

  it('识别服务端 /export/backup 形状（format + user 块 + 密文 notes）', () => {
    const got = detectBackup(SERVER_BACKUP);
    expect(got?.kind).toBe('repository');
    if (got?.kind !== 'repository') return;
    expect(got.payload.notes[0]?.id).toBe('n-1');
    expect(got.payload.tags).toHaveLength(1);
  });

  it('普通笔记 JSON / 数组 / null → null', () => {
    expect(detectBackup({ format: 'dustnote.v1', note: { title: 'x' } })).toBeNull();
    expect(detectBackup([1, 2, 3])).toBeNull();
    expect(detectBackup(null)).toBeNull();
    expect(detectBackup('x')).toBeNull();
  });

  it('密文 notes 缺 id → 不当作备份', () => {
    expect(detectBackup({ version: '2.0.0', notes: [{ ciphertext: 'x' }] })).toBeNull();
  });

  it('web 明文备份（无 ciphertext）→ 判为 web 形状，绝不回落成 repo', () => {
    // mobile / 小程序导入侧据此拒绝：把明文备份当密文写库会解密全失败
    const plaintext = { notes: [{ id: 'n-1', title: 't', content: 'c', tags: [] }] };
    expect(detectBackup(plaintext)).toBeNull();
    const webShape = {
      format: 'dustnote-backup.v1',
      notes: [{ id: 'n-1', title: 't', content: 'c', tags: [] }],
    };
    expect(detectBackup(webShape)?.kind).toBe('web');
  });
});

describe('toRepositoryBackup', () => {
  it('缺字段按安全默认值兜底', () => {
    const got = toRepositoryBackup({
      notes: [{ id: 'n-1', ciphertext: '{}' }],
    });
    expect(got).not.toBeNull();
    expect(got?.notes[0]).toMatchObject({
      id: 'n-1',
      keyVersion: 1,
      isPinned: false,
      deletedAt: null,
      version: 1,
      folderId: null,
    });
    expect(got?.source).toBe('online');
    expect(got?.folders).toEqual([]);
    expect(got?.preferences).toBeNull();
  });

  it('空 notes 数组也算备份（空库备份）', () => {
    expect(toRepositoryBackup({ notes: [] })).not.toBeNull();
  });
});

describe('restoreWebBackup', () => {
  function makeSink() {
    const createdFolders: Array<{ name: string; parentId: string | null }> = [];
    const createdNotes: Array<{ folderId: string | null; title: string }> = [];
    let folderSeq = 0;
    const sink: WebBackupRestoreSink = {
      clearBusinessData: vi.fn(async () => undefined),
      createFolder: vi.fn(async (name: string, opts?: { parentId?: string | null }) => {
        createdFolders.push({ name, parentId: opts?.parentId ?? null });
        folderSeq += 1;
        return `new-f-${folderSeq}`;
      }),
      createNote: vi.fn(async (folderId?: string | null) => {
        createdNotes.push({ folderId: folderId ?? null, title: '' });
        return `new-n-${createdNotes.length}`;
      }),
      updateNote: vi.fn(async (_id: string, patch: { title: string }) => {
        createdNotes[createdNotes.length - 1]!.title = patch.title;
      }),
    };
    return { sink, createdFolders, createdNotes };
  }

  it('先清库，再按层级建文件夹（父先于子），子文件夹引用新父 id', async () => {
    const { sink, createdFolders, createdNotes } = makeSink();
    await restoreWebBackup(WEB_BACKUP, sink);

    expect(sink.clearBusinessData).toHaveBeenCalledTimes(1);
    // 父先建：f-root 的新 id 是 new-f-1，f-child 的 parentId 必须指向它
    expect(createdFolders).toEqual([
      { name: '根', parentId: null },
      { name: '子', parentId: 'new-f-1' },
    ]);
    // n-1 属于 f-child → 应落到 new-f-2；n-2 无归属 → null
    expect(createdNotes.map((n) => n.folderId)).toEqual(['new-f-2', null]);
    expect(createdNotes.map((n) => n.title)).toEqual(['一', '二']);
  });

  it('父引用缺失/成环时放弃剩余文件夹，不陷入死循环', async () => {
    const orphan: WebBackupPayload = {
      ...WEB_BACKUP,
      folders: [
        { id: 'a', name: 'A', parentId: 'missing', icon: null, sortOrder: 1, createdAt: '' },
        { id: 'b', name: 'B', parentId: 'c', icon: null, sortOrder: 2, createdAt: '' },
        { id: 'c', name: 'C', parentId: 'b', icon: null, sortOrder: 3, createdAt: '' },
      ],
      notes: [],
    };
    const { sink, createdFolders } = makeSink();
    await restoreWebBackup(orphan, sink);
    expect(createdFolders).toEqual([]);
    expect(sink.createNote).not.toHaveBeenCalled();
  });

  it('空备份：只清库，不建任何东西', async () => {
    const { sink, createdFolders, createdNotes } = makeSink();
    await restoreWebBackup({ ...WEB_BACKUP, folders: [], notes: [] }, sink);
    expect(createdFolders).toEqual([]);
    expect(createdNotes).toEqual([]);
  });
});
