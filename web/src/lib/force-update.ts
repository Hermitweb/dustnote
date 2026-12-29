/**
 * 全局 410 强制升级状态
 *
 * 任意 API 请求收到 410 client_version_eol 时由 authFetch 写入；
 * App 订阅后渲染 ForceUpdateOverlay 阻断页面。
 */
import { useSyncExternalStore } from 'react';

export interface ForceUpdateInfo {
  message: string;
  updateUrl?: string;
  version?: string;
}

let info: ForceUpdateInfo | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((l) => {
    try {
      l();
    } catch {
      /* 监听器异常不影响其他订阅者 */
    }
  });
}

export function getForceUpdateInfo(): ForceUpdateInfo | null {
  return info;
}

export function reportForceUpdate(next: ForceUpdateInfo): void {
  if (
    info &&
    info.message === next.message &&
    info.updateUrl === next.updateUrl &&
    info.version === next.version
  ) {
    return;
  }
  info = next;
  emit();
}

export function clearForceUpdate(): void {
  if (!info) return;
  info = null;
  emit();
}

export function subscribeForceUpdate(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useForceUpdateInfo(): ForceUpdateInfo | null {
  return useSyncExternalStore(subscribeForceUpdate, getForceUpdateInfo, getForceUpdateInfo);
}

/** 从 410 响应体解析并上报强制升级信息 */
export function reportForceUpdateFromBody(body: unknown): void {
  const b = (body ?? {}) as {
    message?: string;
    updateUrl?: string;
    forceUpdateVersion?: string;
  };
  const next: ForceUpdateInfo = { message: b.message ?? '' };
  if (b.updateUrl !== undefined) next.updateUrl = b.updateUrl;
  if (b.forceUpdateVersion !== undefined) next.version = b.forceUpdateVersion;
  reportForceUpdate(next);
}
