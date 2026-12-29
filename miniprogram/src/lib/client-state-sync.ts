/**
 * 跨端功能配置与操作状态同步（小程序）
 *
 * 与服务端 /api/v1/client-state 对齐：
 * - settings：reducedMotion（小程序可消费）；allowScreenshot/diagnosticsEnabled 由其他端消费，本端原样保留
 * - state：openNoteId / editingNoteId / editing（打开与编辑状态）
 * - Taro storage 缓存 + pending 补丁持久化；离线保留，WS 重连后补传
 * - 其他端或服务端修改后经 WS state_changed 通知拉取并应用
 */
import { useEffect, useState } from 'react';
import Taro from '@tarojs/taro';
import { ClientStateSync, type ClientStateSource } from '@dustnote/client-core';
import type { ClientStateDoc } from '@dustnote/shared';
import { getApi, useAuthStore } from '../state/auth';
import { useModeStore } from './mode-store';
import { useThemeStore } from '../state/theme';

const STORAGE_KEY = 'dustnote_client_state_v1';
const DEVICE_KEY = 'dustnote_device_id';

const remoteListeners = new Set<(doc: ClientStateDoc) => void>();

function readOwnDeviceId(): string {
  try {
    const v = Taro.getStorageSync(DEVICE_KEY);
    return typeof v === 'string' ? v : '';
  } catch {
    return '';
  }
}

export const clientStateSync = new ClientStateSync({
  storage: {
    load: () => {
      try {
        const v = Taro.getStorageSync(STORAGE_KEY);
        return typeof v === 'string' && v ? v : null;
      } catch {
        return null;
      }
    },
    save: (raw) => {
      try {
        if (raw === null) Taro.removeStorageSync(STORAGE_KEY);
        else Taro.setStorageSync(STORAGE_KEY, raw);
      } catch {
        /* ignore */
      }
    },
  },
  api: {
    get: () => getApi().get<ClientStateDoc>('/client-state'),
    patch: (patch, baseVersion) =>
      getApi().patch<ClientStateDoc>('/client-state', { baseVersion, ...patch }),
  },
  canSync: () => useModeStore.getState().mode === 'online' && !!useAuthStore.getState().accessToken,
});

/** 订阅「远端（其他端/服务端）修改」的文档（页面用它同步导航/编辑态） */
export function subscribeRemoteClientState(cb: (doc: ClientStateDoc) => void): () => void {
  remoteListeners.add(cb);
  return () => {
    remoteListeners.delete(cb);
  };
}

/** 本端设备 id（用于识别自身广播回环） */
export function getOwnDeviceId(): string {
  return readOwnDeviceId();
}

function applyClientState(doc: ClientStateDoc, source: ClientStateSource): void {
  if (typeof doc.settings.reducedMotion === 'boolean') {
    useThemeStore.getState().setReducedMotion(doc.settings.reducedMotion);
  }
  if (source !== 'remote') return;
  const own = readOwnDeviceId();
  if (own && doc.updatedBy === own) return;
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
  // 首次升级迁移：服务端尚无 reducedMotion 时把本机已有偏好补传一次
  if (typeof clientStateSync.getSnapshot().settings.reducedMotion !== 'boolean') {
    if (useThemeStore.getState().reducedMotion) {
      clientStateSync.setSettings({ reducedMotion: true });
    }
  }
  clientStateSync.resume();
}

export function stopClientStateSync(): void {
  if (!started) return;
  started = false;
  unsubDoc?.();
  unsubDoc = null;
}

/** 读取/订阅客户端配置与操作状态（React hook） */
export function useClientState(): ClientStateDoc {
  const [doc, setDoc] = useState<ClientStateDoc>(() => clientStateSync.getSnapshot());
  useEffect(() => {
    setDoc(clientStateSync.getSnapshot());
    return clientStateSync.subscribe((next) => setDoc(next));
  }, []);
  return doc;
}
