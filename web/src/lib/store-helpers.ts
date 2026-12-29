/**
 * Store 共享工具函数（从 store.ts 提取）
 *
 * 被多个 slice 共用的辅助逻辑集中在此。
 * 使用 Zustand 的 `useStore.getState()` 延迟读取，避免循环依赖。
 */

import { ApiClient, ApiException, hkdf } from '@dustnote/shared';
import type { NoteRow, NotePlaintext } from './store-types';
import { getDeviceId } from './device';
import { useModeStore } from './mode-store';
import { enqueue, OfflineQueueFullError, type QueuedOp } from './offline-queue';
import { toast } from './toast';
import { errorText } from './error-text';
import { reportForceUpdateFromBody } from './force-update';
import type { ConflictContext } from '@dustnote/client-core';

const API_BASE = '/api/v1';
const APP_VERSION = __APP_VERSION__;

/**
 * 构造 ApiClient（联机模式鉴权 / 数据同步用）
 *
 * 基址选择（与 RemoteRepository 保持一致）：
 * - mode-store 中 serverUrl 不为空 → 拼接 `${serverUrl}/api/v1`（桌面端联机模式）
 * - serverUrl 为空 → 同源 `/api/v1`（Web 部署、开发环境 vite proxy）
 *
 * 注意：accessToken 通过 lazy getter 读取，避免模块加载时的循环依赖。
 * 调用方须在 store 初始化后才调用 api()。
 */
let _getAccessToken: (() => string | null) | null = null;
export function setAccessTokenGetter(getter: () => string | null): void {
  _getAccessToken = getter;
}

// ---------- 401 静默刷新 ----------
// access token 15min 过期;refresh token(30d)走 httpOnly cookie。
// 任一 API 请求 401(且非 /auth/ 自身)→ 单飞刷新 → 换新 token 重放原请求;
// 刷新失败(宽限期已过/被踢)→ 广播 auth-expired,界面回到解锁页。
let refreshInFlight: Promise<string | null> | null = null;

async function refreshAccessToken(): Promise<string | null> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        // 跨标签页串行化（M12）：refresh 即轮换且服务端只存单一 hash,两 tab
        // 并发刷新时后到者带着已作废的旧 cookie 必 401 → 被踢回解锁页。
        // Web Locks 让等待者拿到锁后再发起刷新——此时 cookie 已被前一 tab
        // 轮换过,后到者用新 cookie 重试即可成功。不支持的环境退化为
        // 原有的 tab 内单飞。
        const locks = (navigator as Navigator & { locks?: LockManager }).locks;
        const doRefresh = async (): Promise<string | null> => {
          try {
            const { serverUrl } = useModeStore.getState();
            const base = serverUrl ? `${serverUrl.replace(/\/+$/, '')}/api/v1` : API_BASE;
            // 桌面端(Tauri)跨源 SameSite=strict 拦 cookie → 走 X-Refresh-Token
            // header 通道(unlock 响应体自管轮换,同 mobile);web 走 cookie 通道
            const stored = (() => {
              try {
                return localStorage.getItem('dustnote_refresh');
              } catch {
                return null;
              }
            })();
            const headers: Record<string, string> = { 'Content-Type': 'application/json' };
            if (stored) headers['X-Refresh-Token'] = stored;
            const res = await fetch(`${base}/auth/refresh`, {
              method: 'POST',
              credentials: 'include',
              headers,
              body: '{}',
            });
            if (!res.ok) return null;
            const data = (await res.json()) as { accessToken: string; refreshToken?: string };
            if (!data.accessToken) return null;
            if (data.refreshToken && stored) {
              try {
                localStorage.setItem('dustnote_refresh', data.refreshToken);
              } catch {
                /* ignore */
              }
            }
            const { useStore } = await import('./store');
            useStore.setState({ accessToken: data.accessToken });
            return data.accessToken;
          } catch {
            return null;
          }
        };
        if (locks?.request) {
          // F7：locks.request 自身 reject（沙箱 iframe 的 SecurityError）时
          // **回退到无锁路径**而不是返回 null——返回 null 会让 authFetch 把
          // 已解锁用户踢回解锁页（把锁异常误当成会话失效）。并发去重已由
          // refreshInFlight 单飞承担,无锁执行不会造成刷新风暴。
          try {
            return await locks.request('dustnote-refresh', doRefresh);
          } catch {
            return await doRefresh();
          }
        }
        return await doRefresh();
      } finally {
        // 单飞窗口结束后允许下一次刷新(请求完成后清空)
        setTimeout(() => {
          refreshInFlight = null;
        }, 0);
      }
    })();
  }
  return refreshInFlight;
}

