/**
 * 备份文件形状识别与归一化（跨端互导，shared 单一实现）
 *
 * 仓库里实际存在三种「备份」JSON，且都自称 dustnote-backup.v1 / version 2.0.0：
 *  1. web / 桌面端「全量备份」——明文笔记（图片已内联为 data URL）+ folders
 *  2. DataRepository 契约（mobile / 小程序 / client-core 的 exportBackup）——密文 NoteRow[]
 *  3. 服务端 GET /export/backup——密文 NoteRow[] + user 块
 *
 * 三者字段不兼容。此前 web 端只导出 1，而导入侧只认 .txt/.md/.docx，
 * 于是「全量备份」导出来的文件自己导不回来（P0-3 号称的「可在另一设备完整恢复」
 * 实际不成立）。本模块把三种形状统一识别，导入侧据此分流恢复。
 *
 * 放在 shared 的理由：形状判定必须跨端一致，否则同一份备份在不同端会得到不同
 * 结论。mobile / 小程序的导入侧此前只检查 `Array.isArray(notes)`，会把 web 明文
 * 备份（无 ciphertext）当成密文契约写进本地库——解密必失败，且写入前已
 * clearBusinessData，原始数据一并丢失。
 */

import type { BackupPayload } from './repository.js';
import type { Folder, Preferences, Tag } from './types.js';

/** web 自有全量备份的笔记项（明文；图片已在导出时内联） */
export interface WebBackupNote {
  id: string;
  title: string;
  content: string;
  tags: string[];
  isPinned: boolean;
  isFavorite: boolean;
  folderId?: string | null;
}

export interface WebBackupPayload {
  format: 'dustnote-backup.v1';
  exportedAt: string;
  noteCount?: number;
  folders: Folder[];
  notes: WebBackupNote[];
}

export type DetectedBackup =
  | { kind: 'web'; payload: WebBackupPayload }
  | { kind: 'repository'; payload: BackupPayload };

/** 恢复副作用面：由 store 结构性地满足，便于单测替换 */
export interface WebBackupRestoreSink {
  clearBusinessData(): Promise<void>;
  createFolder(name: string, opts?: { parentId?: string | null }): Promise<string>;
  createNote(folderId?: string | null): Promise<string>;
  updateNote(
    id: string,
    patch: {
      title: string;
      content: string;
      tags: string[];
      isPinned?: boolean;
      isFavorite?: boolean;
    }
  ): Promise<void>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isPlaintextNoteArray(v: unknown): v is WebBackupNote[] {
  return (
    Array.isArray(v) &&
    v.every(
      (n) =>
        isRecord(n) &&
        typeof n.id === 'string' &&
        typeof n.title === 'string' &&
        typeof n.content === 'string' &&
        Array.isArray(n.tags)
    )
  );
}

function isCiphertextNoteArray(v: unknown): boolean {
  return (
    Array.isArray(v) &&
    v.every((n) => isRecord(n) && typeof n.id === 'string' && typeof n.ciphertext === 'string')
  );
}

/**
 * 把「密文 NoteRow[]」形状的备份（DataRepository 契约 / 服务端导出）归一为
 * BackupPayload。缺字段按安全默认值兜底，缺 id/ciphertext 的直接判为不是备份。
 */
export function toRepositoryBackup(data: Record<string, unknown>): BackupPayload | null {
  if (!isCiphertextNoteArray(data.notes)) return null;
  const exportedAt =
    typeof data.exportedAt === 'string' ? data.exportedAt : new Date().toISOString();
  return {
    version: typeof data.version === 'string' ? data.version : '2.0.0',
    exportedAt,
    notes: (data.notes as Array<Record<string, unknown>>).map((n) => ({
      id: n.id as string,
      ciphertext: n.ciphertext as string,
      keyVersion: typeof n.keyVersion === 'number' ? n.keyVersion : 1,
      isPinned: !!n.isPinned,
      isFavorite: !!n.isFavorite,
      deletedAt: typeof n.deletedAt === 'string' ? n.deletedAt : null,
      version: typeof n.version === 'number' ? n.version : 1,
      clientUpdatedAt: typeof n.clientUpdatedAt === 'string' ? n.clientUpdatedAt : exportedAt,
      serverUpdatedAt: typeof n.serverUpdatedAt === 'string' ? n.serverUpdatedAt : exportedAt,
      folderId: typeof n.folderId === 'string' ? n.folderId : null,
    })),
    folders: Array.isArray(data.folders) ? (data.folders as Folder[]) : [],
    tags: Array.isArray(data.tags) ? (data.tags as Tag[]) : [],
    preferences: isRecord(data.preferences) ? (data.preferences as unknown as Preferences) : null,
    source: data.source === 'standalone' ? 'standalone' : 'online',
  };
}

/** 识别备份形状；不是备份（普通笔记 JSON / 随便一个对象）返回 null */
export function detectBackup(data: unknown): DetectedBackup | null {
  if (!isRecord(data)) return null;
  // 先认 web 自有形状：notes 里是明文 title/content
  if (data.format === 'dustnote-backup.v1' && isPlaintextNoteArray(data.notes)) {
    return {
      kind: 'web',
      payload: {
        format: 'dustnote-backup.v1',
        exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : '',
        noteCount: typeof data.noteCount === 'number' ? data.noteCount : data.notes.length,
        folders: Array.isArray(data.folders) ? (data.folders as Folder[]) : [],
        notes: data.notes,
      },
    };
  }
  // 再认密文形状（repo 契约 + 服务端导出共用同构的 notes 行）
  const repo = toRepositoryBackup(data);
  if (repo) return { kind: 'repository', payload: repo };
  return null;
}

/**
 * 恢复 web 明文备份：先清后建，文件夹按层推进（父先建，子引用新 id）。
 *
 * 文件夹 id 是建时新生成的，备份里的 id 只用于还原层级关系；父引用缺失或成环
 * 时**放弃剩余文件夹**而不是死循环——宁可少一层归属，也不能卡住恢复。
 */
export async function restoreWebBackup(
  payload: WebBackupPayload,
  sink: WebBackupRestoreSink
): Promise<void> {
  await sink.clearBusinessData();

  const idMap = new Map<string, string>();
  const remaining = [...payload.folders];
  while (remaining.length > 0) {
    const before = remaining.length;
    for (let i = remaining.length - 1; i >= 0; i--) {
      const folder = remaining[i]!;
      if (folder.parentId && !idMap.has(folder.parentId)) continue;
      const parentId = folder.parentId ? (idMap.get(folder.parentId) ?? null) : null;
      const newId = await sink.createFolder(folder.name, { parentId });
      idMap.set(folder.id, newId);
      remaining.splice(i, 1);
    }
    if (remaining.length === before) break;
  }

  for (const note of payload.notes) {
    const folderId = note.folderId ? (idMap.get(note.folderId) ?? null) : null;
    const id = await sink.createNote(folderId);
    await sink.updateNote(id, {
      title: note.title,
      content: note.content,
      tags: note.tags,
      isPinned: note.isPinned,
      isFavorite: note.isFavorite,
    });
  }
}
