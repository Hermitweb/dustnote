/**
 * Data Slice — 笔记/文件夹/模板 CRUD、导航、UI 临时状态
 */

import type { StateCreator } from 'zustand';
import {
  type Template,
  type Preferences,
  type UpdateFolderInput,
  decryptString,
  PRESET_TEMPLATES,
  fillTemplatePlaceholders,
  noteAad,
  ApiException,
  DEFAULT_FOLDER_NAME,
  INTRO_NOTE_TITLE,
  INTRO_NOTE_CONTENT,
  normalizeFont,
  normalizeDensity,
} from '@dustnote/shared';
import { encryptNote, decryptNote, parseEnvelope } from '@dustnote/client-core';
import type { StoreState } from '../store';
import type { NoteRow, NotePlaintext, Folder, ViewMode } from '../store-types';
import { savePrefs } from '../store-types';
import {
  isTransientNetworkError,
  runOrEnqueue,
  api,
  cacheNotesLocal,
  deriveLocalKey,
} from '../store-helpers';
import { randomUuid } from '../device';
import { cacheFolders, loadCachedNotes, loadCachedFolders } from '../db';
import i18n, { LANGUAGE_STORAGE_KEY } from '../i18n';
import { applyTheme, applyTypography } from '../theme';
import { toast } from '../toast';

/**
 * F8：所有写路径的 folderId 归一——虚拟 id（UNFILED_ID）/已删除/不存在的 id
 * 一律归一为 null（落「未分类」,UI 可见可再归档）。单机模式无 FK 校验,
 * 不归一会落库成仅搜索可达的不可见笔记或孤儿文件夹。
 */
function resolveFolderId(folderId: string | null | undefined, folders: Folder[]): string | null {
  if (folderId == null) return null;
  return folders.some((f) => f.id === folderId) ? folderId : null;
}
/**
 * 并发单飞：ensureDefaultContent 可能在 unlocked effect 重入/StrictMode
 * 双跑时并发执行,都读到「0 文件夹」会各建一份初始内容。并发调用共享
 * 同一 Promise;串行重入由 store 内 folders 实时状态检查挡住。
 */
let ensureInFlight: Promise<void> | null = null;
export interface DataSlice {
  notes: Map<string, NoteRow>;
  notesPlain: Map<string, NotePlaintext>;
  folders: Folder[];
  templates: Template[];
  selectedNoteId: string | null;
  selectedFolderId: string | null;
  viewMode: ViewMode;
  /**
   * 舞台列表态最近一次解析出的有序笔记 id。
   * 详情态会卸载 NoteList，「‹ 3/11 ›」与 ←/→ 翻篇要的结果集因此必须活在 store 里，
   * 而不是活在组件里 —— 组件卸载即失忆。
   */
  stageOrder: string[];
  sidebarHidden: boolean;
  searchFocusToken: number;
  /**
   * 搜索框内容。原先是 Sidebar 的局部 state，但舞台的 search 态需要读它 ——
   * 「当前该显示什么」的事实必须只有一个来源，否则状态机与界面会各说各话。
   */
  searchQuery: string;
  /**
   * 导航轨标签段当前选中的标签（null = 不按标签过滤）。
   * 与文件夹同级：都是「看哪一堆笔记」的范围，所以互斥而不是叠加 ——
   * 叠起来会出现「这个文件夹里的这个标签」这种没人能预测的空集合。
   */
  selectedTag: string | null;
  /**
   * 正在被拖动的笔记 id（两栏合并后没有"拖到第三列的文件夹上"这回事，
   * 投放目标改成导航轨的文件夹行，见 §2.1「合并的代价与对策」）。
   */
  dragNoteId: string | null;
  /**
   * 下一次进入详情时进编辑（新建笔记 / 从模板新建）。除这两条路径外，
   * 任何入口点开笔记都默认只读预览——编辑必须显式点「编辑」。
   */
  openNoteInEdit: boolean;

  loadAll: () => Promise<void>;
  /**
   * 增量同步（性能）：按 since 水位只拉服务端变化的行，与本地合并。
   * 断线重连 / 定期对账用——替代全量 loadAll（整库传输 + 全库解密）的
   * 高频路径。无本地数据（首次解锁）或异常时回退全量 loadAll。
   */
  syncSince: () => Promise<void>;
  /**
   * WS 增量同步（技术债清理）：只拉取变化的单条笔记并合并,避免 note_changed
   * 广播触发全量 loadAll（整库拉取 + 全量解密）。取不到（404/网络异常）时
   * 回退全量 loadAll 兜底。
   */
  applyRemoteNoteChanges: (batch: Array<[string, string]>) => Promise<void>;
  /** 首次使用初始化：默认文件夹 + 引导笔记 + 未分类笔记迁移（幂等） */
  ensureDefaultContent: () => Promise<void>;
  createNote: (folderId?: string | null) => Promise<string>;
  createNoteFromTemplate: (templateId: string, folderId?: string | null) => Promise<string>;
  updateNote: (
    id: string,
    patch: Partial<NotePlaintext> & { isPinned?: boolean; isFavorite?: boolean }
  ) => Promise<void>;
  moveNote: (id: string, folderId: string | null) => Promise<void>;
  deleteNote: (id: string) => Promise<void>;
  selectNote: (id: string | null, opts?: { preview?: boolean }) => void;
  setSearchQuery: (q: string) => void;
  selectFolder: (id: string | null) => void;
  setViewMode: (mode: ViewMode) => void;
  toggleSidebar: () => void;
  focusSearch: () => void;
  setStageOrder: (ids: string[]) => void;
  setSelectedTag: (tag: string | null) => void;
  setDragNoteId: (id: string | null) => void;
  createFolder: (
    name: string,
    opts?: {
      parentId?: string | null;
      branch?: 'work' | 'personal' | null;
      icon?: string | null;
    }
  ) => Promise<string>;
  deleteFolder: (id: string) => Promise<void>;
  renameFolder: (id: string, name: string) => Promise<void>;
  updateFolder: (id: string, patch: UpdateFolderInput) => Promise<void>;
  moveFolder: (id: string, parentId: string | null) => Promise<void>;
  /** 侧栏「手动排序」：按给定顺序重排同一父级下的文件夹（写回 sortOrder） */
  reorderFolders: (parentId: string | null, orderedIds: string[]) => Promise<void>;
  permanentDeleteNote: (id: string) => Promise<void>;
  emptyTrash: () => Promise<void>;
  restoreNote: (id: string) => Promise<void>;
  loadTemplates: () => Promise<void>;
  saveAsTemplate: (name: string, plain: NotePlaintext) => Promise<void>;
  updateTemplate: (
    id: string,
    patch: { name?: string; description?: string; icon?: string }
  ) => Promise<void>;
  deleteTemplate: (id: string) => Promise<void>;
}

/**
 * loadAll 并发单飞:解锁 effect 双跑(StrictMode)/WS 防抖重入时避免
 * 双份全量拉取+全库解密。
 */
let loadAllInFlight: Promise<void> | null = null;

/**
 * 批量解密（性能）：逐条 await 是串行链，几百条笔记的启动解密成本 = N × 单条
 * 耗时。crypto 原语（AES-GCM / HKDF）都是 CPU 型，分块并行把链式等待摊成
 * 块内并发，实测数量级不变但墙钟时间近似除以块数。
 * 解密失败的条目按既有口径落「解密失败」占位，不阻塞其余笔记。
 */
