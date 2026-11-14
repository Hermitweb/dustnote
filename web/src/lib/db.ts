/**
 * IndexedDB 缓存层（基于 idb-keyval）
 *
 * 用于 Offline-first：缓存笔记、文件夹、标签，刷新页面或断网时仍能立即渲染 UI。
 *
 * 安全（security.md §3.4：Web IndexedDB 用 masterKey 派生 localDEK 加密）：
 * - 密文行（notes）本身是密文，可直接缓存；
 * - 明文（notesPlain）必须用 localDEK（由 masterKey 经 HKDF 派生）加密后落盘，
 * 调用方在解锁后传入 localKey；无密钥时不落明文。
 * - lock() 时调用 clearPlainCache() 清掉明文缓存，仅保留密文行加速下次解锁加载。
 */

import { get, set, del, keys, getMany, setMany, delMany } from 'idb-keyval';
import { encryptString, decryptString, isCiphertext, type Ciphertext } from '@dustnote/shared';
import type { Folder, NotePlaintext, NoteRow } from './store';

const KEYS = {
  notes: 'dustnote:notes',
  notesPlain: 'dustnote:notes-plain',
  folders: 'dustnote:folders',
} as const;

/**
 * 存储布局：**每笔记一条 key**（`dustnote:note:<id>` / `dustnote:plain:<id>`）。
 *
 * 旧版把整库塞进单个 key（`dustnote:notes`），于是每次保存/移动/置顶都要把全量
 * 数组重新序列化写一遍——5k 条、单条 ~1KB 密文的库每次写放大数 MB，而实际变化
 * 只有 1 条。现在只 put/del 真正变化的条目。
 *
 * 兼容性：首次访问时把旧整表 key 拆成按条 key（见 ensureLegacyMigrated），旧缓存
 * 不丢；`KEYS.notes` / `KEYS.notesPlain` 仅作为迁移来源保留。
 */
const NOTE_PREFIX = 'dustnote:note:';
const PLAIN_PREFIX = 'dustnote:plain:';

/** 上一次落盘的快照，用于算增量（调用方按不可变 Map 惯例使用） */
let writtenNotes: Map<string, NoteRow> | null = null;
let writtenPlain: Map<string, NotePlaintext> | null = null;
let legacyChecked = false;

function sameJson(a: unknown, b: unknown): boolean {
  // 引用相等短路：store 复用未变 NoteRow / NotePlaintext 对象引用，
  // 否则每次保存都要对全库逐条 JSON.stringify（O(N × 单条体积)）
  if (a === b) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}

async function keysWithPrefix(prefix: string): Promise<string[]> {
  const all = (await keys()) as string[];
  return all.filter((k): k is string => typeof k === 'string' && k.startsWith(prefix));
}

/** 把明文条目逐条加密写入（供迁移与增量写复用） */
async function writePlainEntries(
  plain: Map<string, NotePlaintext>,
  localKey: Uint8Array
): Promise<void> {
  const pairs = await Promise.all(
    [...plain.entries()].map(
      async ([id, pt]): Promise<[string, Ciphertext]> => [
        PLAIN_PREFIX + id,
        await encryptString(localKey, JSON.stringify(pt), 1),
      ]
    )
  );
  if (pairs.length) await setMany(pairs);
}

/**
 * 一次性升级：旧版整表 key → 按条 key。
 *
 * 旧明文是**整体加密**的一个 blob，迁移时要解密再逐条重加密（一次性成本）；
 * 无 localKey 时直接丢弃旧明文（锁定态本就不该留存，解锁后会重新落盘）。
 */
