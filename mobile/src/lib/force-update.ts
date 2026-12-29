/**
 * 强制升级阻断状态（全局单例）
 *
 * 触发来源：
 * - 启动/回前台检查 update-manifest（status === 'force_update'）
 * - 任意 API 请求收到 410 client_version_eol（全局拦截）
 *
 * 阻断页由 App 根组件订阅渲染；用户只能重试或前往下载。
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

/** 从 API 异常中提取 410 强制升级信息（非 410 返回 null） */
export function forceUpdateFromError(err: unknown): ForceUpdateInfo | null {
  const e = err as
    | { err?: { status?: number; code?: string; message?: string; data?: unknown } }
    | null
    | undefined;
  if (e?.err?.status !== 410) return null;
  const data = (e.err.data ?? {}) as {
    message?: string;
    updateUrl?: string;
    forceUpdateVersion?: string;
  };
  // error-text-scope: payload —— 410 响应体服务端提示文案，供阻断页展示
  const message = data.message ?? e.err.message ?? '';
  const info: ForceUpdateInfo = { message };
  if (data.updateUrl !== undefined) info.updateUrl = data.updateUrl;
  if (data.forceUpdateVersion !== undefined) info.version = data.forceUpdateVersion;
  return info;
}