async function decryptRowsInParallel(
  rows: NoteRow[],
  prevNotes: Map<string, NoteRow>,
  prevPlain: Map<string, NotePlaintext>,
  masterKey: Uint8Array | null,
  userId: string | null
): Promise<Map<string, NotePlaintext>> {
  const plain = new Map<string, NotePlaintext>();
  const CHUNK = 24;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    // 块内并发，块间串行：避免一次提交几千个 Promise 挤爆微任务队列
    await Promise.all(
      chunk.map(async (n) => {
        // 密文未变则复用明文（增量解密：把 O(全库) 解密降为 O(实际变化数)）
        const prev = prevNotes.get(n.id);
        if (prev && prev.ciphertext === n.ciphertext) {
          const reused = prevPlain.get(n.id);
          if (reused) {
            plain.set(n.id, reused);
            return;
          }
        }
        if (masterKey) {
          try {
            const envelope = parseEnvelope(n.ciphertext);
            plain.set(n.id, await decryptNote(masterKey, envelope, noteAad(n.id, userId ?? '')));
            return;
          } catch {
            /* fall through to placeholder */
          }
        }
        plain.set(n.id, {
          title: i18n.t('history.decrypt_fail'),
          content: '',
          tags: [],
        });
      })
    );
  }
  return plain;
}

