/**
 * 跨端功能配置与操作状态同步（Web / Desktop）
 *
 * - 功能开关（allowScreenshot 允许截屏、diagnosticsEnabled 诊断上报）存服务端 /client-state
 * - 操作状态（openNoteId 当前打开笔记、editingNoteId/editing 编辑态）存服务端
 * - 本地缓存 + 待上传补丁持久化 localStorage；离线/断网保留并在 online/WS 重连后补传
 * - 其他端（含服务端管理台）修改后：WS state_changed 通知 → 拉取并应用
 */
import { useSyncExternalStore } from 'react';
import { ClientStateSync, type ClientStateSource } from '@dustnote/client-core';
import {
  getWindowBridge,
  type ClientStateDoc,
  type ClientSettings,
  type ClientOperationState,
} from '@dustnote/shared';
import { api } from './store-helpers';
import { useStore } from './store';
import { useModeStore } from './mode-store';
import { getDeviceId } from './device';
import { setDiagnosticsEnabled } from './error-reporter';

const STORAGE_KEY = 'dustnote_client_state_v1';

export const clientStateSync = new ClientStateSync({
  storage: {
    load: () => {
      try {
        return localStorage.getItem(STORAGE_KEY);
      } catch {
        return null;
      }
    },
    save: (raw) => {
      try {
        if (raw === null) localStorage.removeItem(STORAGE_KEY);
        else localStorage.setItem(STORAGE_KEY, raw);
      } catch {
        /* 存储不可用不阻塞 */
      }
    },
  },
  api: {
    get: () => api().get<ClientStateDoc>('/client-state'),
    patch: (patch, baseVersion) =>
      api().patch<ClientStateDoc>('/client-state', { baseVersion, ...patch }),
  },
  canSync: () => {
    const s = useStore.getState();
    return (
      useModeStore.getState().mode === 'online' && s.authState === 'unlocked' && !!s.accessToken
    );
  },
  onError: () => {
    /* 网络失败静默：引擎保留 pending 并退避重试，online/WS 重连时 resume */
  },
});

/** 应用允许截屏开关到本机（localStorage 兼容桌面启动读取 + Tauri content protection） */
export function applyAllowScreenshotSetting(allow: boolean): void {
  try {
    localStorage.setItem('dustnote_allow_screenshot', allow ? '1' : '0');
  } catch {
    /* ignore */
  }
  try {
    getWindowBridge().__dustnoteSetContentProtected?.(!allow);
  } catch {
    /* ignore */
  }
}

/** 订阅并应用服务端文档（本地变更/远端变更/缓存恢复都会触发） */
function applyClientState(doc: ClientStateDoc, source: ClientStateSource): void {
  if (typeof doc.settings.allowScreenshot === 'boolean') {
    applyAllowScreenshotSetting(doc.settings.allowScreenshot);
  }
  if (typeof doc.settings.diagnosticsEnabled === 'boolean') {
    setDiagnosticsEnabled(doc.settings.diagnosticsEnabled);
  }
  if (source !== 'remote' || doc.updatedBy === getDeviceId()) return;
  // 远端操作状态：其他端（或服务端）切换打开笔记时同步本端导航
  const st = useStore.getState();
  const openId = typeof doc.state.openNoteId === 'string' ? doc.state.openNoteId : null;
  const editing = doc.state.editing === true;
  if (openId !== st.selectedNoteId) {
    if (openId) {
      // selectNote 会清 openNoteInEdit，所以先写入再选笔记
      useStore.setState({ openNoteInEdit: editing });
      st.selectNote(openId);
    } else if (st.selectedNoteId) {
      st.selectNote(null);
    }
  }
}

let started = false;
let unsubDoc: (() => void) | null = null;
let unsubStore: (() => void) | null = null;
let onlineHandler: (() => void) | null = null;
let lastSelectedNoteId: string | null | undefined;

/** 解锁后启动：恢复本地缓存 → 应用 → 对账服务端（拉取/上传 pending） */
export async function startClientStateSync(): Promise<void> {
  if (started) {
    clientStateSync.resume();
    return;
  }
  started = true;
  await clientStateSync.init();
  if (!started) return;
  unsubDoc = clientStateSync.subscribe((doc, meta) => applyClientState(doc, meta.source));
  applyClientState(clientStateSync.getSnapshot(), 'cache');
  lastSelectedNoteId = useStore.getState().selectedNoteId;
  if (typeof useStore.subscribe === 'function') {
    unsubStore = useStore.subscribe((state) => {
      if (state.selectedNoteId === lastSelectedNoteId) return;
      lastSelectedNoteId = state.selectedNoteId;
      if (state.selectedNoteId) {
        clientStateSync.setState({ openNoteId: state.selectedNoteId });
      } else {
        clientStateSync.setState({ openNoteId: null, editingNoteId: null, editing: false });
      }
    });
  }
  onlineHandler = () => clientStateSync.resume();
  window.addEventListener('online', onlineHandler);
  clientStateSync.resume();
}

/** 锁定/登出：停止订阅与在线监听（本地缓存保留供下次启动离线恢复） */
export function stopClientStateSync(): void {
  if (!started) return;
  started = false;
  unsubDoc?.();
  unsubDoc = null;
  unsubStore?.();
  unsubStore = null;
  if (onlineHandler) {
    window.removeEventListener('online', onlineHandler);
    onlineHandler = null;
  }
}

/** 读取/订阅客户端配置与操作状态（React） */
export function useClientState(): ClientStateDoc {
  return useSyncExternalStore(
    (onChange) => clientStateSync.subscribe(() => onChange()),
    () => clientStateSync.getSnapshot(),
    () => clientStateSync.getSnapshot()
  );
}

/** 修改功能开关（本地立即生效 + 立即上传） */
export function setClientSettings(partial: Partial<ClientSettings>): boolean {
  return clientStateSync.setSettings(partial);
}

/** 修改操作状态（本地立即生效 + 立即上传） */
export function setClientOperationState(partial: Partial<ClientOperationState>): boolean {
  return clientStateSync.setState(partial);
}
