/**
 * 强制升级阻断状态（全局单例）
 *
 * 触发来源：
 * - update-manifest 检查（status === 'force_update'）
 * - 任意 API 请求收到 410 client_version_eol（全局拦截）
 */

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
      /* ignore */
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

/** 从 410 响应体提取强制升级信息 */
export function forceUpdateFromBody(body: unknown): ForceUpdateInfo {
  const b = (body ?? {}) as {
    message?: string;
    updateUrl?: string;
    forceUpdateVersion?: string;
  };
  return {
    message: b.message ?? '',
    updateUrl: b.updateUrl,
    version: b.forceUpdateVersion,
  };
}
