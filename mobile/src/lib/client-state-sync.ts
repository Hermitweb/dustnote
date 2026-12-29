/**
 * 跨端功能配置与操作状态同步（移动端）
 *
 * 与服务端 /api/v1/client-state 对齐：
 * - settings：allowScreenshot（FLAG_SECURE 开关）、diagnosticsEnabled、reducedMotion
 * - state：openNoteId / editingNoteId / editing（打开与编辑状态）
 * - AsyncStorage 缓存 + pending 补丁持久化；离线保留，online/回前台/WS 重连后补传
 * - 其他端或服务端修改后经 WS state_changed 通知拉取并应用
 */
import { useSyncExternalStore } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { ClientStateSync, type ClientStateSource } from '@dustnote/client-core';
import type { ClientStateDoc } from '@dustnote/shared';
import { api, getDeviceId } from '../api';
import { useAuthStore } from '../state/auth';
import { useModeStore } from './mode-store';
import { getScreenshotAllowed, setScreenshotAllowed } from './screenshot';
import { getDiagnosticsEnabled, setDiagnosticsEnabled } from './diagnostics';
import { useReducedMotionStore } from '../state/reduced-motion';

const STORAGE_KEY = 'dustnote_client_state_v1';

const remoteListeners = new Set<(doc: ClientStateDoc) => void>();
let ownDeviceId: string | null = null;

export const clientStateSync = new ClientStateSync({
  storage: {
    load: () => AsyncStorage.getItem(STORAGE_KEY),
    save: async (raw) => {
      if (raw === null) await AsyncStorage.removeItem(STORAGE_KEY);
      else await AsyncStorage.setItem(STORAGE_KEY, raw);
    },
  },
  api: {
    get: () => api.get<ClientStateDoc>('/client-state'),
    patch: (patch, baseVersion) =>
      api.patch<ClientStateDoc>('/client-state', { baseVersion, ...patch }),
  },
  canSync: () => useModeStore.getState().mode === 'online' && !!useAuthStore.getState().accessToken,
});

/** 本端设备 id（用于识别自身广播回环） */
export function getOwnDeviceId(): string | null {
  return ownDeviceId;
}

/** 订阅「远端（其他端/服务端）修改」的文档（App 用它同步导航） */
export function subscribeRemoteClientState(cb: (doc: ClientStateDoc) => void): () => void {
  remoteListeners.add(cb);
  return () => {
    remoteListeners.delete(cb);
  };
}

function applyClientState(doc: ClientStateDoc, source: ClientStateSource): void {
  if (typeof doc.settings.allowScreenshot === 'boolean') {
    void setScreenshotAllowed(doc.settings.allowScreenshot);
  }
  if (typeof doc.settings.diagnosticsEnabled === 'boolean') {
    void setDiagnosticsEnabled(doc.settings.diagnosticsEnabled);
  }
  if (typeof doc.settings.reducedMotion === 'boolean') {
    useReducedMotionStore.getState().setEnabled(doc.settings.reducedMotion);
  }
  if (source !== 'remote') return;
  if (ownDeviceId && doc.updatedBy === ownDeviceId) return;
  for (const cb of remoteListeners) {
    try {
      cb(doc);
    } catch {
      /* 单个订阅方异常不影响其他订阅 */
    }
  }
}

let started = false;
let unsubDoc: (() => void) | null = null;
let appStateSub: { remove(): void } | null = null;

export async function startClientStateSync(): Promise<void> {
  if (started) {
    clientStateSync.resume();
    return;
  }
  started = true;
  try {
    ownDeviceId = await getDeviceId();
  } catch {
    ownDeviceId = null;
  }
  await clientStateSync.init();
  if (!started) return;
  unsubDoc = clientStateSync.subscribe((doc, meta) => applyClientState(doc, meta.source));
  applyClientState(clientStateSync.getSnapshot(), 'cache');
  // 首次升级迁移：服务端尚无该开关时，把本机已有偏好补传一次
  const snap = clientStateSync.getSnapshot();
  const seed: Record<string, boolean> = {};
  if (typeof snap.settings.allowScreenshot !== 'boolean') {
    try {
      if (await getScreenshotAllowed()) seed.allowScreenshot = true;
    } catch {
      /* ignore */
    }
  }
  if (typeof snap.settings.diagnosticsEnabled !== 'boolean') {
    try {
      if (!(await getDiagnosticsEnabled())) seed.diagnosticsEnabled = false;
    } catch {
      /* ignore */
    }
  }
  if (
    typeof snap.settings.reducedMotion !== 'boolean' &&
    useReducedMotionStore.getState().enabled
  ) {
    seed.reducedMotion = true;
  }
  if (Object.keys(seed).length > 0) clientStateSync.setSettings(seed);
  appStateSub = AppState.addEventListener('change', (state) => {
    if (state === 'active') clientStateSync.resume();
  });
  clientStateSync.resume();
}

export function stopClientStateSync(): void {
  if (!started) return;
  started = false;
  unsubDoc?.();
  unsubDoc = null;
  appStateSub?.remove();
  appStateSub = null;
}

/** 读取/订阅客户端配置与操作状态（React） */
export function useClientState(): ClientStateDoc {
  return useSyncExternalStore(
    (onChange) => clientStateSync.subscribe(() => onChange()),
    () => clientStateSync.getSnapshot(),
    () => clientStateSync.getSnapshot()
  );
}