async function ensureLegacyMigrated(localKey: Uint8Array | null): Promise<void> {
  if (legacyChecked) return;
  legacyChecked = true;

  const legacyNotes = await get<unknown>(KEYS.notes);
  if (Array.isArray(legacyNotes)) {
    const arr = legacyNotes as [string, NoteRow][];
    const pairs: Array<[string, NoteRow]> = arr.map(([id, row]) => [NOTE_PREFIX + id, row]);
    if (pairs.length) await setMany(pairs);
    await del(KEYS.notes);
    // 用旧表内容作为"已落盘"基线，避免紧接着的 cacheNotes 把同批数据再写一遍
    if (!writtenNotes) writtenNotes = new Map(arr);
  }

  const legacyPlain = await get<unknown>(KEYS.notesPlain);
  if (legacyPlain !== undefined) {
    if (localKey && isCiphertext(legacyPlain)) {
      try {
        const json = await decryptString(localKey, legacyPlain);
        const plain = new Map(JSON.parse(json) as [string, NotePlaintext][]);
        await writePlainEntries(plain, localKey);
        if (!writtenPlain) writtenPlain = plain;
      } catch {
        // 密钥不匹配/数据损坏：放弃旧明文（绝不降级为明文）
      }
    }
    await del(KEYS.notesPlain);
  }
}

/**
 * 缓存笔记。密文行直接存储；明文仅在提供 localKey 时加密存储，
 * 无 localKey 时清除旧明文缓存（不落明文）。
 */
export async function cacheNotes(
  notes: Map<string, NoteRow>,
  plain: Map<string, NotePlaintext>,
  localKey?: Uint8Array
): Promise<void> {
  await ensureLegacyMigrated(localKey ?? null);

  // ---- 密文行：只写新增/变化，删除已消失的 ----
  const prevNotes = writtenNotes ?? new Map<string, NoteRow>();
  const notePuts: Array<[string, NoteRow]> = [];
  const noteDels: string[] = [];
  for (const [id, row] of notes) {
    const old = prevNotes.get(id);
    if (!old || !sameJson(old, row)) notePuts.push([NOTE_PREFIX + id, row]);
  }
  for (const id of prevNotes.keys()) {
    if (!notes.has(id)) noteDels.push(NOTE_PREFIX + id);
  }
  if (notePuts.length) await setMany(notePuts);
  if (noteDels.length) await delMany(noteDels);

  // ---- 明文：同样按条增量 ----
  if (localKey) {
    const prevPlain = writtenPlain ?? new Map<string, NotePlaintext>();
    const changed: Array<[string, NotePlaintext]> = [];
    for (const [id, pt] of plain) {
      const old = prevPlain.get(id);
      if (!old || !sameJson(old, pt)) changed.push([id, pt]);
    }
    const plainDels: string[] = [];
    for (const id of prevPlain.keys()) {
      if (!plain.has(id)) plainDels.push(PLAIN_PREFIX + id);
    }
    if (changed.length) {
      const pairs = await Promise.all(
        changed.map(
          async ([id, pt]): Promise<[string, Ciphertext]> => [
            PLAIN_PREFIX + id,
            await encryptString(localKey, JSON.stringify(pt), 1),
          ]
        )
      );
      await setMany(pairs);
    }
    if (plainDels.length) await delMany(plainDels);
    writtenPlain = new Map(plain);
  } else {
    const existing = await keysWithPrefix(PLAIN_PREFIX);
    if (existing.length) await delMany(existing);
    writtenPlain = null;
  }

  writtenNotes = new Map(notes);
}

/**
 * 读取缓存。明文缓存是 localDEK 加密的 Ciphertext，需 localKey 解密；
 * 无密钥或解密失败（密钥不匹配 / 旧明文格式）时返回空明文（不降级为明文泄露）。
 */
