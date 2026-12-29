/**
 * 小程序首页（笔记列表）
 *
 * v2.0.0 双模式架构：
 * - 数据访问统一通过 getRepo()（standalone → LocalRepository，online → RemoteRepository）
 * - 鉴权流程：
 *   - standalone 未设置 → 重定向到 standalone-setup
 *   - standalone 已设置未解锁 → 重定向到 standalone-unlock
 *   - online 未初始化 → 显示创建主密码按钮（跳转 setup）
 *   - online 需解锁 → 显示解锁表单
 *   - 已解锁 → 显示笔记列表
 *
 * 功能：多选批量操作、视图切换、文件夹筛选
 */

import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { View, Text, ScrollView, Image } from '@tarojs/components';
import { FInput } from '../../components/FInput';
import logoUrl from '../../assets/logo.png';
import Taro, { useDidShow } from '@tarojs/taro';
import { ThemeVars, useThemeDarkClass } from '../../components/ThemeVars';
import {
  getApi,
  useAuthStore,
  useAuthInit,
  decryptNote,
  encryptNote,
  parseEnvelope,
  type NotePlaintext,
} from '../../state/auth';
import { useModeStore } from '../../lib/mode-store';
import { confirmDangerColor } from '../../lib/confirm-color';
import { getRepo } from '../../lib/get-repo';
import { enqueueOffline, isNetworkError } from '../../lib/offline-queue';
import { ensureDefaultContent } from '../../lib/default-content';
import {
  noteAad,
  PRESET_TEMPLATES,
  fillTemplatePlaceholders,
  encryptString,
  randomBytes,
  wrapKey,
  toBase64Url,
  apiErrorCode,
  LEGACY_TOTP_MESSAGE,
  type Template,
  formatNoteStamp,
} from '@dustnote/shared';
import { randomUuid } from '../../lib/uuid';
import { getCachedPlain, putCachedPlain } from '../../lib/plain-cache';
import { PickSheet, type PickItem } from '../../components/PickSheet';
import { SearchIndex } from '../../lib/search-index';
import {
  LIST_PAGE_SIZE,
  nextWindowLimit,
  remainingCount,
  nextTopScrollTop,
} from '../../lib/list-window';
import { t, useLanguage } from '../../lib/i18n';
import { applyServerPreferences } from '../../lib/prefs-sync';
import { subscribeRemoteClientState } from '../../lib/client-state-sync';
import { errorText } from '../../lib/error-text';
import { Icon } from '../../components/Icon';
import { StatePlate } from '../../components/StatePlate';

interface Note {
  id: string;
  ciphertext: string;
  keyVersion: number;
  isPinned: boolean;
  isFavorite: boolean;
  deletedAt: string | null;
  version: number;
  serverUpdatedAt: string;
  folderId: string | null;
}
interface Folder {
  id: string;
  name: string;
  parentId?: string | null;
}

/** 面包屑：当前选中文件夹的祖先链（含自身，根在前）——对齐安卓端路径式下钻 */
function folderCrumbsOf(selected: string | null, all: Folder[]): Folder[] {
  const chain: Folder[] = [];
  const seen = new Set<string>();
  let cur = selected ? all.find((f) => f.id === selected) : undefined;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.unshift(cur);
    cur = cur.parentId ? all.find((f) => f.id === cur!.parentId) : undefined;
  }
  return chain;
}

/** 当前层的子文件夹（点击下钻进入该层） */
function subFoldersOf(selected: string | null, all: Folder[]): Folder[] {
  return all.filter((f) => (f.parentId ?? null) === selected);
}
type ViewMode = 'all' | 'favorite' | 'trash';

/** ThemeVars 必须在所有渲染分支(含锁定/加载早退分支)都挂载，
 * 否则导航栏颜色无人设置，darkmode 原生行为会让页头与应用主题脱钩 */
export default function Index() {
  return (
    <>
      <ThemeVars />
      <IndexBody />
    </>
  );
}

