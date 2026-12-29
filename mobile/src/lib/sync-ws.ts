/**
 * WebSocket 同步客户端（移动端）
 *
 * 与 web/miniprogram 同一份服务端契约（WS /api/v1/sync/ws）：
 * - token 走子协议 ["dustnote", <token>]，不进 URL（避免反代日志泄露会话）
 * - 连接成功后重放离线队列，再订阅 notes/shares 频道
 * - 断线指数退避 5s → 10s → 20s → 40s → 60s 封顶
 * - note_changed / share_changed → 300ms 防抖后通知已订阅的页面刷新
 *
 * 页面订阅 subscribeSyncEvents(cb)（NotesListScreen 用它在另一台设备改笔记后刷新列表）。
 */
import { getDeviceId } from '../api';
import { useAuthStore } from '../state/auth';
import { useModeStore } from './mode-store';
import { APP_VERSION } from './version';
import { flushOfflineQueue } from './offline-queue';
import { clientStateSync } from './client-state-sync';

type SyncListener = () => void;
const listeners = new Set<SyncListener>();

/** 订阅同步事件（页面卸载时调用返回的解绑函数） */
export function subscribeSyncEvents(cb: SyncListener): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

let ws: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempts = 0;
const RECONNECT_BASE_MS = 5_000;
const RECONNECT_MAX_MS = 60_000;
let notifyTimer: ReturnType<typeof setTimeout> | null = null;
const NOTIFY_DEBOUNCE_MS = 300;
/** 期望处于连接状态（stop 后为 false，阻止异步 start 中途复活） */
let active = false;

function scheduleNotify(): void {
  if (notifyTimer !== null) return;
  notifyTimer = setTimeout(() => {
    notifyTimer = null;
    for (const cb of listeners) {
      try {
        cb();
      } catch {
        /* 单个订阅方异常不影响其他订阅 */
      }
    }
  }, NOTIFY_DEBOUNCE_MS);
}

function scheduleReconnect(): void {
  if (reconnectTimer) return;
  const delay = Math.min(RECONNECT_BASE_MS * 2 ** reconnectAttempts, RECONNECT_MAX_MS);
  reconnectAttempts += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (
      active &&
      useModeStore.getState().mode === 'online' &&
      useAuthStore.getState().accessToken
    ) {
      void startSyncWs();
    }
  }, delay);
}

function wsUrl(deviceId: string): string | null {
  const { serverUrl } = useModeStore.getState();
  if (!serverUrl) return null;
  const base = serverUrl.replace(/\/+$/, '');
  const proto = base.startsWith('https') ? 'wss:' : 'ws:';
  // serverUrl 可能带 /api/v1 后缀（resolveBaseUrl 兼容两种写法）
  const host = base.replace(/^https?:\/\//, '').replace(/\/api\/v1$/, '');
  return `${proto}//${host}/api/v1/sync/ws?v=${APP_VERSION}&platform=android&deviceId=${encodeURIComponent(deviceId)}`;
}

export async function startSyncWs(): Promise<void> {
  stopSyncWs();
  active = true;
  const token = useAuthStore.getState().accessToken;
  if (!token) return;
  let deviceId: string;
  try {
    deviceId = await getDeviceId();
  } catch {
    return;
  }
  if (!active) return;
  const url = wsUrl(deviceId);
  if (!url) return;

  let sock: WebSocket;
  try {
    sock = new WebSocket(url, ['dustnote', token]);
  } catch {
    scheduleReconnect();
    return;
  }
  ws = sock;

  sock.onopen = () => {
    reconnectAttempts = 0;
    void flushOfflineQueue()
      .catch(() => undefined)
      .finally(() => {
        try {
          sock.send(JSON.stringify({ type: 'subscribe', channels: ['notes', 'shares', 'state'] }));
        } catch {
          /* ignore */
        }
        // 重连后对账跨端配置/操作状态（有待上传先上传，否则拉取最新）
        clientStateSync.resume();
        scheduleNotify();
      });
  };
  sock.onmessage = (ev: { data?: unknown }) => {
    try {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : '') as {
        type?: string;
        noteId?: string;
        shareId?: string;
        version?: number;
      };
      if (msg.type === 'note_changed' || msg.type === 'share_changed') {
        scheduleNotify();
      } else if (msg.type === 'state_changed') {
        // 其他端/服务端修改了功能开关或操作状态：立即拉取（有 pending 则先上传）
        clientStateSync.handleRemoteNotification(msg.version);
      }
    } catch {
      /* ignore */
    }
  };
  sock.onclose = () => {
    if (ws === sock) ws = null;
    if (active) scheduleReconnect();
  };
  sock.onerror = () => {
    try {
      sock.close();
    } catch {
      /* ignore */
    }
  };
}

export function stopSyncWs(): void {
  active = false;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (notifyTimer) {
    clearTimeout(notifyTimer);
    notifyTimer = null;
  }
  if (ws) {
    const sock = ws;
    ws = null;
    sock.onopen = null;
    sock.onmessage = null;
    sock.onclose = null;
    sock.onerror = null;
    try {
      sock.close();
    } catch {
      /* ignore */
    }
  }
}
