/**
 * 首次使用初始化（与 web 端 data-slice.ensureDefaultContent 语义一致，幂等）：
 * 1. 无任何文件夹时创建默认文件夹「关于尘渊笔记」+ 引导笔记
 * 2. 历史未分类笔记（folderId=null 且未删除）迁入默认文件夹
 *    ——「未分类」已从产品移除，笔记必须归属文件夹
 */

import { type DataRepository, DEFAULT_FOLDER_NAME, INTRO_NOTE_CONTENT } from '@dustnote/shared';
import { packEnvelope } from './envelope';

/**
 * @param snapshot 调用方刚完成的 loadAll 快照（避免二次全量加载）
 */
/**
 * 并发单飞：列表页 useEffect 与 useFocusEffect 会同时触发 load(),
 * 两个 ensureDefaultContent 并发时都读到「0 文件夹」并各建一份——
 * 真机实锤的「初始文件夹/笔记创建两份」根因。并发调用共享同一 Promise;
 * 串行重入由 folders>0 检查挡住(调用方每次传入的都是新快照)。
 */
let inFlight: Promise<void> | null = null;

export async function ensureDefaultContent(
  repo: DataRepository,
  masterKey: Uint8Array | null,
  snapshot: {
    folders?: Array<{ id: string }>;
    notes?: Array<{ id: string; folderId: string | null; deletedAt: string | null }>;
  }
): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = runEnsure(repo, masterKey, snapshot).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function runEnsure(
  repo: DataRepository,
  masterKey: Uint8Array | null,
  snapshot: {
    folders?: Array<{ id: string }>;
    notes?: Array<{ id: string; folderId: string | null; deletedAt: string | null }>;
  }
): Promise<void> {
  if (!masterKey) return;
  if ((snapshot.folders ?? []).length > 0) return;

  const folderId = await repo.createFolder({ name: DEFAULT_FOLDER_NAME, parentId: null });
  // 迁移历史未分类笔记（先迁移再建引导笔记）
  for (const n of snapshot.notes ?? []) {
    if (!n.deletedAt && !n.folderId) {
      try {
        await repo.moveNote(n.id, folderId);
      } catch {
        /* 单条失败不阻塞初始化 */
      }
    }
  }
  const ciphertext = await packEnvelope(masterKey, {
    title: DEFAULT_FOLDER_NAME,
    content: INTRO_NOTE_CONTENT,
    tags: [],
  });
  await repo.createNote({
    ciphertext,
    keyVersion: 1,
    isPinned: false,
    isFavorite: false,
    folderId,
  });
}