const authFetch: typeof fetch = async (url, init?) => {
  let res = await fetch(url, init);
  // 全局 410 拦截：服务端判定客户端版本 EOL → 解析 body 并弹出强制升级阻断页
  if (res.status === 410) {
    try {
      const body = await res.clone().json();
      reportForceUpdateFromBody(body);
    } catch {
      reportForceUpdateFromBody(null);
    }
  }
  if (res.status === 401 && !String(url).includes('/auth/')) {
    const newToken = await refreshAccessToken();
    if (newToken) {
      const headers = new Headers((init ?? {}).headers as HeadersInit | undefined);
      headers.set('Authorization', `Bearer ${newToken}`);
      res = await fetch(url, { ...init, headers });
    } else {
      try {
        const { useStore } = await import('./store');
        useStore.setState({ authState: 'needs_unlock' });
      } catch {
        /* ignore */
      }
    }
  }
  return res;
};

/** 分享页基址:桌面端 tauri origin 不可公开访问,必须用服务器地址 */
export function shareBase(): string {
  const { serverUrl } = useModeStore.getState();
  return serverUrl ? serverUrl.replace(/\/+$/, '') : window.location.origin;
}

/** 带静默刷新的 fetch:401 → /auth/refresh → 重放(供组件直连 API 使用) */
export const authedFetch: typeof fetch = authFetch;

export const api = (): ApiClient => {
  const { serverUrl } = useModeStore.getState();
  const baseUrl = serverUrl ? `${serverUrl.replace(/\/+$/, '')}/api/v1` : API_BASE;
  return new ApiClient({
    baseUrl,
    clientVersion: APP_VERSION,
    platform: 'web',
    channel: 'stable',
    deviceId: getDeviceId(),
    accessToken: _getAccessToken?.() ?? undefined,
    fetch: authFetch,
    // 30s 超时（对齐 mobile，2026-09-24 审计）：浏览器 fetch 对 TCP 黑洞可挂
    // 分钟级，无超时会让鉴权探测停在「加载中」迟迟不落地错误页
    timeoutMs: 30_000,
  });
};

/**
 * 判断错误是否为网络故障（应入队重试）。
 *
 * - fetch 抛 TypeError：DNS 解析失败 / 离线 / CORS 阻断 → 入队
 * - ApiException 5xx：服务端错误，可能恢复 → 入队
 * - ApiException 4xx：客户端错误（如 409 冲突），不可恢复 → 不入队
 */
export function isTransientNetworkError(err: unknown): boolean {
  if (err instanceof ApiException) {
    return err.err.status >= 500;
  }
  return err instanceof TypeError;
}

/**
 * 执行一个 mutation；网络失败时入队等待重放。
 *
 * @param op 入队用的操作描述（method/path/body/noteId）
 * @param fn 实际执行网络的函数
 * @param refreshPendingCount 刷新离线队列计数的回调（由调用方注入，避免循环依赖）
 * @returns 成功返回 true，已入队返回 false
 */
export async function runOrEnqueue(
  op: {
    method: 'POST' | 'PATCH' | 'DELETE';
    path: string;
    body?: unknown;
    noteId?: string;
    conflictCtx?: ConflictContext;
  },
  fn: () => Promise<unknown>,
  refreshPendingCount: () => Promise<void>
): Promise<boolean> {
  try {
    await fn();
    return true;
  } catch (err) {
    if (isTransientNetworkError(err)) {
      try {
        await enqueue(op);
      } catch (enqueueErr) {
        // 队列容量到顶：这不是网络问题,不能当作"已入队"糊弄过去,明确提示。
        // 这里**吞掉**而不是上抛：web 的写路径（Editor 防抖/快捷键）多为
        // `void updateNote(...)`，上抛会变成未处理 rejection；调用方仍以
        // `ok=false` 进入离线态,不会误以为同步已完成。
        if (enqueueErr instanceof OfflineQueueFullError) {
          toast.error(errorText(enqueueErr));
        }
        return false;
      }
      await refreshPendingCount();
      return false;
    }
    throw err;
  }
}

/** flushQueue 重入守卫（模块级，避免并发重放同一批离线操作） */
export const flushingRef = { inFlight: false };

/**
 * 本地明文缓存加密（security.md §3.4）：
 * 缓存明文前先用 masterKey 经 HKDF 派生 localDEK（32B）加密落盘；
 * 未解锁（无 masterKey）时不落明文。lock() 会清掉明文缓存。
 */
const LOCAL_DEK_INFO = 'dustnote-local-dek-v1';
export async function deriveLocalKey(mk: Uint8Array | null): Promise<Uint8Array | null> {
  if (!mk) return null;
  return hkdf(mk, new Uint8Array(0), LOCAL_DEK_INFO, 32);
}

/**
 * 加密缓存笔记到 IndexedDB
 * @param masterKeyGetter 获取当前 masterKey 的回调（避免循环依赖）
 */
export async function cacheNotesLocal(
  notes: Map<string, NoteRow>,
  plain: Map<string, NotePlaintext>,
  masterKeyGetter: () => Uint8Array | null
): Promise<void> {
  const { cacheNotes: cacheNotesRaw } = await import('./db');
  const localKey = (await deriveLocalKey(masterKeyGetter())) ?? undefined;
  return cacheNotesRaw(notes, plain, localKey);
}

/** 重放单个 op：用当前 store 的 accessToken 构造请求 */
export async function replayOp(op: QueuedOp): Promise<void> {
  const client = api();
  await client.request<unknown>(op.method, op.path, op.body);
}