export const createDataSlice: StateCreator<StoreState, [], [], DataSlice> = (set, get) => ({
  notes: new Map(),
  notesPlain: new Map(),
  folders: [],
  templates: PRESET_TEMPLATES,
  selectedNoteId: null,
  openNoteInEdit: false,
  selectedFolderId: null,
  viewMode: 'overview',
  stageOrder: [],
  sidebarHidden: false,
  searchFocusToken: 0,
  searchQuery: '',
  selectedTag: null,
  dragNoteId: null,

  async loadAll(): Promise<void> {
    // 单飞:并发调用(StrictMode 双跑/WS 重入)共享同一次全量拉取+解密
    if (loadAllInFlight) return loadAllInFlight;
    loadAllInFlight = (async () => {
      const { mode, repository } = get();

      if (mode === 'standalone' && repository) {
        const snapshot = await repository.loadAll();
        const notesMap = new Map<string, NoteRow>(snapshot.notes.map((n: NoteRow) => [n.id, n]));
        set({ notes: notesMap, folders: snapshot.folders } as Partial<StoreState>);
        if (snapshot.preferences) {
          const merged = { ...get().preferences, ...snapshot.preferences };
          set({ preferences: merged } as Partial<StoreState>);
          if (snapshot.preferences.language) {
            localStorage.setItem(LANGUAGE_STORAGE_KEY, snapshot.preferences.language);
            void i18n.changeLanguage(snapshot.preferences.language);
          }
        }
        const masterKey = get().masterKey;
        if (masterKey) {
          const plain = await decryptRowsInParallel(
            snapshot.notes,
            new Map(),
            new Map(),
            masterKey,
            get().userId
          );
          // 锁定中止:masterKey 已清零(自动锁屏/pagehide)则丢弃解密结果,
          // 避免锁定态下整库明文重新驻留内存
          if (!get().masterKey) return;
          set({ notesPlain: plain } as Partial<StoreState>);
        }
        set({ templates: PRESET_TEMPLATES } as Partial<StoreState>);
        return;
      }

      try {
        const localKey = (await deriveLocalKey(get().masterKey)) ?? undefined;
        const [cachedNotes, cachedFolders] = await Promise.all([
          loadCachedNotes(localKey),
          loadCachedFolders(),
        ]);
        if (cachedNotes.notes.size > 0 || cachedFolders.length > 0) {
          set({
            notes: cachedNotes.notes,
            notesPlain: cachedNotes.plain,
            folders: cachedFolders,
          } as Partial<StoreState>);
        }
      } catch {
        /* cache read failed, continue to network */
      }

      try {
        const a = api();
        // 游标分页循环（H3）：服务端单页上限 500,必须循环拉到 hasMore=false
        // 才算全量——此前单发一次请求,>500 条笔记时最旧的会从 UI 消失
        const [firstPage, foldersRes, templatesRes, prefsRes] = await Promise.all([
          a.get<{ notes: NoteRow[]; hasMore?: boolean; nextCursor?: string | null }>(
            '/notes?includeDeleted=1'
          ),
          a.get<{ folders: Folder[] }>('/folders'),
          a.get<{ templates: Template[] }>('/templates'),
          // 偏好设置跨设备同步：此前联机模式只 PATCH 不 GET，换设备后仍用本机默认值。
          // 失败不阻塞主流程（返回 null 时保持本地偏好）；Promise.resolve 兼容测试桩
          // 未实现该端点时返回 undefined 的情况。
          Promise.resolve()
            .then(() => a.get<Preferences>('/preferences'))
            .catch(() => null),
        ]);
        let allNotes: NoteRow[] = firstPage.notes;
        let cursor: string | null = firstPage.nextCursor ?? null;
        // 防御性上限：500 条/页 × 200 页 = 10 万条,防服务端异常导致的死循环
        for (let page = 0; page < 200 && cursor; page++) {
          const next = await a.get<{
            notes: NoteRow[];
            hasMore?: boolean;
            nextCursor?: string | null;
          }>(`/notes?includeDeleted=1&cursor=${encodeURIComponent(cursor)}`);
          allNotes = allNotes.concat(next.notes);
          cursor = next.nextCursor ?? null;
        }
        if (cursor) {
          // 触顶即截断：静默少数据比死循环更危险（用户以为笔记丢了）。留痕可查。
          console.warn(
            '[loadAll] note pagination hit the 200-page safety cap; list may be incomplete'
          );
        }
        const notesRes = { notes: allNotes };
        // 增量解密（技术债：WS note_changed 触发的全量 loadAll 会整库重解密）：
        // 先取旧快照，密文未变的笔记直接复用已有明文，把 O(全库) 解密降为
        // O(实际变化数)。注意必须在 set 覆盖 notes 之前取。
        const prevNotes = get().notes;
        const prevPlain = get().notesPlain;
        set({
          notes: new Map(notesRes.notes.map((n: NoteRow) => [n.id, n])),
          folders: foldersRes.folders,
          // 服务端 templates 表可能未 seed 预设（返回空数组）——必须与预设合并,
          // 空数组 ?? 兜底不生效（?? 只认 null/undefined）,曾致联机模式模板空白。
          // 但服务端返回的列表**含预设行**（GET /templates 的 is_preset=1 分支）,
          // 不滤掉就会和 bundled 预设撞 id：模板选择器出现重复磁贴 + React key
          // 冲突，且同名项永远命中 bundled 副本。只取自定义行,与小程序口径一致。
          templates: [
            ...PRESET_TEMPLATES,
            ...(templatesRes.templates ?? []).filter((t) => !t.isPreset),
          ],
        } as Partial<StoreState>);

        // 服务端偏好合并（跨设备同步）：与单机分支 `{...local, ...snapshot}` 同一口径，
        // 服务端为准；历史 font:'lxgw' 归一为 system 后立即生效（主题/排版/语言），
        // 且只读不写——避免读路径再发 PATCH。
        if (prefsRes) {
          const merged = {
            ...get().preferences,
            ...prefsRes,
            font: normalizeFont(prefsRes.font),
            density: normalizeDensity(prefsRes.density),
          };
          savePrefs(merged);
          set({ preferences: merged } as Partial<StoreState>);
          applyTheme(merged.theme, merged.mode);
          applyTypography(merged.font, merged.density);
          if (prefsRes.language && prefsRes.language !== i18n.language) {
            localStorage.setItem(LANGUAGE_STORAGE_KEY, prefsRes.language);
            void i18n.changeLanguage(prefsRes.language);
          }
        }

        const masterKey = get().masterKey;
        if (masterKey) {
          const plain = await decryptRowsInParallel(
            notesRes.notes,
            prevNotes,
            prevPlain,
            masterKey,
            get().userId
          );
          // 锁定中止:同上,防止锁后明文重新驻留
          if (!get().masterKey) return;
          set({ notesPlain: plain } as Partial<StoreState>);

          try {
            await cacheNotesLocal(get().notes, plain, () => get().masterKey);
            await cacheFolders(foldersRes.folders);
          } catch {
            /* cache write failed, not critical */
          }
        }
      } catch (err) {
        if (get().notes.size === 0) throw err;
        if (isTransientNetworkError(err)) {
          set({ isOnline: false } as Partial<StoreState>);
        }
        // 失败兜底：仅在**从未加载过模板**时退回预设列表。已有模板（含用户自定义）
        // 保持不动——此前无条件重置会让一次网络抖动就把自定义模板从 UI 抹掉。
        if (get().templates.length === 0) {
          set({ templates: PRESET_TEMPLATES } as Partial<StoreState>);
        }
      }
    })().finally(() => {
      loadAllInFlight = null;
    });
    return loadAllInFlight;
  },

  async syncSince(): Promise<void> {
    const { mode, masterKey } = get();
    // 单机模式没有服务端水位可对账；无本地数据（首次解锁/清缓存）时增量
    // 没有合并基底,都回退全量 loadAll。
    if (mode !== 'online' || get().notes.size === 0) {
      await get().loadAll();
      return;
    }
    // 水位：本地已知行的最大 serverUpdatedAt。服务端 `server_updated_at > since`
    // 严格大于,因此 since 取当前最大值不会重复拉取已同步条目。
    // 水位不持久化:下次会话首次走 loadAll 重建全量,幂等且无漂移风险。
    let since = '';
    for (const n of get().notes.values()) {
      if (n.serverUpdatedAt > since) since = n.serverUpdatedAt;
    }
    if (!since) {
      await get().loadAll();
      return;
    }

    try {
      const a = api();
      // since 游标分页：变化集通常很小,多数情况一页即完
      const changed: NoteRow[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 50; page++) {
        const qs: string = `since=${encodeURIComponent(since)}${
          cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
        }`;
        const res = await a.get<{
          notes: NoteRow[];
          hasMore?: boolean;
          nextCursor?: string | null;
        }>(`/notes?${qs}`);
        changed.push(...res.notes);
        cursor = res.nextCursor ?? null;
        if (!cursor) break;
      }
      if (cursor) {
        // 触顶即走全量兜底：增量语义损坏时不能拿截断集当真相
        await get().loadAll();
        return;
      }

      // 与本地合并：since 返回的行含 deleted_at（软删行也在变化集里）
      const notes = new Map(get().notes);
      const toDecrypt: NoteRow[] = [];
      for (const row of changed) {
        const prev = notes.get(row.id);
        if (
          prev &&
          prev.ciphertext === row.ciphertext &&
          prev.serverUpdatedAt === row.serverUpdatedAt
        ) {
          continue; // 密文与水位都没动,跳过
        }
        notes.set(row.id, row);
        if (masterKey) toDecrypt.push(row);
      }

      const plain = new Map(get().notesPlain);
      if (toDecrypt.length > 0) {
        const decrypted = await decryptRowsInParallel(
          toDecrypt,
          new Map(),
          new Map(),
          masterKey,
          get().userId
        );
        for (const [id, pt] of decrypted) plain.set(id, pt);
      }

      // 锁定中止：锁后不回写明文
      if (!get().masterKey) return;
      set({ notes, notesPlain: plain } as Partial<StoreState>);
      void cacheNotesLocal(notes, plain, () => get().masterKey).catch(() => undefined);
    } catch {
      // 增量失败（网络/参数）：全量兜底,保证最终一致
      await get().loadAll();
    }
  },

  async applyRemoteNoteChanges(batch: Array<[string, string]>): Promise<void> {
    const { mode, masterKey } = get();
    // 单机模式没有 WS 广播来源；走到这里说明调用方判断有误,回退全量最稳
    if (mode !== 'online') {
      await get().loadAll();
      return;
    }
    const notes = new Map(get().notes);
    const plain = new Map(get().notesPlain);
    let needFullReload = false;

    for (const [noteId, op] of batch) {
      if (op === 'permanent_delete') {
        // 服务端已物理删除：本地直接移除,不必拉取（拉也只会 404）
        notes.delete(noteId);
        plain.delete(noteId);
        continue;
      }
      try {
        const row = await api().get<NoteRow>(`/notes/${noteId}`);
        const prev = notes.get(noteId);
        notes.set(noteId, row);
        // 密文未变则复用明文（与 loadAll 的增量解密同款）
        if (masterKey && (!prev || prev.ciphertext !== row.ciphertext || !plain.has(noteId))) {
          try {
            const envelope = parseEnvelope(row.ciphertext);
            plain.set(
              noteId,
              await decryptNote(masterKey, envelope, noteAad(noteId, get().userId ?? ''))
            );
          } catch {
            plain.set(noteId, {
              title: i18n.t('history.decrypt_fail'),
              content: '',
              tags: [],
            });
          }
        }
      } catch (err) {
        if (err instanceof ApiException && err.err.status === 404) {
          // 已被删除（永久删除或不再属于当前用户）：本地同步移除
          notes.delete(noteId);
          plain.delete(noteId);
          continue;
        }
        // 网络/其他异常：交给全量兜底,保证最终一致
        needFullReload = true;
        break;
      }
    }

    // 锁定中止（与 loadAll 同款）：锁后不回写明文
    if (!get().masterKey) return;
    set({ notes, notesPlain: plain } as Partial<StoreState>);
    void cacheNotesLocal(notes, plain, () => get().masterKey).catch(() => undefined);
    if (needFullReload) await get().loadAll();
  },

  async createNote(folderId: string | null = null): Promise<string> {
    const masterKey = get().masterKey;
    if (!masterKey) throw new Error(i18n.t('common.not_unlocked'));

    // 幽灵笔记根治:调用方(命令面板/快捷键/快速记事)未指定文件夹时
    // 回退到第一个文件夹;指定了但非法（虚拟 UNFILED_ID / 已被其他端删除）
    // 同样回退——单机模式无 FK 校验,落库即成仅搜索可达的不可见笔记（H-A/F8）
    const resolved = resolveFolderId(folderId, get().folders);
    let effectiveFolderId = resolved;
    if (effectiveFolderId == null) {
      const first = get().folders.find((f) => !f.parentId) ?? get().folders[0];
      effectiveFolderId = first ? first.id : null;
    }

    const noteId = randomUuid();
    const empty: NotePlaintext = {
      title: i18n.t('editor.new_note_default'),
      content: '',
      tags: [],
    };
    const { json: cipherJson } = await encryptNote(
      masterKey,
      empty,
      noteAad(noteId, get().userId ?? '')
    );

    const { mode, repository } = get();
    if (mode === 'standalone' && repository) {
      const id = await repository.createNote({
        id: noteId,
        ciphertext: cipherJson,
        keyVersion: 1,
        isPinned: false,
        isFavorite: false,
        folderId: effectiveFolderId,
      });
      const now = new Date().toISOString();
      // 本地 NoteRow 必须记 effectiveFolderId（H7）：发请求的是 fallback 后的值,
      // 本地 state 记原始入参会与真实归属分叉——当次会话文件夹树里找不到
      const note: NoteRow = {
        id,
        ciphertext: cipherJson,
        keyVersion: 1,
        isPinned: false,
        isFavorite: false,
        deletedAt: null,
        version: 1,
        clientUpdatedAt: now,
        serverUpdatedAt: now,
        folderId: effectiveFolderId,
      };
      const newNotes = new Map(get().notes);
      newNotes.set(id, note);
      const newPlain = new Map(get().notesPlain);
      newPlain.set(id, empty);
      set({
        notes: newNotes,
        notesPlain: newPlain,
        selectedNoteId: id,
        openNoteInEdit: true,
      } as Partial<StoreState>);
      return id;
    }

    const r = await api().post<{ id: string; serverUpdatedAt: string; version: number }>('/notes', {
      id: noteId,
      ciphertext: cipherJson,
      keyVersion: 1,
      isPinned: false,
      isFavorite: false,
      clientUpdatedAt: new Date().toISOString(),
      folderId: effectiveFolderId,
    });
    const note: NoteRow = {
      id: r.id,
      ciphertext: cipherJson,
      keyVersion: 1,
      isPinned: false,
      isFavorite: false,
      deletedAt: null,
      version: r.version,
      clientUpdatedAt: new Date().toISOString(),
      serverUpdatedAt: r.serverUpdatedAt,
      folderId: effectiveFolderId,
    };
    const newNotes = new Map(get().notes);
    newNotes.set(note.id, note);
    const newPlain = new Map(get().notesPlain);
    newPlain.set(note.id, empty);
    set({
      notes: newNotes,
      notesPlain: newPlain,
      selectedNoteId: note.id,
      openNoteInEdit: true,
    } as Partial<StoreState>);
    return note.id;
  },

  async createNoteFromTemplate(
    templateId: string,
    folderId: string | null = null
  ): Promise<string> {
    const masterKey = get().masterKey;
    if (!masterKey) throw new Error(i18n.t('common.not_unlocked'));
    const tpl = get().templates.find((t) => t.id === templateId);
    if (!tpl) throw new Error(i18n.t('templates.not_found'));

    let plainContent: string;
    if (tpl.isPreset) {
      plainContent = fillTemplatePlaceholders(tpl.content);
    } else {
      const envelope = parseEnvelope(tpl.content);
      const json = await decryptString(masterKey, envelope.payload);
      const pt = JSON.parse(json) as NotePlaintext;
      plainContent = fillTemplatePlaceholders(pt.content);
    }
    const firstLine = plainContent.split('\n')[0]?.trim() || '';
    const title = firstLine.replace(/^#+\s*/, '') || tpl.name;
    const plain: NotePlaintext = { title, content: plainContent, tags: [] };
    const noteId = randomUuid();
    const { json: cipherJson } = await encryptNote(
      masterKey,
      plain,
      noteAad(noteId, get().userId ?? '')
    );

    // 幽灵笔记根治（H7/F8）：模板路径此前完全没有 folderId fallback——
    // 「全部」视图未选文件夹时 TemplatePicker 传 null,服务端与本地都落无归属笔记
    const resolvedTpl = resolveFolderId(folderId, get().folders);
    let effectiveFolderId = resolvedTpl;
    if (effectiveFolderId == null) {
      const first = get().folders.find((f) => !f.parentId) ?? get().folders[0];
      effectiveFolderId = first ? first.id : null;
    }

    const { mode, repository } = get();
    if (mode === 'standalone' && repository) {
      const id = await repository.createNote({
        id: noteId,
        ciphertext: cipherJson,
        keyVersion: 1,
        isPinned: false,
        isFavorite: false,
        folderId: effectiveFolderId,
      });
      const now = new Date().toISOString();
      const note: NoteRow = {
        id,
        ciphertext: cipherJson,
        keyVersion: 1,
        isPinned: false,
        isFavorite: false,
        deletedAt: null,
        version: 1,
        clientUpdatedAt: now,
        serverUpdatedAt: now,
        folderId: effectiveFolderId,
      };
      const newNotes = new Map(get().notes);
      newNotes.set(id, note);
      const newPlain = new Map(get().notesPlain);
      newPlain.set(id, plain);
      set({
        notes: newNotes,
        notesPlain: newPlain,
        selectedNoteId: id,
        openNoteInEdit: true,
      } as Partial<StoreState>);
      return id;
    }

    const r = await api().post<{ id: string; serverUpdatedAt: string; version: number }>('/notes', {
      id: noteId,
      ciphertext: cipherJson,
      keyVersion: 1,
      isPinned: false,
      isFavorite: false,
      clientUpdatedAt: new Date().toISOString(),
      folderId: effectiveFolderId,
    });
    const note: NoteRow = {
      id: r.id,
      ciphertext: cipherJson,
      keyVersion: 1,
      isPinned: false,
      isFavorite: false,
      deletedAt: null,
      version: r.version,
      clientUpdatedAt: new Date().toISOString(),
      serverUpdatedAt: r.serverUpdatedAt,
      folderId: effectiveFolderId,
    };
    const newNotes = new Map(get().notes);
    newNotes.set(note.id, note);
    const newPlain = new Map(get().notesPlain);
    newPlain.set(note.id, plain);
    set({
      notes: newNotes,
      notesPlain: newPlain,
      selectedNoteId: note.id,
      openNoteInEdit: true,
    } as Partial<StoreState>);
    return note.id;
  },

  async updateNote(
    id: string,
    patch: Partial<NotePlaintext> & { isPinned?: boolean; isFavorite?: boolean }
  ): Promise<void> {
    const masterKey = get().masterKey;
    if (!masterKey) throw new Error(i18n.t('common.not_unlocked'));
    const note = get().notes.get(id);
    if (!note) return;

    const current = get().notesPlain.get(id);
    const isCorrupt = !current;
    if (
      (patch.title !== undefined || patch.content !== undefined || patch.tags !== undefined) &&
      isCorrupt
    ) {
      console.warn('skip updateNote for corrupt note', id);
      return;
    }
    const merged: NotePlaintext = {
      title: patch.title ?? current?.title ?? '',
      content: patch.content ?? current?.content ?? '',
      tags: patch.tags ?? current?.tags ?? [],
    };
    const { json: cipherJson } = await encryptNote(
      masterKey,
      merged,
      noteAad(id, get().userId ?? '')
    );

    const { mode, repository } = get();
    if (mode === 'standalone' && repository) {
      const version = await repository.updateNote(id, {
        ciphertext: cipherJson,
        keyVersion: 1,
        isPinned: patch.isPinned ?? note.isPinned,
        isFavorite: patch.isFavorite ?? note.isFavorite,
      });
      const newNotes = new Map(get().notes);
      newNotes.set(id, {
        ...note,
        ciphertext: cipherJson,
        version,
        isPinned: patch.isPinned ?? note.isPinned,
        isFavorite: patch.isFavorite ?? note.isFavorite,
      });
      const newPlain = new Map(get().notesPlain);
      newPlain.set(id, merged);
      set({ notes: newNotes, notesPlain: newPlain } as Partial<StoreState>);
      return;
    }

    const body = {
      ciphertext: cipherJson,
      keyVersion: 1,
      isPinned: patch.isPinned ?? note.isPinned,
      isFavorite: patch.isFavorite ?? note.isFavorite,
      clientUpdatedAt: new Date().toISOString(),
      version: note.version,
    };
    const newNotes = new Map(get().notes);
    newNotes.set(id, {
      ...note,
      ciphertext: cipherJson,
      isPinned: patch.isPinned ?? note.isPinned,
      isFavorite: patch.isFavorite ?? note.isFavorite,
    });
    const newPlain = new Map(get().notesPlain);
    newPlain.set(id, merged);
    set({ notes: newNotes, notesPlain: newPlain } as Partial<StoreState>);

    // 三方合并上下文:base=改动前明文(公共祖先),local=本次编辑结果——
    // 离线重放撞 409 时 SyncEngine 据此做字段级合并(此前无人填充,
    // 离线编辑被静默丢弃)
    const metadataOf = (
      p: NotePlaintext | undefined,
      meta: { isPinned: boolean; isFavorite: boolean }
    ) => ({
      id,
      plaintext: p ?? { title: '', content: '', tags: [] },
      isPinned: meta.isPinned,
      isFavorite: meta.isFavorite,
      deletedAt: null,
      folderId: note.folderId,
      clientUpdatedAt: new Date().toISOString(),
    });
    const ok = await runOrEnqueue(
      {
        method: 'PATCH',
        path: `/notes/${id}`,
        body,
        noteId: id,
        conflictCtx: {
          noteId: id,
          baseVersion: note.version,
          base: metadataOf(current, { isPinned: note.isPinned, isFavorite: note.isFavorite }),
          local: metadataOf(merged, {
            isPinned: patch.isPinned ?? note.isPinned,
            isFavorite: patch.isFavorite ?? note.isFavorite,
          }),
        },
      },
      async () => {
        try {
          const r = await api().patch<{ version: number; serverUpdatedAt: string }>(
            `/notes/${id}`,
            body
          );
          const nn = new Map(get().notes);
          const updated = nn.get(id);
          if (updated) {
            nn.set(id, { ...updated, version: r.version, serverUpdatedAt: r.serverUpdatedAt });
            set({ notes: nn } as Partial<StoreState>);
          }
        } catch (err: unknown) {
          // 409(version_mismatch):乐观锁撞车。此前不回写本地 version,
          // 后续每次保存都 409,该笔记保存链路实质瘫痪。这里拉取服务端
          // 最新 version,用「本地密文 + 服务端最新 version」重试一次
          // (本地编辑是用户最新意图,内容不被服务端覆盖);仍 409 则抛出
          if (!(err instanceof ApiException) || err.err.status !== 409) throw err;
          const fresh = await api().get<{ version: number }>(`/notes/${id}`);
          const retryBody = { ...body, version: fresh.version };
          const r2 = await api().patch<{ version: number; serverUpdatedAt: string }>(
            `/notes/${id}`,
            retryBody
          );
          const nn = new Map(get().notes);
          const updated = nn.get(id);
          if (updated) {
            nn.set(id, { ...updated, version: r2.version, serverUpdatedAt: r2.serverUpdatedAt });
            set({ notes: nn } as Partial<StoreState>);
          }
        }
      },
      () => get().refreshPendingCount()
    );
    if (!ok) set({ isOnline: false } as Partial<StoreState>);
    void cacheNotesLocal(get().notes, get().notesPlain, () => get().masterKey).catch(
      () => undefined
    );
  },

  async moveNote(id: string, folderId: string | null): Promise<void> {
    const note = get().notes.get(id);
    if (!note) return;
    // F8：目标归一（虚拟/已删 id → null）,否则单机模式落库成不可见笔记
    const target = resolveFolderId(folderId, get().folders);
    if (note.folderId === target) return;
    const { mode, repository } = get();
    if (mode === 'standalone' && repository) {
      await repository.moveNote(id, target);
      const newNotes = new Map(get().notes);
      newNotes.set(id, { ...note, folderId: target });
      set({ notes: newNotes } as Partial<StoreState>);
      return;
    }
    const body = {
      folderId: target,
      clientUpdatedAt: new Date().toISOString(),
      version: note.version,
    };
    const newNotes = new Map(get().notes);
    newNotes.set(id, { ...note, folderId: target });
    set({ notes: newNotes } as Partial<StoreState>);
    const ok = await runOrEnqueue(
      { method: 'PATCH', path: `/notes/${id}`, body, noteId: id },
      async () => {
        const apply = (version: number, serverUpdatedAt?: string) => {
          const nn = new Map(get().notes);
          const updated = nn.get(id);
          if (updated) {
            nn.set(id, {
              ...updated,
              version,
              serverUpdatedAt: serverUpdatedAt ?? updated.serverUpdatedAt,
            });
            set({ notes: nn } as Partial<StoreState>);
          }
        };
        try {
          const r = await api().patch<{ version: number; serverUpdatedAt: string }>(
            `/notes/${id}`,
            body
          );
          apply(r.version, r.serverUpdatedAt);
        } catch (err: unknown) {
          // 409 自愈（M14）：与 updateNote 同款——拉服务端最新 version 重试一次,
          // 否则批量移动撞上其他端改动时本地/服务端状态分叉到下次 loadAll
          if (!(err instanceof ApiException) || err.err.status !== 409) throw err;
          const fresh = await api().get<{ version: number }>(`/notes/${id}`);
          const r2 = await api().patch<{ version: number; serverUpdatedAt: string }>(
            `/notes/${id}`,
            { ...body, version: fresh.version }
          );
          apply(r2.version, r2.serverUpdatedAt);
        }
      },
      () => get().refreshPendingCount()
    );
    if (!ok) set({ isOnline: false } as Partial<StoreState>);
    void cacheNotesLocal(get().notes, get().notesPlain, () => get().masterKey).catch(
      () => undefined
    );
  },

  async deleteNote(id: string): Promise<void> {
    const note = get().notes.get(id);
    if (!note) return;
    const { mode, repository } = get();
    if (mode === 'standalone' && repository) {
      await repository.deleteNote(id);
      const newNotes = new Map(get().notes);
      newNotes.set(id, { ...note, deletedAt: new Date().toISOString() });
      set({ notes: newNotes, selectedNoteId: null } as Partial<StoreState>);
      return;
    }
    const newNotes = new Map(get().notes);
    newNotes.set(id, { ...note, deletedAt: new Date().toISOString() });
    set({ notes: newNotes, selectedNoteId: null } as Partial<StoreState>);
    const ok = await runOrEnqueue(
      { method: 'DELETE', path: `/notes/${id}`, noteId: id },
      async () => {
        await api().delete(`/notes/${id}`);
      },
      () => get().refreshPendingCount()
    );
    if (!ok) set({ isOnline: false } as Partial<StoreState>);
    void cacheNotesLocal(get().notes, get().notesPlain, () => get().masterKey).catch(
      () => undefined
    );
  },

  selectNote(id: string | null): void {
    set({ selectedNoteId: id, openNoteInEdit: false } as Partial<StoreState>);
  },
  setSearchQuery(q: string): void {
    // 「开始搜索 = 离开正文」：查询变非空时退出详情，让结果集接管舞台。
    // 反向不成立 —— 点开命中时保留查询词，于是 Esc 能回到刚才那份命中列表。
    if (q) set({ searchQuery: q, selectedNoteId: null } as Partial<StoreState>);
    else set({ searchQuery: q } as Partial<StoreState>);
  },
  selectFolder(id: string | null): void {
    // 切文件夹 = 导航到该文件夹的列表：必须同时关掉详情。
    // 不清 selectedNoteId 时 resolveStage 仍解析为 detail——用户点文件夹后看到的
    // 还是上一条笔记的编辑器（甚至不在该文件夹里），文件夹的列表永远出不来
    // （2026-10-07 用户实录）。与 setViewMode 清 selectedNoteId 同口径。
    set({
      selectedFolderId: id,
      viewMode: 'all',
      selectedTag: null,
      selectedNoteId: null,
    } as Partial<StoreState>);
  },
  setViewMode(mode: ViewMode): void {
    set({
      viewMode: mode,
      selectedFolderId: null,
      selectedNoteId: null,
      selectedTag: null,
    } as Partial<StoreState>);
  },
  setDragNoteId(id: string | null): void {
    set({ dragNoteId: id } as Partial<StoreState>);
  },
  setSelectedTag(tag: string | null): void {
    // 选标签 = 进「全部笔记」视图下的标签范围；取消标签不擅自改视图，避免"关掉标签却跳了页"
    set(
      (s) =>
        ({
          selectedTag: tag,
          selectedNoteId: null,
          selectedFolderId: tag ? null : s.selectedFolderId,
          viewMode: tag ? 'all' : s.viewMode,
        }) as Partial<StoreState>
    );
  },
  toggleSidebar(): void {
    set((s) => ({ sidebarHidden: !s.sidebarHidden }) as Partial<StoreState>);
  },
  focusSearch(): void {
    set((s) => ({ searchFocusToken: s.searchFocusToken + 1 }) as Partial<StoreState>);
  },
  setStageOrder(ids: string[]): void {
    const prev = get().stageOrder;
    // 同序就不写：note-scope 每次渲染都可能交回一份新数组，无谓写入会让订阅者空转
    if (prev.length === ids.length && prev.every((id, i) => id === ids[i])) return;
    set({ stageOrder: ids } as Partial<StoreState>);
  },

  async permanentDeleteNote(id: string): Promise<void> {
    const note = get().notes.get(id);
    if (!note) return;
    const { mode, repository } = get();
    if (mode === 'standalone' && repository) {
      await repository.permanentDeleteNote(id);
      const newNotes = new Map(get().notes);
      newNotes.delete(id);
      const newPlain = new Map(get().notesPlain);
      newPlain.delete(id);
      set({
        notes: newNotes,
        notesPlain: newPlain,
        selectedNoteId: get().selectedNoteId === id ? null : get().selectedNoteId,
      } as Partial<StoreState>);
      return;
    }
    const newNotes = new Map(get().notes);
    newNotes.delete(id);
    const newPlain = new Map(get().notesPlain);
    newPlain.delete(id);
    set({
      notes: newNotes,
      notesPlain: newPlain,
      selectedNoteId: get().selectedNoteId === id ? null : get().selectedNoteId,
    } as Partial<StoreState>);
    const ok = await runOrEnqueue(
      { method: 'DELETE', path: `/notes/${id}/permanent`, noteId: id },
      async () => {
        await api().delete(`/notes/${id}/permanent`);
      },
      () => get().refreshPendingCount()
    );
    if (!ok) set({ isOnline: false } as Partial<StoreState>);
    void cacheNotesLocal(get().notes, get().notesPlain, () => get().masterKey).catch(
      () => undefined
    );
  },

  async emptyTrash(): Promise<void> {
    const trashIds = Array.from(get().notes.values())
      .filter((n) => n.deletedAt)
      .map((n) => n.id);
    if (trashIds.length === 0) return;
    const { mode, repository } = get();
    if (mode === 'standalone' && repository) {
      await repository.emptyTrash();
      const newNotes = new Map(get().notes);
      const newPlain = new Map(get().notesPlain);
      for (const id of trashIds) {
        newNotes.delete(id);
        newPlain.delete(id);
      }
      set({ notes: newNotes, notesPlain: newPlain, selectedNoteId: null } as Partial<StoreState>);
      return;
    }
    const newNotes = new Map(get().notes);
    const newPlain = new Map(get().notesPlain);
    for (const id of trashIds) {
      newNotes.delete(id);
      newPlain.delete(id);
    }
    set({ notes: newNotes, notesPlain: newPlain, selectedNoteId: null } as Partial<StoreState>);
    let anyEnqueued = false;
    for (const id of trashIds) {
      try {
        await api().delete(`/notes/${id}/permanent`);
      } catch (err) {
        const e = err as { err?: { status?: number } };
        if (e.err?.status === 409 || e.err?.status === 404) continue;
        if (isTransientNetworkError(err)) {
          await (
            await import('../offline-queue')
          ).enqueue({ method: 'DELETE', path: `/notes/${id}/permanent`, noteId: id });
          anyEnqueued = true;
        }
      }
    }
    if (anyEnqueued) {
      set({ isOnline: false } as Partial<StoreState>);
      await get().refreshPendingCount();
    }
    void cacheNotesLocal(get().notes, get().notesPlain, () => get().masterKey).catch(
      () => undefined
    );
  },

  async restoreNote(id: string): Promise<void> {
    const note = get().notes.get(id);
    if (!note || !note.deletedAt) return;
    const { mode, repository } = get();
    if (mode === 'standalone' && repository) {
      await repository.restoreNote(id);
      const newNotes = new Map(get().notes);
      newNotes.set(id, { ...note, deletedAt: null });
      set({ notes: newNotes } as Partial<StoreState>);
      return;
    }
    const body = {
      deletedAt: null,
      clientUpdatedAt: new Date().toISOString(),
      version: note.version,
    };
    const newNotes = new Map(get().notes);
    newNotes.set(id, { ...note, deletedAt: null });
    set({ notes: newNotes } as Partial<StoreState>);
    const ok = await runOrEnqueue(
      { method: 'PATCH', path: `/notes/${id}`, body, noteId: id },
      async () => {
        const apply = (version: number, serverUpdatedAt?: string) => {
          const nn = new Map(get().notes);
          const updated = nn.get(id);
          if (updated) {
            nn.set(id, {
              ...updated,
              version,
              serverUpdatedAt: serverUpdatedAt ?? updated.serverUpdatedAt,
            });
            set({ notes: nn } as Partial<StoreState>);
          }
        };
        try {
          const r = await api().patch<{ version: number; serverUpdatedAt: string }>(
            `/notes/${id}`,
            body
          );
          apply(r.version, r.serverUpdatedAt);
        } catch (err: unknown) {
          // 409 自愈（M14）：与 updateNote/moveNote 同款
          if (!(err instanceof ApiException) || err.err.status !== 409) throw err;
          const fresh = await api().get<{ version: number }>(`/notes/${id}`);
          const r2 = await api().patch<{ version: number; serverUpdatedAt: string }>(
            `/notes/${id}`,
            { ...body, version: fresh.version }
          );
          apply(r2.version, r2.serverUpdatedAt);
        }
      },
      () => get().refreshPendingCount()
    );
    if (!ok) set({ isOnline: false } as Partial<StoreState>);
    void cacheNotesLocal(get().notes, get().notesPlain, () => get().masterKey).catch(
      () => undefined
    );
  },

  async loadTemplates(): Promise<void> {
    const { mode } = get();
    if (mode === 'standalone') {
      set({ templates: PRESET_TEMPLATES } as Partial<StoreState>);
      return;
    }
    try {
      // 预设在前端内置，服务端另有一份 seed；两者合并展示——旧实现整体覆盖
      // 导致联机模式预设模板消失。服务端返回含预设行,必须滤掉以免与 bundled
      // 预设撞 id（重复磁贴 + React key 冲突）。
      const r = await api().get<{ templates: Template[] }>('/templates');
      set({
        templates: [...PRESET_TEMPLATES, ...(r.templates ?? []).filter((t) => !t.isPreset)],
      } as Partial<StoreState>);
    } catch {
      // 与 loadAll 同口径：只在从未加载过模板时兜底，网络抖动不应抹掉已有自定义模板
      if (get().templates.length === 0) {
        set({ templates: PRESET_TEMPLATES } as Partial<StoreState>);
      }
    }
  },

  async saveAsTemplate(name: string, plain: NotePlaintext): Promise<void> {
    const masterKey = get().masterKey;
    if (!masterKey) throw new Error(i18n.t('common.not_unlocked'));
    const { mode } = get();
    if (mode !== 'online') throw new Error(i18n.t('templates.online_only'));
    const { json: cipherJson } = await encryptNote(masterKey, plain);
    const r = await api().post<{ id: string }>('/templates', {
      name,
      description: '',
      category: 'custom',
      icon: 'note',
      content: cipherJson,
      sortOrder: 100,
    });
    const newTemplate: Template = {
      id: r.id,
      userId: get().userId,
      name,
      description: '',
      category: 'custom',
      icon: 'note',
      content: cipherJson,
      isPreset: false,
      sortOrder: 100,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    set({ templates: [...get().templates, newTemplate] } as Partial<StoreState>);
  },

  async updateTemplate(
    id: string,
    patch: { name?: string; description?: string; icon?: string }
  ): Promise<void> {
    const { mode } = get();
    if (mode !== 'online') throw new Error(i18n.t('templates.online_only'));
    const tpl = get().templates.find((t) => t.id === id);
    if (!tpl) return;
    if (tpl.isPreset) throw new Error(i18n.t('templates.preset_readonly'));
    const body: { name?: string; description?: string; icon?: string } = {};
    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (!name) throw new Error(i18n.t('templates.name_empty'));
      body.name = name;
    }
    if (patch.description !== undefined) body.description = patch.description.trim();
    if (patch.icon !== undefined) body.icon = patch.icon.trim() || '📄';
    if (Object.keys(body).length === 0) return;
    await api().patch(`/templates/${id}`, body);
    set({
      templates: get().templates.map((t) =>
        t.id === id ? { ...t, ...body, updatedAt: new Date().toISOString() } : t
      ),
    } as Partial<StoreState>);
  },

  async deleteTemplate(id: string): Promise<void> {
    const { mode } = get();
    if (mode !== 'online') throw new Error(i18n.t('templates.online_only'));
    const tpl = get().templates.find((t) => t.id === id);
    if (!tpl) return;
    if (tpl.isPreset) throw new Error(i18n.t('templates.preset_no_delete'));
    await api().delete(`/templates/${id}`);
    set({ templates: get().templates.filter((t) => t.id !== id) } as Partial<StoreState>);
  },

  async createFolder(
    name: string,
    opts?: {
      parentId?: string | null;
      branch?: 'work' | 'personal' | null;
      icon?: string | null;
    }
  ): Promise<string> {
    // F8：parentId 归一——陈旧/虚拟 id 会让单机模式（无 FK）落一个
    // parentId 指向不存在文件夹的孤儿,树渲染从 parentId=null 往下走,
    // 该文件夹永远不显示
    const parentId = resolveFolderId(opts?.parentId ?? null, get().folders);
    const parent = parentId ? get().folders.find((f) => f.id === parentId) : undefined;
    const depth = parent ? (parent.depth ?? 1) + 1 : 1;
    const branch = parentId ? (parent?.branch ?? null) : (opts?.branch ?? null);
    const icon = opts?.icon ?? null;
    const { mode, repository } = get();
    if (mode === 'standalone' && repository) {
      const id = await repository.createFolder({ name, parentId, branch, icon });
      set({
        folders: [
          ...get().folders,
          {
            id,
            name,
            parentId,
            icon,
            sortOrder: get().folders.length,
            createdAt: new Date().toISOString(),
            depth,
            branch,
          },
        ],
      } as Partial<StoreState>);
      return id;
    }
    const body: {
      name: string;
      parentId: string | null;
      branch?: 'work' | 'personal';
      icon?: string | null;
    } = {
      name,
      parentId,
      icon,
    };
    if (branch) body.branch = branch;
    const r = await api().post<{ id: string }>('/folders', body);
    set({
      folders: [
        ...get().folders,
        {
          id: r.id,
          name,
          parentId,
          icon,
          sortOrder: 0,
          createdAt: new Date().toISOString(),
          depth,
          branch,
        },
      ],
    } as Partial<StoreState>);
    return r.id;
  },

  /**
   * 首次使用初始化（幂等，解锁并 loadAll 后调用一次）：
   * 1. 从未播种过时创建默认文件夹「关于尘渊笔记」+ 引导笔记
   * 2. 历史未分类笔记（folderId=null 且未删除）迁入默认文件夹
   *
   * M2：三端统一为「持久化种子标记」语义（与 mp 的 dustnote_seeded_<mode>
   * 一致）。此前 web 用 notes.size 判断——它**含回收站笔记**,导致「0 文件夹
   * + 笔记全在回收站」时既不建默认文件夹、顶栏新建又永久提示先选文件夹
   * （M1 死端）；而 mobile 的旧语义会在用户删光文件夹后强制把未分类笔记
   * 迁回新建的默认文件夹,撤销用户意图。
   */
  async ensureDefaultContent(): Promise<void> {
    if (ensureInFlight) return ensureInFlight;
    ensureInFlight = (async () => {
      const { folders, notes, masterKey, mode } = get();
      if (!masterKey) return;
      if (folders.length > 0) return;
      const seededKey = `dustnote_seeded_${mode}`;
      let seeded = false;
      try {
        seeded = localStorage.getItem(seededKey) === '1';
      } catch {
        /* ignore */
      }
      // 已播种过：用户主动删光了文件夹,未分类笔记由侧栏「未分类」节点承载,
      // 不再重新注入引导内容
      if (seeded) return;

      const folderId = await get().createFolder(DEFAULT_FOLDER_NAME);
      // 迁移历史未分类笔记（先迁移再建引导笔记，避免引导笔记被重复处理）
      let migrated = 0;
      for (const n of notes.values()) {
        if (!n.deletedAt && !n.folderId) {
          try {
            await get().moveNote(n.id, folderId);
            migrated++;
          } catch {
            /* 单条失败不阻塞初始化 */
          }
        }
      }
      // 引导笔记（E2EE 加密后创建，与普通笔记无异，可编辑可删除）
      const noteId = await get().createNote(folderId);
      await get().updateNote(noteId, { title: INTRO_NOTE_TITLE, content: INTRO_NOTE_CONTENT });
      // 播种标记落盘：此后即使用户删光全部文件夹也不再重新注入引导内容（M2）
      try {
        localStorage.setItem(seededKey, '1');
      } catch {
        /* ignore */
      }
      if (migrated > 0) {
        toast.info(
          i18n.t('sidebar.migrated_to_default', { count: migrated, name: DEFAULT_FOLDER_NAME })
        );
      }
    })().finally(() => {
      ensureInFlight = null;
    });
    return ensureInFlight;
  },

  async deleteFolder(id: string): Promise<void> {
    const { mode, repository } = get();
    // 级联语义（H8）：服务端删除文件夹会级联删掉全部后代并把笔记 folder_id
    // 置 NULL。客户端此前只从 state 移除顶层——后代文件夹与笔记要等下一次
    // loadAll 才同步,且含已删后代的错误列表会被持久化进缓存。删除前先算出
    // 全部后代 id,本地一次性同步到位。
    const descIds = new Set<string>([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of get().folders) {
        if (f.parentId && descIds.has(f.parentId) && !descIds.has(f.id)) {
          descIds.add(f.id);
          grew = true;
        }
      }
    }
    // M4：选中态重置必须在 mode 分支**之前**——此前写在 standalone 分支的
    // return 之后,单机删除正被选中的文件夹时 selectedFolderId 仍指向已删 id,
    // folderScope 把所有刚置 null 的笔记全过滤掉 → 列表空白、侧栏无高亮
    if (descIds.has(get().selectedFolderId ?? '')) {
      set({ selectedFolderId: null } as Partial<StoreState>);
    }
    if (mode === 'standalone' && repository) {
      await repository.deleteFolder(id);
      set({ folders: get().folders.filter((f) => !descIds.has(f.id)) } as Partial<StoreState>);
      const newNotes = new Map(get().notes);
      let changed = false;
      for (const [nid, n] of newNotes) {
        if (n.folderId && descIds.has(n.folderId)) {
          newNotes.set(nid, { ...n, folderId: null });
          changed = true;
        }
      }
      if (changed) set({ notes: newNotes } as Partial<StoreState>);
      return;
    }
    set({ folders: get().folders.filter((f) => !descIds.has(f.id)) } as Partial<StoreState>);
    try {
      const ok = await runOrEnqueue(
        { method: 'DELETE', path: `/folders/${id}` },
        async () => {
          await api().delete(`/folders/${id}`);
        },
        () => get().refreshPendingCount()
      );
      if (!ok) set({ isOnline: false } as Partial<StoreState>);
    } finally {
      // 缓存回写放 finally：runOrEnqueue 抛 4xx 时本地已乐观删除,不回写会让
      // IndexedDB 留着指向已删文件夹的 stale 笔记
      const newNotes = new Map(get().notes);
      let changed = false;
      for (const [nid, n] of newNotes) {
        if (n.folderId && descIds.has(n.folderId)) {
          newNotes.set(nid, { ...n, folderId: null });
          changed = true;
        }
      }
      if (changed) set({ notes: newNotes } as Partial<StoreState>);
      // M-B：notes 的 IndexedDB 缓存也要回写——只 cacheFolders 的话,删文件夹后
      // 离线重启会读到指向已删文件夹的 stale 笔记,既不进任何 scope 也不满足
      // 未分类的 null 判定,仅搜索可达
      void cacheNotesLocal(get().notes, get().notesPlain, () => get().masterKey).catch(
        () => undefined
      );
      void cacheFolders(get().folders).catch(() => undefined);
    }
  },

  async renameFolder(id: string, name: string): Promise<void> {
    const trimmed = name.trim();
    if (!trimmed) throw new Error(i18n.t('sidebar.name_empty'));
    const { mode, repository } = get();
    if (mode === 'standalone' && repository) {
      await repository.renameFolder(id, trimmed);
      set({
        folders: get().folders.map((f) => (f.id === id ? { ...f, name: trimmed } : f)),
      } as Partial<StoreState>);
      return;
    }
    set({
      folders: get().folders.map((f) => (f.id === id ? { ...f, name: trimmed } : f)),
    } as Partial<StoreState>);
    const ok = await runOrEnqueue(
      { method: 'PATCH', path: `/folders/${id}` },
      async () => {
        await api().patch(`/folders/${id}`, { name: trimmed });
      },
      () => get().refreshPendingCount()
    );
    if (!ok) set({ isOnline: false } as Partial<StoreState>);
    void cacheFolders(get().folders).catch(() => undefined);
  },

  async updateFolder(id: string, patch: UpdateFolderInput): Promise<void> {
    const folders = get().folders;
    const existing = folders.find((f) => f.id === id);
    if (!existing) return;
    const isTop = (existing.parentId ?? null) === null;
    const body: Record<string, unknown> = {};
    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (!trimmed) throw new Error(i18n.t('sidebar.name_empty'));
      body.name = trimmed;
    }
    if (patch.icon !== undefined) body.icon = patch.icon;
    if (patch.branch !== undefined && isTop) body.branch = patch.branch;
    if (patch.sortOrder !== undefined) body.sortOrder = patch.sortOrder;
    if (Object.keys(body).length === 0) return;

    const next = folders.map((f) => {
      if (f.id === id) {
        return {
          ...f,
          ...(body.name !== undefined ? { name: body.name as string } : {}),
          ...(body.icon !== undefined ? { icon: patch.icon ?? null } : {}),
          ...(body.branch !== undefined ? { branch: patch.branch ?? null } : {}),
          ...(body.sortOrder !== undefined ? { sortOrder: patch.sortOrder as number } : {}),
        };
      }
      // 顶层分支变更：子文件夹继承父分支
      if (body.branch !== undefined && f.parentId === id) {
        return { ...f, branch: patch.branch ?? null };
      }
      return f;
    });

    const { mode, repository } = get();
    if (mode === 'standalone' && repository) {
      if (repository.updateFolder) {
        await repository.updateFolder(id, {
          ...(body.name !== undefined ? { name: body.name as string } : {}),
          ...(body.icon !== undefined ? { icon: patch.icon ?? null } : {}),
          ...(body.branch !== undefined ? { branch: patch.branch ?? null } : {}),
          ...(body.sortOrder !== undefined ? { sortOrder: patch.sortOrder as number } : {}),
        });
      } else {
        if (body.name !== undefined) await repository.renameFolder(id, body.name as string);
        if (body.branch !== undefined) await repository.moveFolder(id, null);
        if (body.icon !== undefined || body.sortOrder !== undefined) {
          // 旧 repository 无 updateFolder：写回本地快照由 state 承担
        }
      }
      set({ folders: next } as Partial<StoreState>);
      void cacheFolders(next).catch(() => undefined);
      return;
    }
    set({ folders: next } as Partial<StoreState>);
    const ok = await runOrEnqueue(
      { method: 'PATCH', path: `/folders/${id}` },
      async () => {
        await api().patch(`/folders/${id}`, body);
      },
      () => get().refreshPendingCount()
    );
    if (!ok) set({ isOnline: false } as Partial<StoreState>);
    void cacheFolders(next).catch(() => undefined);
  },

  async moveFolder(id: string, parentId: string | null): Promise<void> {
    const { mode, repository } = get();
    // F8：parentId 归一（陈旧/虚拟 id → null）,并拒绝把自己挂到自己下面
    // （会形成自环,树渲染从 parentId=null 往下走时该文件夹永远不显示）
    const resolvedParent = id === parentId ? null : resolveFolderId(parentId, get().folders);
    const parent = resolvedParent ? get().folders.find((f) => f.id === resolvedParent) : undefined;
    const depth = parent ? (parent.depth ?? 1) + 1 : 1;
    const branch = parent ? (parent.branch ?? null) : null;
    if (mode === 'standalone' && repository) {
      await repository.moveFolder(id, resolvedParent);
      set({
        folders: get().folders.map((f) =>
          f.id === id ? { ...f, parentId: resolvedParent, depth, branch } : f
        ),
      } as Partial<StoreState>);
      return;
    }
    set({
      folders: get().folders.map((f) =>
        f.id === id ? { ...f, parentId: resolvedParent, depth, branch } : f
      ),
    } as Partial<StoreState>);
    const ok = await runOrEnqueue(
      { method: 'PATCH', path: `/folders/${id}` },
      async () => {
        await api().patch(`/folders/${id}`, { parentId: resolvedParent });
      },
      () => get().refreshPendingCount()
    );
    if (!ok) set({ isOnline: false } as Partial<StoreState>);
    void cacheFolders(get().folders).catch(() => undefined);
  },

  async reorderFolders(parentId: string | null, orderedIds: string[]): Promise<void> {
    const { mode, repository } = get();
    const folders = get().folders;
    // 只接受真实存在、同父级的文件夹，且必须是完整排列（少一个就忽略，避免半截顺序）
    const siblings = folders.filter((f) => (f.parentId ?? null) === parentId);
    const siblingIds = new Set(siblings.map((f) => f.id));
    const ordered = orderedIds.filter((id) => siblingIds.has(id));
    if (ordered.length !== siblingIds.size) return;
    const rank = new Map(ordered.map((id, i) => [id, i]));
    const changed: Array<{ id: string; sortOrder: number }> = [];
    const next = folders.map((f) => {
      if (!rank.has(f.id)) return f;
      const sortOrder = rank.get(f.id) as number;
      if (f.sortOrder === sortOrder) return f;
      changed.push({ id: f.id, sortOrder });
      return { ...f, sortOrder };
    });
    if (changed.length === 0) return;
    set({ folders: next } as Partial<StoreState>);
    if (mode === 'standalone' && repository) {
      await repository.reorderFolders?.(ordered);
      return;
    }
    for (const f of changed) {
      const ok = await runOrEnqueue(
        { method: 'PATCH', path: `/folders/${f.id}` },
        async () => {
          await api().patch(`/folders/${f.id}`, { sortOrder: f.sortOrder });
        },
        () => get().refreshPendingCount()
      );
      if (!ok) set({ isOnline: false } as Partial<StoreState>);
    }
    void cacheFolders(get().folders).catch(() => undefined);
  },
});
