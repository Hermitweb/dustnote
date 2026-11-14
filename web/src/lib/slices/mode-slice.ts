/**
 * Mode Slice — 单机/联机模式管理、Repository 注入
 */

import type { StateCreator } from 'zustand';
import type { AppMode, DataRepository } from '@dustnote/shared';
import type { StoreState } from '../store';
import { useModeStore } from '../mode-store';
import { createRepository } from '../repository';
import { clearGraceUnlock } from '../grace-unlock';
import i18n from '../i18n';

export interface ModeSlice {
  mode: AppMode;
  repository: DataRepository | null;
  initRepository: () => void;
  switchMode: (target: AppMode, serverUrl?: string | null) => Promise<void>;
}

/** 模式切换的跨模式清理（M13）：离线队列、联机缓存、桌面 refresh token
 * 都属于「旧模式/旧服务器」的会话状态,必须一并清掉,否则遗留 op 会被
 * 重放到新服务器（4xx 直接丢弃）、旧缓存先于新数据渲染、旧 RT 残留被携带。
 * 注意只清 dustnote:notes/folders 缓存键——单机数据在 dustnote:local:* 下,不受影响。 */
async function clearCrossModeState(): Promise<void> {
  try {
    const { clearCache } = await import('../db');
    await clearCache();
  } catch {
    /* ignore */
  }
  try {
    const { clear } = await import('../offline-queue');
    await clear();
  } catch {
    /* ignore */
  }
  try {
    localStorage.removeItem('dustnote_refresh');
  } catch {
    /* ignore */
  }
}

export const createModeSlice: StateCreator<StoreState, [], [], ModeSlice> = (set, get) => ({
  mode: useModeStore.getState().mode,
  repository: null,

  initRepository(): void {
    // 以 mode-store 为准：主 store 的 mode 由 store.ts 的订阅同步，
    // 但 initRepository 可能在订阅生效前/后被调用，直接读源头自愈。
    const mode = useModeStore.getState().mode;
    const repo = createRepository(
      { mode, serverUrl: useModeStore.getState().serverUrl },
      () => get().accessToken
    );
    set({ mode, repository: repo } as Partial<StoreState>);
  },

  async switchMode(target: AppMode, serverUrl: string | null = null): Promise<void> {
    const { masterKey, localAuthBlob } = get();
    if (!get().repository) {
      throw new Error(i18n.t('mode_select.not_ready'));
    }
    if (!masterKey) {
      // 未解锁：无法导出/迁移数据。仅当源侧没有可迁移数据时允许直接切换
      //（全新安装 / 未创建金库），否则引导用户先解锁。
      const hasMigratableData =
        useModeStore.getState().mode === 'standalone' ? !!localAuthBlob : !!get().accessToken;
      if (hasMigratableData) {
        throw new Error(i18n.t('mode_select.local_data_exists'));
      }
      // 无数据 fresh switch：直接切模式并重建鉴权流（authState 交回 checkStatus 探测）
      clearGraceUnlock();
      await clearCrossModeState();
      useModeStore.getState().setMode(target);
      if (target === 'online') {
        useModeStore.getState().setServerUrl(serverUrl || useModeStore.getState().serverUrl);
      } else {
        useModeStore.getState().setServerUrl(null);
      }
      const newRepo = createRepository(
        { mode: target, serverUrl: useModeStore.getState().serverUrl },
        () => get().accessToken
      );
      set({ mode: target, repository: newRepo, authState: 'unknown' } as Partial<StoreState>);
      await get().checkStatus();
      return;
    }
    clearGraceUnlock();
    await clearCrossModeState();
    // 已解锁分支：模式切换只切通道，不做数据自动迁移。
    // 旧实现对目标端执行 clearBusinessData/importBackup——切到联机时该端
    // 尚未注册（无 accessToken），远端操作必然网络失败并回滚，用户看到
    // "切换模式失败: Failed to fetch"（Windows 真机反馈）。现改为：
    // 单机数据保留在本机单机库（不丢），联机走注册/解锁后为空库起步，
    // 需要迁移时用设置里的导出/导入手动完成。
    useModeStore.getState().setMode(target);
    if (target === 'online') {
      useModeStore.getState().setServerUrl(serverUrl || useModeStore.getState().serverUrl);
    } else {
      useModeStore.getState().setServerUrl(null);
    }
    const newRepo = createRepository(
      { mode: target, serverUrl: useModeStore.getState().serverUrl },
      () => get().accessToken
    );
    set({
      mode: target,
      repository: newRepo,
      notes: new Map(),
      notesPlain: new Map(),
      folders: [],
      authState: 'unknown',
      accessToken: null,
      masterKey: null,
    } as Partial<StoreState>);
    await get().checkStatus();
  },
});