function IndexBody() {
  const authState = useAuthInit();
  const lock = useAuthStore((s) => s.lock);
  const unlock = useAuthStore((s) => s.unlock);
  const masterKey = useAuthStore((s) => s.masterKey);
  const mode = useModeStore((s) => s.mode);
  const modeInitialized = useModeStore((s) => s.initialized);
  const initFailed = useAuthStore((s) => s.initFailed);
  const [notes, setNotes] = useState<Note[]>([]);
  const [plains, setPlains] = useState<
    Record<string, { title: string; content: string; tags?: string[] }>
  >({});
  // 搜索输入即时回显、过滤防抖：大库下每敲一个字就全量重排 + 整表重渲染会卡输入，
  // 150ms 兼顾跟手与结果即时性（清空/点清除立即生效，不等防抖）。
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  /** 清除按钮递增：重挂载原生 Input——聚焦态下 weapp 对受控 value 置空的回显不可靠 */
  const [clearEpoch, setClearEpoch] = useState(0);
  const clearSearch = () => {
    setSearchInput('');
    setSearchQuery('');
    setClearEpoch((e) => e + 1);
  };
  useEffect(() => {
    const timer = setTimeout(() => setSearchQuery(searchInput.trim()), 150);
    return () => clearTimeout(timer);
  }, [searchInput]);
  /** 列表渐进渲染窗口上限（先渲染前 N 条，滚到底部再追加） */
  const [renderLimit, setRenderLimit] = useState(LIST_PAGE_SIZE);
  /** 受控 scrollTop：筛选切换时在 0/0.01 间交替，保证 prop 变化触发回到顶部 */
  const [scrollTop, setScrollTop] = useState(0);
  const resetListScroll = useCallback(() => setScrollTop((v) => nextTopScrollTop(v)), []);
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const searchIndexRef = useRef(new SearchIndex());
  const [pickSheet, setPickSheet] = useState<Parameters<typeof PickSheet>[0] | null>(null);
  const darkClass = useThemeDarkClass();
  const [serverTemplates, setServerTemplates] = useState<Template[]>([]);
  const [loading, setLoading] = useState(false);
  /**
   * Bug 修（列表下滚后再上滚加载卡死、回不去顶）：
   * ScrollView 的 `refresherTriggered` 以前绑到全局 `loading`——而 `loading` 会被
   * useDidShow / dustnote:data-changed (WS 广播) / 收藏、置顶、批量 操作触发
   * 的 load() 一起翻起来。weapp 里 `refresherTriggered=true` 会把下拉刷新头
   * 强制打开、把 scroll-view 一把拽回顶部；用户在列表中部时任何后台 load()
   * 都会"啪"地把视图顶回去、spinner 亮着且因重入交错留在那儿不动。
   * 把 refreshing 单独抽出来——只由用户主动 `onRefresherRefresh` 翻转，
   * 其它 load() 不再牵连它。
   */
  const [refreshing, setRefreshing] = useState(false);
  /** load() 重入锁：防止并发 loadAll() 把 loading/refreshing 状态撕成不一致 */
  const loadInFlightRef = useRef(false);
  const loadQueuedRef = useRef(false);
  // 服务端偏好只在本会话首次成功加载时应用一次（之后本机改动经设置页 PATCH 上行）
  const prefsAppliedRef = useRef(false);
  const [loadError, setLoadError] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>('all');
  const [folders, setFolders] = useState<Folder[]>([]);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);

  /** 选择文件夹并持久化（对齐安卓端：重启后恢复上次筛选） */
  const selectFolder = (id: string | null) => {
    setSelectedFolderId(id);
    try {
      if (id) Taro.setStorageSync('dustnote_last_folder', id);
      else Taro.removeStorageSync('dustnote_last_folder');
    } catch {
      /* ignore */
    }
  };
  const [unlockPwd, setUnlockPwd] = useState('');
  const [showTotp, setShowTotp] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const lang = useLanguage();

  // 语言切换后同步原生导航栏标题
  useEffect(() => {
    Taro.setNavigationBarTitle({ title: t('app.name') });
  }, [lang]);

  // 模式未选择时重定向到 mode-select
  useEffect(() => {
    if (!modeInitialized) {
      Taro.reLaunch({ url: '/pages/mode-select/index' });
    }
  }, [modeInitialized]);

  // 单机模式鉴权重定向
  useEffect(() => {
    if (!modeInitialized || mode !== 'standalone') return;
    if (authState === 'uninitialized') {
      Taro.reLaunch({ url: '/pages/standalone-setup/index' });
    } else if (authState === 'needs_unlock') {
      Taro.reLaunch({ url: '/pages/standalone-unlock/index' });
    }
  }, [modeInitialized, mode, authState]);

  // 联机模式鉴权状态未就绪（unknown，如 init 未跑/网络失败）时重查，
  // 避免直接落到列表页出现“能看列表却无法操作”的中间态
  useEffect(() => {
    if (!modeInitialized || mode !== 'online' || authState !== 'unknown') return;
    // 自续链式重试：不把 initFailed 放进 deps（init 挂起期间任何状态翻转都会
    // 重触发 effect，黑洞场景下挂死请求会无限堆积）。首次 500ms，失败后 3s 退避。
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const attempt = async () => {
      await useAuthStore.getState().init();
      if (!cancelled && useAuthStore.getState().authState === 'unknown') {
        timer = setTimeout(() => void attempt(), 3000);
      }
    };
    timer = setTimeout(() => void attempt(), 500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [modeInitialized, mode, authState]);

  useEffect(() => {
    if (authState === 'unlocked' && masterKey) void load();
    // load 不进依赖：它每次渲染都是新函数，加进去就是无限重拉（首屏整库解密）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authState, masterKey]);
  // 离线队列重放成功后立即校正本地视图
  useEffect(() => {
    const handler = () => {
      if (useAuthStore.getState().authState === 'unlocked') void load();
    };
    Taro.eventCenter.on('dustnote:data-changed', handler);
    return () => {
      Taro.eventCenter.off('dustnote:data-changed', handler);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 远端操作状态：其他端（或服务端管理台）打开笔记 → 本端同步进入该笔记
  useEffect(() => {
    return subscribeRemoteClientState((doc) => {
      const openId = typeof doc.state.openNoteId === 'string' ? doc.state.openNoteId : null;
      if (!openId) return;
      try {
        const pages = Taro.getCurrentPages();
        const top = pages[pages.length - 1] as { route?: string } | undefined;
        if (top?.route && top.route.includes('note/edit')) return;
      } catch {
        /* ignore */
      }
      const editParam = doc.state.editing === true ? '&edit=1' : '';
      Taro.navigateTo({ url: `/pages/note/edit?id=${openId}${editParam}` });
    });
  }, []);
  useDidShow(() => {
    if (authState === 'unlocked' && masterKey) void load();
  });

  const load = async () => {
    // Bug 修：并发 load() 会把 loading 撕成"一个 finally 关掉、另一个还开着"的
    // 错位状态。尾随补跑锁：并发时记一笔、前一次跑完补跑——操作后的
    // await load()（收藏/置顶/批量刷新）不会被并发窗口吞掉而看不到刚做的修改。
    if (loadInFlightRef.current) {
      loadQueuedRef.current = true;
      return;
    }
    loadInFlightRef.current = true;
    setLoading(true);
    try {
      const repo = getRepo();
      const snapshot = await repo.loadAll();
      // 首次使用初始化：默认文件夹 + 引导笔记 + 未分类迁移（幂等）
      await ensureDefaultContent();
      // 初始化可能新建/迁移了数据，重取最新快照
      const fresh = (snapshot.folders ?? []).length === 0 ? await repo.loadAll() : snapshot;
      setNotes(fresh.notes as Note[]);
      setFolders(fresh.folders as Folder[]);
      // 服务端偏好跨设备同步（mode/font/density/language/autoLock）：首次成功加载
      // 应用一次，只读不回写（本机后续改动由设置页 PATCH）
      if (!prefsAppliedRef.current && fresh.preferences) {
        prefsAppliedRef.current = true;
        applyServerPreferences(fresh.preferences);
      }
      setLoadError(false);
      // 恢复上次选中的文件夹筛选（不存在时保持「全部」）
      try {
        const last = Taro.getStorageSync('dustnote_last_folder') || null;
        if (last && (fresh.folders as Folder[]).some((f) => f.id === last)) {
          setSelectedFolderId(last as string);
        }
      } catch {
        /* ignore */
      }
      if (masterKey) {
        const plainMap: Record<string, { title: string; content: string; tags?: string[] }> = {};
        for (const n of fresh.notes) {
          // 回收站笔记也纳入明文表(trash tab 标题显示 + 搜索可用);
          // 可见性由 visibleNotes 的 viewMode 过滤控制
          // 密文未变化的笔记直接命中缓存,跳过重复解密(治页面切换反复解密)
          const cached = getCachedPlain(n.id, n.ciphertext);
          if (cached) {
            plainMap[n.id] = { title: cached.title, content: cached.content, tags: cached.tags };
            continue;
          }
          try {
            const e = parseEnvelope(n.ciphertext);
            const pt = await decryptNote(
              masterKey,
              e,
              noteAad(n.id, useAuthStore.getState().userId ?? '')
            );
            // 保留 title + content：列表标题显示 + 全文搜索（v2.5.5 升级为标题+内容）
            putCachedPlain(n.id, n.ciphertext, pt.title, pt.content, pt.tags);
            plainMap[n.id] = { title: pt.title, content: pt.content, tags: pt.tags };
          } catch {
            plainMap[n.id] = { title: t('common.decrypt_failed'), content: '' };
          }
        }
        setPlains(plainMap);
        searchIndexRef.current.rebuild(plainMap);
        // 联机模式:拉服务端自定义模板(内容为密文,使用时解密)
        if (mode === 'online') {
          try {
            const r = await getApi().get<{ templates: Template[] }>('/templates');
            setServerTemplates((r.templates ?? []).filter((tp) => !tp.isPreset));
          } catch {
            /* 模板拉取失败不阻塞主流程 */
          }
        }
      }
    } catch {
      Taro.showToast({ title: t('common.load_failed'), icon: 'none' });
      setLoadError(true);
    } finally {
      loadInFlightRef.current = false;
      setLoading(false);
      if (loadQueuedRef.current) {
        loadQueuedRef.current = false;
        void load();
      }
    }
  };

  /**
   * 下拉刷新专用 handler：只在这里翻 refreshing——`refresherTriggered` 绑的是这个
   * 而不是全局 loading，WS/data-changed 触发的 load() 就不会把用户从列表中部拽回顶。
   */
  const onPullRefresh = async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  };

  // ---------- 多选 ----------
  const searchQueryTrimmed = searchQuery.trim();
  // 搜索排名：只在查询词或明文表变化时重算。此前是渲染内联 IIFE，
  // 每次渲染（含与搜索无关的 notes/筛选/选择态变化）都全量跑一遍倒排检索。
  const searchRank = useMemo(() => {
    const rank = new Map<string, number>();
    if (!searchQueryTrimmed) return rank;
    searchIndexRef.current
      .search(searchQueryTrimmed)
      .forEach((hit, idx) => rank.set(hit.noteId, idx));
    return rank;
    // plains 是经 searchIndexRef 的间接依赖：load() 先重建索引再 setPlains，
    // 不列进依赖数组则明文更新后搜索仍命中旧索引（与 web note-scope 同口径）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQueryTrimmed, plains]);

  // 可见列表：同样只在依赖变化时重算（过滤 + 排序是 O(N log N)，
  // 没必要在每次状态翻转时重跑）
  const visibleNotes = useMemo(
    () =>
      notes
        .filter((n) => {
          if (viewMode === 'all') {
            if (n.deletedAt) return false;
            if (selectedFolderId !== null && n.folderId !== selectedFolderId) return false;
            return true;
          }
          if (viewMode === 'favorite') return n.isFavorite && !n.deletedAt;
          return !!n.deletedAt;
        })
        .filter((n) => {
          if (activeTag && !(plains[n.id]?.tags ?? []).includes(activeTag)) return false;
          // 无搜索词时放行全部(2.5.34 搜索重构丢失此守卫导致列表恒空)
          if (!searchQueryTrimmed) return true;
          return searchRank.has(n.id);
        })
        .sort((a, b) =>
          viewMode === 'trash'
            ? b.serverUpdatedAt.localeCompare(a.serverUpdatedAt)
            : a.isPinned === b.isPinned
              ? b.serverUpdatedAt.localeCompare(a.serverUpdatedAt)
              : a.isPinned
                ? -1
                : 1
        ),
    [notes, plains, viewMode, selectedFolderId, activeTag, searchQueryTrimmed, searchRank]
  );

  /**
   * 筛选/搜索/视图切换（滚动逻辑）：
   * - 渲染窗口回到第一页（否则新范围下残留的旧上限会让列表一次渲染过多）
   * - 列表滚回顶部（否则停在旧偏移，可能落在新列表中间或空白处）
   * 初始挂载不触发（用 ref 比较上一次的筛选签名）。
   */
  const filterKey = `${viewMode}|${selectedFolderId ?? ''}|${activeTag ?? ''}|${searchQueryTrimmed}`;
  const prevFilterKeyRef = useRef(filterKey);
  useEffect(() => {
    if (prevFilterKeyRef.current === filterKey) return;
    prevFilterKeyRef.current = filterKey;
    setRenderLimit(LIST_PAGE_SIZE);
    resetListScroll();
  }, [filterKey, resetListScroll]);

  // 渐进渲染：只渲染窗口内的条目，滚到底部再追加下一页
  const shownNotes = useMemo(() => visibleNotes.slice(0, renderLimit), [visibleNotes, renderLimit]);
  const remaining = remainingCount(visibleNotes.length, shownNotes.length);
  const loadMore = useCallback(() => {
    setRenderLimit((cur) => nextWindowLimit(cur, visibleNotes.length));
  }, [visibleNotes.length]);

  const enterSelect = useCallback((id: string) => {
    setSelecting(true);
    setSelectedIds(new Set([id]));
  }, []);
  const exitSelect = useCallback(() => {
    setSelecting(false);
    setSelectedIds(new Set());
  }, []);
  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const n = new Set(prev);
      if (n.has(id)) {
        n.delete(id);
        if (n.size === 0) setSelecting(false);
        return n;
      }
      n.add(id);
      return n;
    });
  }, []);
  const toggleAll = useCallback(() => {
    if (selectedIds.size === visibleNotes.length) {
      setSelecting(false);
      setSelectedIds(new Set());
    } else setSelectedIds(new Set(visibleNotes.map((x) => x.id)));
  }, [selectedIds.size, visibleNotes]);

  // F8/F11：未决面板的统一 resolver 槽——**所有**半屏面板入口（选文件夹、
  // 选模板）共用它,新面板打开时先把上一个 Promise 以 null 收掉,避免悬空协程
  const pendingPickResolverRef = useRef<((v: string | null) => void) | null>(null);

  /** 统一半屏选择面板入口（选定/关闭都必须清 pickSheet——此前只 resolve
   *  Promise 不清状态,面板永远留在屏幕上且无法关闭） */
  const openPickSheet = (spec: { title: string; items: PickItem[] }): Promise<string | null> =>
    new Promise((resolve) => {
      pendingPickResolverRef.current?.(null);
      pendingPickResolverRef.current = resolve;
      setPickSheet({
        title: spec.title,
        items: spec.items,
        onPick: (key) => {
          pendingPickResolverRef.current = null;
          setPickSheet(null);
          resolve(key);
        },
        onClose: () => {
          pendingPickResolverRef.current = null;
          setPickSheet(null);
          resolve(null);
        },
        cancelText: t('common.cancel'),
      });
    });

  const pickFolderFromList = (folderList: Folder[]): Promise<string | null> =>
    openPickSheet({
      title: t('index.pick_folder'),
      items: folderList.map((f) => ({ key: f.id, label: `${f.name}` })),
    });

  const batchPatch = async (field: 'isPinned' | 'isFavorite', val: boolean) => {
    const ids = Array.from(selectedIds);
    if (!ids.length) return;
    const repo = getRepo();
    let ok = 0;
    let fail = 0;
    for (const id of ids) {
      try {
        await repo.updateNote(id, field === 'isPinned' ? { isPinned: val } : { isFavorite: val });
        ok++;
      } catch {
        fail++;
      }
    }
    const label = t(
      field === 'isPinned'
        ? val
          ? 'index.batch_pinned'
          : 'index.batch_unpinned'
        : val
          ? 'index.batch_favorited'
          : 'index.batch_unfavorited',
      { count: ok }
    );
    Taro.showToast({
      title: fail > 0 ? `${label}（${t('index.batch_failed', { count: fail })}）` : label,
      icon: fail > 0 ? 'none' : 'success',
    });
    exitSelect();
    await load();
  };

  // 行内分享：直接创建分享并复制链接（无密码/永久，进阶选项在编辑页分享弹窗）
  const shareFromList = async (n: Note) => {
    const mk = useAuthStore.getState().masterKey;
    if (!mk) {
      Taro.showToast({ title: t('common.need_unlock'), icon: 'none' });
      return;
    }
    if (mode !== 'online') {
      Taro.showToast({ title: t('editor.share_online_only'), icon: 'none' });
      return;
    }
    try {
      const shareKey = randomBytes(32);
      const pt = plains[n.id] ?? { title: '', content: '' };
      const ciphertext = await encryptString(
        shareKey,
        JSON.stringify({ title: pt.title, content: pt.content })
      );
      const wrappedShareKey = await wrapKey(mk, shareKey);
      const r = await getApi().post<{ token: string }>('/shares', {
        noteId: n.id,
        ciphertext,
        wrappedShareKey,
      });
      const key = toBase64Url(shareKey);
      // 与编辑页 doCreateShare 同构：weapp 复制浏览器可开的 https 链接
      const shareUrl = `${(useModeStore.getState().serverUrl ?? '').replace(/\/+$/, '')}/share/${r.token}#${key}`;
      await Taro.setClipboardData({ data: shareUrl });
      Taro.showToast({ title: t('editor.share_link_copied'), icon: 'success' });
    } catch (err: any) {
      const msg = errorText(err);
      Taro.showToast({
        title: t('editor.share_failed_msg', { msg }),
        icon: 'none',
        duration: 3000,
      });
    }
  };

  // 行内置顶切换
  const pinSingle = async (n: Note) => {
    try {
      await getRepo().updateNote(n.id, { isPinned: !n.isPinned });
      await load();
    } catch {
      Taro.showToast({ title: t('common.save_failed'), icon: 'none' });
    }
  };

  const batchDelete = async () => {
    const ids = Array.from(selectedIds);
    if (!ids.length) return;
    const r = await Taro.showModal({
      title: t('index.delete_confirm_title'),
      content: t('index.delete_confirm_content', { count: ids.length }),
      confirmText: t('common.delete'),
      confirmColor: confirmDangerColor(),
    });
    if (!r.confirm) return;
    const repo = getRepo();
    let ok = 0;
    let fail = 0;
    for (const id of ids) {
      try {
        await repo.deleteNote(id);
        ok++;
      } catch {
        fail++;
      }
    }
    Taro.showToast({
      title:
        fail > 0 ? t('index.batch_partial', { ok, fail }) : t('index.deleted_count', { count: ok }),
      icon: fail > 0 ? 'none' : 'success',
    });
    exitSelect();
    await load();
  };

  const batchRestore = async () => {
    const ids = Array.from(selectedIds);
    if (!ids.length) return;
    const repo = getRepo();
    let ok = 0;
    let fail = 0;
    for (const id of ids) {
      try {
        await repo.restoreNote(id);
        ok++;
      } catch {
        fail++;
      }
    }
    Taro.showToast({
      title:
        fail > 0
          ? t('index.batch_partial', { ok, fail })
          : t('index.restored_count', { count: ok }),
      icon: fail > 0 ? 'none' : 'success',
    });
    exitSelect();
    await load();
  };

  const batchPermDelete = async () => {
    const ids = Array.from(selectedIds);
    if (!ids.length) return;
    const r = await Taro.showModal({
      title: t('common.perm_delete'),
      content: t('index.perm_delete_count_content', { count: ids.length }),
      confirmText: t('common.perm_delete'),
      confirmColor: confirmDangerColor(),
    });
    if (!r.confirm) return;
    const repo = getRepo();
    let ok = 0;
    let fail = 0;
    for (const id of ids) {
      try {
        await repo.permanentDeleteNote(id);
        ok++;
      } catch {
        fail++;
      }
    }
    Taro.showToast({
      title:
        fail > 0
          ? t('index.batch_partial', { ok, fail })
          : t('index.perm_deleted_count', { count: ok }),
      icon: fail > 0 ? 'none' : 'success',
    });
    exitSelect();
    await load();
  };

  const batchMove = async () => {
    const ids = Array.from(selectedIds);
    if (!ids.length) return;
    try {
      const repo = getRepo();
      const snapshot = await repo.loadAll();
      const folderList = snapshot.folders as Folder[];
      if (folderList.length === 0) {
        Taro.showToast({ title: t('index.need_folder'), icon: 'none' });
        return;
      }
      const fid = await pickFolderFromList(folderList);
      if (!fid) return;
      const fname = folderList.find((f) => f.id === fid)!.name;
      let ok = 0;
      let fail = 0;
      for (const id of ids) {
        try {
          await repo.moveNote(id, fid);
          ok++;
        } catch {
          // 单条失败不中断整批，但必须报出来（原来直接 skip，用户以为都移动好了）
          fail++;
        }
      }
      Taro.showToast({
        title:
          fail > 0
            ? t('index.batch_partial', { ok, fail })
            : t('index.moved_to_count', { name: fname, count: ok }),
        icon: 'success',
      });
      exitSelect();
      await load();
    } catch {
      Taro.showToast({ title: t('common.operation_failed'), icon: 'none' });
    }
  };

  // ---------- 单条操作（回收站） ----------
  const restoreSingle = async (n: Note) => {
    try {
      await getRepo().restoreNote(n.id);
      Taro.showToast({ title: t('common.restored'), icon: 'success' });
      await load();
    } catch {
      Taro.showToast({ title: t('common.restore_failed'), icon: 'none' });
    }
  };
  const permanentDeleteSingle = async (n: Note) => {
    const r = await Taro.showModal({
      title: t('common.perm_delete'),
      content: t('common.perm_delete_content'),
      confirmText: t('common.perm_delete'),
      confirmColor: confirmDangerColor(),
    });
    if (!r.confirm) return;
    try {
      await getRepo().permanentDeleteNote(n.id);
      Taro.showToast({ title: t('common.perm_deleted'), icon: 'success' });
      await load();
    } catch {
      Taro.showToast({ title: t('common.delete_failed'), icon: 'none' });
    }
  };

  const allTags = Array.from(new Set(Object.values(plains).flatMap((p) => p.tags ?? [])));
  // 横向标签栏：选中标签后滚到可见（id 不能以数字开头）
  const activeTagIdx = activeTag === null ? -1 : allTags.indexOf(activeTag);
  const hasAll = visibleNotes.length > 0 && selectedIds.size === visibleNotes.length;
  const selCount = selectedIds.size;

  // 模式未选择：显示加载中（useEffect 会重定向）
  if (!modeInitialized) {
    return (
      <View className={`page ${darkClass}`}>
        <View className="hero">
          <Text className="hero-subtitle">{t('common.loading')}</Text>
        </View>
      </View>
    );
  }

  // 单机模式未解锁：显示加载中（useEffect 会重定向到 standalone 页面）
  if (mode === 'standalone' && authState !== 'unlocked') {
    return (
      <View className={`page ${darkClass}`}>
        <View className="hero">
          <Text className="hero-subtitle">{t('common.loading')}</Text>
        </View>
      </View>
    );
  }

  // 联机模式鉴权状态未就绪（unknown）：显示加载中并重查（上方 useEffect），
  // 不落入列表页造成“可看不可操作”的中间态；探测失败时给出明确提示+重试
  if (mode === 'online' && authState === 'unknown') {
    if (initFailed) {
      return (
        <View className={`page ${darkClass}`}>
          <View className="hero">
            <Text className="hero-title">{t('errors.server_unreachable')}</Text>
            <Text className="hero-subtitle">{t('errors.server_unreachable_hint')}</Text>
            <View
              className="btn btn-block mt-l"
              onClick={() => {
                void useAuthStore.getState().init();
              }}
            >
              {t('common.retry')}
            </View>
          </View>
        </View>
      );
    }
    return (
      <View className={`page ${darkClass}`}>
        <View className="hero">
          <Text className="hero-subtitle">{t('common.loading')}</Text>
        </View>
      </View>
    );
  }

  // 联机模式未初始化：显示创建主密码按钮
  if (mode === 'online' && authState === 'uninitialized') {
    return (
      <View className={`page ${darkClass}`}>
        <View className="hero">
          <Image src={logoUrl} className="hero-logo" style={{ width: '64px', height: '64px' }} />
          <Text className="hero-title">{t('index.welcome')}</Text>
          <Text className="hero-subtitle">{t('index.hero_subtitle')}</Text>
          <View
            className="btn btn-block mt-l"
            onClick={() => Taro.navigateTo({ url: '/pages/setup/index' })}
          >
            {t('index.create_master_password')}
          </View>
        </View>
      </View>
    );
  }

  // 联机模式需解锁：显示解锁表单
  if (mode === 'online' && authState === 'needs_unlock') {
    const doUnlock = async () => {
      if (!unlockPwd) {
        Taro.showToast({ title: t('common.pwd_empty'), icon: 'none' });
        return;
      }
      setUnlocking(true);
      try {
        await unlock(unlockPwd, showTotp ? totpCode : undefined);
      } catch (err) {
        // error-text-scope: classifier  // 原始文案仅用于「两步验证码」老服务端兜底判定，展示走 errorText
        const msg = err instanceof Error ? err.message : '';
        // 开启了两步验证的账号：解锁页追加 6 位验证码输入
        // 技术债清理：错误码优先（不再硬匹配中文文案）
        if (apiErrorCode(err) === 'totp_required' || msg.includes(LEGACY_TOTP_MESSAGE)) {
          setShowTotp(true);
          Taro.showToast({ title: t('unlock.err_totp'), icon: 'none' });
        } else {
          // errorText 分桶：网络层错误显示「无法连接到服务器」而非英文技术原文
          //（同步 mobile 2026-09-24 审计）
          Taro.showToast({ title: errorText(err), icon: 'none' });
        }
      } finally {
        setUnlocking(false);
      }
    };
    return (
      <View className={`page ${darkClass}`}>
        <View className="hero">
          <Image src={logoUrl} className="hero-logo" style={{ width: '64px', height: '64px' }} />
          <Text className="hero-title">{t('app.name')}</Text>
          <Text className="hero-subtitle mb-l">{t('index.unlock_subtitle')}</Text>
          <FInput
            className="input"
            password
            placeholder={t('common.master_password')}
            value={unlockPwd}
            onInput={(e) => setUnlockPwd(e.detail.value)}
          />
          {showTotp && (
            <FInput
              className="input mt-s"
              placeholder={t('unlock.totp_placeholder')}
              value={totpCode}
              onInput={(e) => setTotpCode(e.detail.value)}
            />
          )}
          <View
            className="btn btn-block mt-s"
            style={{ opacity: unlocking ? 0.5 : 1 }}
            onClick={doUnlock}
          >
            {unlocking ? t('common.unlocking') : t('common.unlock')}
          </View>
        </View>
      </View>
    );
  }

  // 已解锁：显示主界面

  return (
    <>
      <View className={`page ${darkClass}`}>
        <View className="topbar">
          {selecting ? (
            <>
              <Text className="topbar-back" onClick={exitSelect}>
                <Icon name="close" size={16} />
              </Text>
              <Text className="topbar-title" onClick={toggleAll}>
                {hasAll
                  ? t('common.deselect_all')
                  : selCount
                    ? t('common.select_all_n', { count: selCount })
                    : t('common.select_all')}
              </Text>
              <View className="topbar-actions" />
            </>
          ) : (
            <>
              <Text className="topbar-title">{t('app.name')}</Text>
              <View className="topbar-actions">
                <Text
                  className="icon-btn"
                  onClick={() => Taro.navigateTo({ url: '/pages/settings/index' })}
                >
                  <Icon name="settings" size={16} />
                </Text>
                <Text className="icon-btn" onClick={() => lock()}>
                  <Icon name="lock" size={16} />
                </Text>
              </View>
            </>
          )}
        </View>

        {!selecting && (
          <View className="search-box">
            <View className="search-field">
              <FInput
                key={clearEpoch}
                className="search-input"
                placeholder={t('index.search_placeholder')}
                value={searchInput}
                onInput={(e) => setSearchInput((e.detail as { value: string }).value)}
              />
              {searchInput ? (
                <Text className="search-clear" onClick={clearSearch}>
                  <Icon name="close" size={16} />
                </Text>
              ) : null}
            </View>
          </View>
        )}

        {!selecting && viewMode === 'all' && allTags.length > 0 && (
          <ScrollView
            scrollX
            className="folder-tabs"
            enhanced
            enablePassive
            showScrollbar={false}
            scrollIntoView={
              activeTag === null ? 'ftag-all' : activeTagIdx >= 0 ? `ftag-${activeTagIdx}` : ''
            }
          >
            <View className="folder-tabs-inner">
              <Text
                id="ftag-all"
                className={`folder-chip${activeTag === null ? ' folder-chip-active' : ''}`}
                onClick={() => setActiveTag(null)}
              >
                {t('index.all_tags')}
              </Text>
              {allTags.map((tg, idx) => (
                <Text
                  key={tg}
                  id={`ftag-${idx}`}
                  className={`folder-chip${activeTag === tg ? ' folder-chip-active' : ''}`}
                  onClick={() => setActiveTag(activeTag === tg ? null : tg)}
                >
                  #{tg}
                </Text>
              ))}
            </View>
          </ScrollView>
        )}
        {!selecting && viewMode === 'all' && folders.length > 0 && (
          <ScrollView
            scrollX
            className="folder-tabs"
            enhanced
            enablePassive
            showScrollbar={false}
            scrollIntoView={selectedFolderId ? `fcrumb-${selectedFolderId}` : 'fcrumb-all'}
          >
            <View className="folder-tabs-inner">
              <Text
                id="fcrumb-all"
                className={`folder-chip${selectedFolderId === null ? ' folder-chip-active' : ''}`}
                onClick={() => selectFolder(null)}
              >
                {t('index.tab_all')}
              </Text>
              {folderCrumbsOf(selectedFolderId, folders as Folder[]).map((c) => (
                <Text
                  key={c.id}
                  id={`fcrumb-${c.id}`}
                  className={`folder-chip${selectedFolderId === c.id ? ' folder-chip-active' : ''}`}
                  onClick={() => selectFolder(c.id)}
                >
                  ▸ {c.name}
                </Text>
              ))}
            </View>
          </ScrollView>
        )}
        {!selecting &&
          viewMode === 'all' &&
          subFoldersOf(selectedFolderId, folders as Folder[]).length > 0 && (
            <ScrollView
              scrollX
              className="folder-tabs"
              enhanced
              enablePassive
              showScrollbar={false}
            >
              <View className="folder-tabs-inner">
                {subFoldersOf(selectedFolderId, folders as Folder[]).map((f) => (
                  <View key={f.id} className="folder-chip" onClick={() => selectFolder(f.id)}>
                    <Icon name="folder" size={16} />
                    <Text>{f.name}</Text>
                  </View>
                ))}
              </View>
            </ScrollView>
          )}

        {!selecting && (
          <View className="view-tabs">
            <Text
              className={`view-tab${viewMode === 'all' ? ' view-tab-active' : ''}`}
              onClick={() => {
                setViewMode('all');
                exitSelect();
              }}
            >
              {t('index.tab_all')}
            </Text>
            <Text
              className={`view-tab${viewMode === 'favorite' ? ' view-tab-active' : ''}`}
              onClick={() => {
                setViewMode('favorite');
                exitSelect();
              }}
            >
              {t('index.tab_favorite')}
            </Text>
            <Text
              className={`view-tab${viewMode === 'trash' ? ' view-tab-active' : ''}`}
              onClick={() => {
                setViewMode('trash');
                exitSelect();
              }}
            >
              {t('index.tab_trash')}
            </Text>
            <View
              className="view-tab-action"
              onClick={async () => {
                if (!masterKey) {
                  Taro.showToast({ title: t('common.need_unlock'), icon: 'none' });
                  return;
                }
                try {
                  // 选模板:预设 + 服务端自定义(联机)
                  const customItems = serverTemplates.map((tp) => ({
                    key: `c:${tp.id}`,
                    label: `${tp.name}`,
                  }));
                  const presetItems = PRESET_TEMPLATES.map((tp, i) => ({
                    key: `p:${i}`,
                    label: `${tp.name}`,
                  }));
                  // F11：走统一的 openPickSheet（与选文件夹共用 resolver 槽）——
                  // 否则本 Promise 不在守卫内,被其他入口覆盖时会永久悬空
                  const pick = await openPickSheet({
                    title: t('index.pick_template'),
                    items: [...presetItems, ...customItems],
                  });
                  if (!pick) return;
                  let tplName = '';
                  let content = '';
                  if (pick.startsWith('p:')) {
                    const tpl = PRESET_TEMPLATES[Number(pick.slice(2))]!;
                    tplName = tpl.name;
                    content = fillTemplatePlaceholders(tpl.content);
                  } else {
                    const ct = serverTemplates.find((tp) => `c:${tp.id}` === pick)!;
                    tplName = ct.name;
                    const env = parseEnvelope(ct.content);
                    const pt = await decryptNote(masterKey, env);
                    // 与 web / 安卓口径一致：自定义模板同样做占位符替换，
                    // 否则同一模板在小程序里会留下字面量 {{date}}
                    content = fillTemplatePlaceholders(pt.content);
                  }
                  if (!tplName) return;
                  // 选目标文件夹（与 FAB 新建一致的必选逻辑）
                  let folderId: string | null = selectedFolderId;
                  const folderList = folders as Folder[];
                  if (folderId == null || !folderList.some((f) => f.id === folderId)) {
                    if (folderList.length === 0) {
                      await ensureDefaultContent();
                      const fresh = (await getRepo().loadAll()).folders as Folder[];
                      if (fresh.length === 0) {
                        Taro.showToast({ title: t('index.need_folder'), icon: 'none' });
                        return;
                      }
                      folderId = fresh[0]!.id;
                    } else {
                      folderId = await pickFolderFromList(folderList);
                      if (!folderId) return;
                    }
                  }
                  const doc: NotePlaintext = { title: tplName, content, tags: [] };
                  const noteId = randomUuid();
                  const { json: cipherJson } = await encryptNote(
                    masterKey,
                    doc,
                    noteAad(noteId, useAuthStore.getState().userId ?? '')
                  );
                  const id = await getRepo().createNote({
                    id: noteId,
                    ciphertext: cipherJson,
                    keyVersion: 1,
                    isPinned: false,
                    isFavorite: false,
                    folderId,
                  });
                  Taro.navigateTo({ url: `/pages/note/edit?id=${id}&edit=1` });
                } catch (e: any) {
                  if (e?.errMsg?.includes?.('cancel')) return;
                  Taro.showToast({ title: t('common.create_failed'), icon: 'none' });
                }
              }}
            >
              <Icon name="archive" size={16} />
              <Text>{t('index.tab_template')}</Text>
            </View>
          </View>
        )}

        <ScrollView
          scrollY
          className="flex-1"
          enhanced
          enablePassive
          scrollAnchoring
          lowerThreshold={120}
          scrollTop={scrollTop}
          onScrollToLower={loadMore}
          refresherEnabled
          refresherTriggered={refreshing}
          onRefresherRefresh={() => void onPullRefresh()}
        >
          {/* 顶部锚点：resetListScroll 用 scrollTop 受控回顶，锚点同时兜底空列表 */}
          <View id="list-top" />
          {/* 加载占位只在列表为空（首次加载）时渲染：后台 load（返回本页 /
              data-changed）若在列表顶部插入占位块会把内容整体往下顶，滚动位置跳动 */}
          {loading && notes.length === 0 && <View className="loading">{t('common.loading')}</View>}
          {!loading && loadError && notes.length === 0 && (
            <StatePlate
              illust="error"
              tone="danger"
              title={t('common.load_failed')}
              actions={
                <Text className="btn btn-sm" onClick={() => void load()}>
                  {t('common.retry')}
                </Text>
              }
            />
          )}
          {!loading && !loadError && visibleNotes.length === 0 && (
            <StatePlate
              illust="plain"
              title={
                viewMode === 'trash'
                  ? t('index.empty_trash')
                  : viewMode === 'favorite'
                    ? t('index.empty_favorite')
                    : t('index.empty_notes')
              }
            />
          )}
          {shownNotes.map((n) => {
            const title = plains[n.id]?.title || t('common.unnamed_note');
            const checked = selectedIds.has(n.id);
            return (
              <View
                key={n.id}
                className={`note-row${selecting ? ' select-mode' : ''}${checked ? ' note-row-checked' : ''}`}
              >
                <View className="note-row-head">
                  {selecting && (
                    <View
                      className={`checkbox${checked ? ' checkbox-checked' : ''}`}
                      onClick={() => toggleSelect(n.id)}
                    >
                      {checked && <Icon name="check" size={12} className="checkbox-mark" />}
                    </View>
                  )}
                  <View className="note-icons">
                    {n.isPinned ? <Icon name="pin" size={14} /> : null}
                    {n.isFavorite ? <Icon name="star" size={14} /> : null}
                  </View>
                  <Text
                    className="note-title"
                    onClick={() =>
                      selecting
                        ? toggleSelect(n.id)
                        : Taro.navigateTo({ url: `/pages/note/edit?id=${n.id}` })
                    }
                    onLongPress={() => {
                      if (!selecting) enterSelect(n.id);
                    }}
                  >
                    {title}
                  </Text>
                </View>
                <Text className="note-meta">{formatNoteStamp(n.serverUpdatedAt)}</Text>
                {!selecting && viewMode === 'trash' && (
                  <View className="note-actions">
                    <Text className="btn btn-sm btn-ghost" onClick={() => restoreSingle(n)}>
                      {t('common.restore')}
                    </Text>
                    <Text
                      className="btn btn-sm btn-danger"
                      onClick={() => permanentDeleteSingle(n)}
                    >
                      {t('common.perm_delete')}
                    </Text>
                  </View>
                )}
                {!selecting && viewMode !== 'trash' && (
                  <View className="note-actions">
                    <Text className="btn btn-sm btn-ghost" onClick={() => void pinSingle(n)}>
                      {n.isPinned ? t('index.unpin') : t('index.pin')}
                    </Text>
                    <Text
                      className="btn btn-sm btn-ghost"
                      onClick={async () => {
                        try {
                          const repo = getRepo();
                          await repo.updateNote(n.id, { isFavorite: !n.isFavorite });
                          await load();
                        } catch {
                          Taro.showToast({ title: t('common.save_failed'), icon: 'none' });
                        }
                      }}
                    >
                      {n.isFavorite ? t('index.unfavorite') : t('index.favorite')}
                    </Text>
                    {mode === 'online' && (
                      <View className="btn btn-sm btn-ghost" onClick={() => void shareFromList(n)}>
                        <Icon name="link" size={16} />
                        <Text>{t('index.share')}</Text>
                      </View>
                    )}
                    <Text
                      className="btn btn-sm btn-ghost"
                      onClick={() => {
                        setSelecting(true);
                        toggleSelect(n.id);
                      }}
                    >
                      {t('common.select')}
                    </Text>
                  </View>
                )}
              </View>
            );
          })}
          {/* 渐进渲染：还有未渲染条目时给可点的兜底入口（onScrollToLower 未触发也能加载） */}
          {remaining > 0 && (
            <View className="list-more" onClick={loadMore}>
              <Text>{t('common.load_more', { count: remaining })}</Text>
            </View>
          )}
        </ScrollView>

        {selecting && (
          <View className="batch-bar">
            <Text className="batch-bar-count">
              {t('common.selected_count', { count: selCount })}
            </Text>
            <View className="batch-bar-actions">
              {viewMode !== 'trash' && (
                <>
                  <Text className="batch-btn" onClick={batchMove}>
                    {t('index.batch_move')}
                  </Text>
                  <Text className="batch-btn" onClick={() => batchPatch('isPinned', true)}>
                    {t('index.batch_pin')}
                  </Text>
                  <Text className="batch-btn" onClick={() => batchPatch('isFavorite', true)}>
                    {t('index.batch_favorite')}
                  </Text>
                </>
              )}
              {viewMode === 'trash' ? (
                <>
                  <Text className="batch-btn" onClick={batchRestore}>
                    {t('index.batch_restore')}
                  </Text>
                  <Text className="batch-btn batch-btn-danger" onClick={batchPermDelete}>
                    {t('index.batch_perm_delete')}
                  </Text>
                </>
              ) : (
                <Text className="batch-btn batch-btn-danger" onClick={batchDelete}>
                  {t('index.batch_delete')}
                </Text>
              )}
            </View>
          </View>
        )}

        {!selecting && (
          <View
            className="fab"
            onClick={async () => {
              if (!masterKey) {
                Taro.showToast({ title: t('common.need_unlock'), icon: 'none' });
                return;
              }
              // try 外声明：catch 里的离线入队也需要 noteId/folderId
              const noteId = randomUuid();
              let folderId: string | null = selectedFolderId;
              try {
                // 笔记必须归属文件夹：选中文件夹直接用；否则 ActionSheet 必选
                const folderList = folders as Folder[];
                if (folderId == null || !folderList.some((f) => f.id === folderId)) {
                  if (folderList.length === 0) {
                    await ensureDefaultContent();
                    const fresh = (await getRepo().loadAll()).folders as Folder[];
                    if (fresh.length === 0) {
                      Taro.showToast({ title: t('index.need_folder'), icon: 'none' });
                      return;
                    }
                    folderId = fresh[0]!.id;
                  } else {
                    folderId = await pickFolderFromList(folderList);
                    if (!folderId) return;
                  }
                }
                const empty: NotePlaintext = { title: t('index.new_note'), content: '', tags: [] };
                const { json: cipherJson } = await encryptNote(
                  masterKey,
                  empty,
                  noteAad(noteId, useAuthStore.getState().userId ?? '')
                );
                const id = await getRepo().createNote({
                  id: noteId,
                  ciphertext: cipherJson,
                  keyVersion: 1,
                  isPinned: false,
                  isFavorite: false,
                  folderId,
                });
                Taro.navigateTo({ url: `/pages/note/edit?id=${id}&edit=1` });
              } catch (e: any) {
                if (e?.errMsg?.includes?.('cancel')) return;
                // 网络不可用：新笔记入离线队列（对齐安卓端，弱网不丢笔记）
                if (isNetworkError(e)) {
                  try {
                    const empty: NotePlaintext = {
                      title: t('index.new_note'),
                      content: '',
                      tags: [],
                    };
                    const noteId = randomUuid();
                    const { json: cipherJson } = await encryptNote(
                      masterKey,
                      empty,
                      noteAad(noteId, useAuthStore.getState().userId ?? '')
                    );
                    await enqueueOffline('POST', '/notes', {
                      // 预生成 id 必须随请求体发出：密文 AAD 绑定 noteId||userId，
                      // 服务端若自行生成新 id，重放后客户端用旧 id 解密必然认证失败
                      id: noteId,
                      ciphertext: cipherJson,
                      keyVersion: 1,
                      isPinned: false,
                      isFavorite: false,
                      folderId,
                      clientUpdatedAt: new Date().toISOString(),
                    });
                    Taro.showToast({ title: t('index.offline_queued'), icon: 'none' });
                    return;
                  } catch (queueErr) {
                    // 队列已满等平台错误：给出具体原因,而不是和"网络坏"混为一谈
                    Taro.showToast({ title: errorText(queueErr), icon: 'none', duration: 3000 });
                    return;
                  }
                }
                Taro.showToast({ title: t('common.create_failed'), icon: 'none' });
              }
            }}
          >
            <Text>+</Text>
          </View>
        )}

        {/* pickFolderFromList / 模板选择的半屏弹层。此前从未挂载：setPickSheet 后
          Promise 永不 resolve，新建/模板/批量移动等依赖选文件夹的入口全部无响应 */}
        {pickSheet && <PickSheet {...pickSheet} />}
      </View>
    </>
  );
}
