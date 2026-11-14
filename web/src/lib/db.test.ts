/**
 * web/src/lib/db.ts 单测 —— IndexedDB 缓存层（明文用 localKey 加密）
 *
 * fake-indexeddb 通过 web/test-setup 已注入。涉及 offline-queue / diagnostics /
 * auto-backup 的 dynamic imports 走 vi.mock 隔离。
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { get as idbGet, set as idbSet } from 'idb-keyval';
import { encryptString, randomBytes } from '@dustnote/shared';
import type { NoteRow, NotePlaintext, Folder } from './store';

vi.mock('./offline-queue', () => ({ clear: vi.fn().mockResolvedValue(undefined) }));
vi.mock('./diagnostics', () => ({ clearLogs: vi.fn().mockResolvedValue(undefined) }));
vi.mock('./auto-backup', () => ({ clearAutoBackups: vi.fn().mockResolvedValue(undefined) }));

import {
  cacheNotes,
  loadCachedNotes,
  cacheFolders,
  loadCachedFolders,
  clearCache,
  clearPlainCache,
  getStorageUsage,
  cleanupCache,
} from './db.js';

const KEYS = {
  notes: 'dustnote:notes',
  notesPlain: 'dustnote:notes-plain',
  folders: 'dustnote:folders',
} as const;

async function resetIdb(): Promise<void> {
  // clearCache 同时重置模块级增量快照，避免用例之间串味
  await clearCache();
}

function makeRow(id: string, ct: string): [string, NoteRow] {
  return [
    id,
    {
      id,
      ciphertext: ct,
      keyVersion: 1,
      isPinned: false,
      isFavorite: false,
      deletedAt: null,
      version: 1,
      clientUpdatedAt: '2026-01-01',
      serverUpdatedAt: '2026-01-01',
      folderId: null,
    },
  ];
}
function makePlain(id: string, title: string): [string, NotePlaintext] {
  // NotePlaintext 的 tags 是必填字段，补齐后仍是同一条明文缓存记录
  return [id, { title, content: 'body', tags: [] }];
}

describe('web db cache', () => {
  beforeEach(async () => {
    await resetIdb();
  });

  describe('cacheNotes / loadCachedNotes', () => {
    it('无 localKey → 密文落库 + 明文缓存被清空', async () => {
      const notes = new Map([makeRow('n-1', 'cipher-1')]);
      const plain = new Map([makePlain('n-1', 'title-1')]);
      await cacheNotes(notes, plain);
      const got = await loadCachedNotes();
      expect(got.notes.get('n-1')?.ciphertext).toBe('cipher-1');
      // 明文不落盘（无密钥）
      expect(got.plain.size).toBe(0);
    });

    it('有 localKey → 明文被加密落盘，loadCachedNotes + localKey 还原', async () => {
      const localKey = randomBytes(32);
      const notes = new Map([makeRow('n-1', 'cipher-1')]);
      const plain = new Map([makePlain('n-1', '尘渊'), makePlain('n-2', 'hello')]);
      await cacheNotes(notes, plain, localKey);
      const got = await loadCachedNotes(localKey);
      expect(got.notes.size).toBe(1);
      expect(got.notes.get('n-1')?.ciphertext).toBe('cipher-1');
      expect(got.plain.size).toBe(2);
      expect(got.plain.get('n-1')?.title).toBe('尘渊');
      expect(got.plain.get('n-2')?.title).toBe('hello');
    });

    it('loadCachedNotes 无 localKey → 明文为空（不泄露密文）', async () => {
      const localKey = randomBytes(32);
      const notes = new Map([makeRow('n-1', 'c')]);
      const plain = new Map([makePlain('n-1', 'secret')]);
      await cacheNotes(notes, plain, localKey);
      const got = await loadCachedNotes(); // 无 key
      expect(got.notes.size).toBe(1);
      expect(got.plain.size).toBe(0);
    });

    it('loadCachedNotes 错 key → 明文空，密文仍可用（不抛、不降级为明文）', async () => {
      const localKey = randomBytes(32);
      const wrongKey = randomBytes(32);
      const notes = new Map([makeRow('n-1', 'c')]);
      const plain = new Map([makePlain('n-1', 'secret')]);
      await cacheNotes(notes, plain, localKey);
      const got = await loadCachedNotes(wrongKey);
      expect(got.notes.size).toBe(1);
      expect(got.plain.size).toBe(0);
    });

    it('loadCachedNotes 旧明文（plain 是数组不是 Ciphertext）→ 当作无 plain 处理', async () => {
      // 模拟历史格式：[string, NotePlaintext][]
      const localKey = randomBytes(32);
      const oldFormat = [['n-1', { title: 'old', content: 'x' }]];
      await idbSet(KEYS.notesPlain, oldFormat);
      const got = await loadCachedNotes(localKey);
      expect(got.plain.size).toBe(0);
    });

    it('旧版整表 key 自动迁移为按条 key（含整体加密的明文）', async () => {
      const localKey = randomBytes(32);
      const row = makeRow('n-1', 'cipher-1')[1];
      const plainArr: [string, NotePlaintext][] = [
        ['n-1', { title: '尘渊', content: '正文', tags: [] }],
      ];
      await idbSet(KEYS.notes, [['n-1', row]]);
      await idbSet(KEYS.notesPlain, await encryptString(localKey, JSON.stringify(plainArr), 1));

      const got = await loadCachedNotes(localKey);
      expect(got.notes.get('n-1')?.ciphertext).toBe('cipher-1');
      expect(got.plain.get('n-1')?.title).toBe('尘渊');
      // 旧整表 key 已清理，避免残留双份数据
      expect(await idbGet(KEYS.notes)).toBeUndefined();
      expect(await idbGet(KEYS.notesPlain)).toBeUndefined();
    });

    it('增量写：删除笔记后再次缓存，按条 key 同步删除（不残留幽灵明文）', async () => {
      const localKey = randomBytes(32);
      await cacheNotes(
        new Map([makeRow('n-1', 'c1'), makeRow('n-2', 'c2')]),
        new Map([makePlain('n-1', 'a'), makePlain('n-2', 'b')]),
        localKey
      );
      await cacheNotes(new Map([makeRow('n-2', 'c2')]), new Map([makePlain('n-2', 'b')]), localKey);
      const got = await loadCachedNotes(localKey);
      expect(got.notes.has('n-1')).toBe(false);
      expect(got.plain.has('n-1')).toBe(false); // 明文幽灵会泄露已删笔记
      expect(got.notes.get('n-2')?.ciphertext).toBe('c2');
    });

    it('loadCachedNotes 建立增量基线：重启后删除笔记同样不残留幽灵 key', async () => {
      const localKey = randomBytes(32);
      await cacheNotes(
        new Map([makeRow('n-1', 'c1'), makeRow('n-2', 'c2')]),
        new Map([makePlain('n-1', 'a'), makePlain('n-2', 'b')]),
        localKey
      );
      // 模拟重启：重新从 IndexedDB 读回，模块级快照由 loadCachedNotes 重建
      await loadCachedNotes(localKey);
      await cacheNotes(new Map([makeRow('n-2', 'c2')]), new Map([makePlain('n-2', 'b')]), localKey);
      const got = await loadCachedNotes(localKey);
      expect(got.notes.has('n-1')).toBe(false);
      expect(got.plain.has('n-1')).toBe(false);
      expect(got.notes.get('n-2')?.ciphertext).toBe('c2');
    });

    it('幂等：同一份内容重复缓存不报错且结果不变', async () => {
      const localKey = randomBytes(32);
      const notes = new Map([makeRow('n-1', 'c')]);
      const plain = new Map([makePlain('n-1', 't')]);
      await cacheNotes(notes, plain, localKey);
      await cacheNotes(notes, plain, localKey);
      const got = await loadCachedNotes(localKey);
      expect(got.notes.size).toBe(1);
      expect(got.plain.get('n-1')?.title).toBe('t');
    });

    it('引用相等短路：重复缓存同一 Map 不触发 JSON.stringify', async () => {
      const localKey = randomBytes(32);
      const notes = new Map([makeRow('n-1', 'c')]);
      await cacheNotes(notes, new Map(), localKey);

      // 同一引用再缓存：old === row，必须走引用短路而不是全量序列化
      const sameRefSpy = vi.spyOn(JSON, 'stringify');
      await cacheNotes(notes, new Map(), localKey);
      expect(sameRefSpy).not.toHaveBeenCalled();
      sameRefSpy.mockRestore();

      // 内容真变了：必须序列化比较（否则会漏写）
      const changed = new Map([['n-1', { ...notes.get('n-1')!, ciphertext: 'changed' }]]);
      const changedSpy = vi.spyOn(JSON, 'stringify');
      await cacheNotes(changed, new Map(), localKey);
      expect(changedSpy).toHaveBeenCalled();
      changedSpy.mockRestore();
    });

    it('loadCachedNotes 密文不存在 → 空 Map', async () => {
      const got = await loadCachedNotes();
      expect(got.notes.size).toBe(0);
      expect(got.plain.size).toBe(0);
    });
  });

  describe('cacheFolders / loadCachedFolders', () => {
    it('空 → load 返回 []', async () => {
      expect(await loadCachedFolders()).toEqual([]);
    });

    it('cache + load 往返', async () => {
      const folders: Folder[] = [
        {
          id: 'f-1',
          name: 'A',
          parentId: null,
          icon: null,
          sortOrder: 0,
          depth: 1,
          branch: 'work',
          createdAt: '2026-01-01',
        },
        {
          id: 'f-2',
          name: 'B',
          parentId: 'f-1',
          icon: null,
          sortOrder: 0,
          depth: 2,
          branch: 'work',
          createdAt: '2026-01-01',
        },
      ];
      await cacheFolders(folders);
      const got = await loadCachedFolders();
      expect(got).toEqual(folders);
    });
  });

  describe('clearCache / clearPlainCache', () => {
    it('clearCache → 按条 key 与旧整表 key 全清', async () => {
      const localKey = randomBytes(32);
      await cacheNotes(new Map([makeRow('n-1', 'c')]), new Map([makePlain('n-1', 'p')]), localKey);
      await idbSet(KEYS.folders, []);
      await clearCache();
      expect((await loadCachedNotes(localKey)).notes.size).toBe(0);
      expect((await loadCachedNotes(localKey)).plain.size).toBe(0);
      expect(await idbGet(KEYS.notesPlain)).toBeUndefined();
      expect(await idbGet(KEYS.folders)).toBeUndefined();
    });

    it('clearPlainCache → 仅清明文，密文+文件夹保留', async () => {
      const localKey = randomBytes(32);
      const notes = new Map([makeRow('n-1', 'c')]);
      const plain = new Map([makePlain('n-1', 'secret')]);
      await cacheNotes(notes, plain, localKey);
      await cacheFolders([]);
      await clearPlainCache();
      const after = await loadCachedNotes(localKey);
      expect(after.notes.get('n-1')?.ciphertext).toBe('c'); // 密文保留加速解锁加载
      expect(after.plain.size).toBe(0); // 明文已清（锁定态不留明文）
      expect(await idbGet(KEYS.notesPlain)).toBeUndefined();
      expect(await idbGet(KEYS.folders)).toBeDefined();
    });
  });

  describe('getStorageUsage', () => {
    it('无 navigator.storage.estimate → 返回 0/0/0（jsdom 默认）', async () => {
      const r = await getStorageUsage();
      expect(r).toEqual({ usage: 0, quota: 0, usagePercent: 0 });
    });

    it('estimate 返回具体值 → usagePercent 正确计算', async () => {
      Object.defineProperty(navigator, 'storage', {
        value: { estimate: async () => ({ usage: 25, quota: 100 }) },
        configurable: true,
      });
      const r = await getStorageUsage();
      expect(r.usage).toBe(25);
      expect(r.quota).toBe(100);
      expect(r.usagePercent).toBe(25);
      // 还原 navigator.storage
      Object.defineProperty(navigator, 'storage', { value: undefined, configurable: true });
    });
  });

  describe('cleanupCache', () => {
    it('清理离线队列 + 诊断日志 + 自动备份（不动笔记）', async () => {
      const notes = new Map([makeRow('n-1', 'c')]);
      await cacheNotes(notes, new Map(), randomBytes(32));
      const r = await cleanupCache();
      expect(r.cleared).toEqual(['offline-queue', 'diagnostics', 'auto-backups']);
      // 笔记仍在
      expect((await loadCachedNotes()).notes.get('n-1')?.ciphertext).toBe('c');
    });
  });
});