export async function loadCachedNotes(localKey?: Uint8Array): Promise<{
  notes: Map<string, NoteRow>;
  plain: Map<string, NotePlaintext>;
}> {
  await ensureLegacyMigrated(localKey ?? null);

  const [noteKeys, plainKeys] = await Promise.all([
    keysWithPrefix(NOTE_PREFIX),
    keysWithPrefix(PLAIN_PREFIX),
  ]);

  const noteRows = await getMany<NoteRow | undefined>(noteKeys);
  const notes = new Map<string, NoteRow>();
  noteKeys.forEach((_k, i) => {
    const row = noteRows[i];
    if (row && typeof row === 'object' && typeof row.id === 'string') {
      notes.set(row.id, row);
    }
  });

  const plain = new Map<string, NotePlaintext>();
  if (localKey && plainKeys.length) {
    const blobs = await getMany<Ciphertext | undefined>(plainKeys);
    for (let i = 0; i < plainKeys.length; i++) {
      const blob = blobs[i];
      if (!blob || !isCiphertext(blob)) continue;
      const id = plainKeys[i]!.slice(PLAIN_PREFIX.length);
      try {
        const json = await decryptString(localKey, blob);
        plain.set(id, JSON.parse(json) as NotePlaintext);
      } catch {
        // 单条解密失败：跳过该条，不影响其余（不降级为明文）
      }
    }
  }

  // 读到的就是已落盘内容，作为增量基线：否则重启后第一次保存仍会全量重写，
  // 恰好抵消按条存储带来的写放大收益。
  writtenNotes = new Map(notes);
  writtenPlain = localKey ? new Map(plain) : null;

  return {
    notes,
    plain,
  };
}

// ========== 文件夹 ==========

export async function cacheFolders(folders: Folder[]): Promise<void> {
  await set(KEYS.folders, folders);
}

export async function loadCachedFolders(): Promise<Folder[]> {
  const folders = await get<Folder[]>(KEYS.folders);
  return folders ?? [];
}

// ========== 清空 ==========

export async function clearCache(): Promise<void> {
  // 按条 key 也要清（旧版只删整表 key，升级后会残留）
  const [noteKeys, plainKeys] = await Promise.all([
    keysWithPrefix(NOTE_PREFIX),
    keysWithPrefix(PLAIN_PREFIX),
  ]);
  await delMany([...noteKeys, ...plainKeys, KEYS.notes, KEYS.notesPlain, KEYS.folders]);
  writtenNotes = null;
  writtenPlain = null;
  // 缓存已全清，没有可迁移的旧数据；重置标志让后续访问重新走一次检查
  legacyChecked = false;
}

/** 锁定/登出时清掉明文缓存（保留密文行，加速下次解锁加载） */
export async function clearPlainCache(): Promise<void> {
  const plainKeys = await keysWithPrefix(PLAIN_PREFIX);
  await Promise.all([...plainKeys, KEYS.notesPlain].map((k) => del(k)));
  writtenPlain = null;
}

// ========== 容量监控（P0-1 防坑：IndexedDB 无限增长会导致 QuotaExceededError） ==========

/**
 * 获取 IndexedDB 存储用量估算
 * @returns usage(bytes) / quota(bytes) / usagePercent(0-100)
 */
export async function getStorageUsage(): Promise<{
  usage: number;
  quota: number;
  usagePercent: number;
}> {
  if (!navigator.storage?.estimate) {
    return { usage: 0, quota: 0, usagePercent: 0 };
  }
  const est = await navigator.storage.estimate();
  const usage = est.usage ?? 0;
  const quota = est.quota ?? 0;
  return {
    usage,
    quota,
    usagePercent: quota > 0 ? Math.round((usage / quota) * 100) : 0,
  };
}

/**
 * 轻量清理：清离线队列 / 诊断日志 / 历史遗留的自动备份 key，保留笔记与文件夹本身
 * 用于设置页"清理缓存"按钮
 */
export async function cleanupCache(): Promise<{ cleared: string[] }> {
  const cleared: string[] = [];
  // 离线队列（失败请求重试数据）
  const { clear } = await import('./offline-queue');
  await clear();
  cleared.push('offline-queue');
  // 诊断日志（环形缓冲上限 1000 条；这里是整体清空，为下次导出留干净现场）
  const { clearLogs } = await import('./diagnostics');
  await clearLogs();
  cleared.push('diagnostics');
  // 历史遗留的自动备份 key（明文备份写入方已删除，这里只负责抹掉残留）
  const { clearAutoBackups } = await import('./auto-backup');
  await clearAutoBackups();
  cleared.push('auto-backups');
  return { cleared };
}
