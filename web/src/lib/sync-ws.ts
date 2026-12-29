/**
 * WebSocket 客户端：监听服务端 note_changed / share_changed 广播
 * 详见 update-strategy.md §6.3
 */

import { getDeviceId } from './device';
import { useStore } from './store';
import { useModeStore } from './mode-store';
import { clientStateSync } from './client-state-sync';

const APP_VERSION = __APP_VERSION__;
let ws: WebSocket | null = null;
let reconnectTimer: number | null = null;
// 断线重连指数退避（§5.4）：5s → 10s → 20s → 40s → 60s 封顶，成功连接后重置
let reconnectAttempts = 0;
const RECONNECT_BASE_MS = 5_000;
const RECONNECT_MAX_MS = 60_000;
// 广播防抖：多端并发编辑时每条消息都触发全量 loadAll 会形成请求风暴，
// 合并 300ms 窗口内的 note_changed / share_changed 再拉取一次
let loadDebounceTimer: number | null = null;
const LOAD_DEBOUNCE_MS = 300;
// 断线重连后的全量对账延迟：增量 syncSince 先给秒级一致,
// 30s 后全量 loadAll 兜住永久删除这类不在增量变化集里的状态
let reconcileTimer: number | null = null;
const RECONCILE_DELAY_MS = 30_000;

function scheduleLoadAll(): void {
  if (loadDebounceTimer !== null) return;
  loadDebounceTimer = window.setTimeout(() => {
    loadDebounceTimer = null;
    useStore
      .getState()
      .loadAll()
      .catch(() => {});
  }, LOAD_DEBOUNCE_MS);
}

// 单笔记增量同步（技术债清理）：note_changed 不再触发全量 loadAll,而是按
// noteId 只拉变化的那几条并合并——单笔记编辑是最常见的广播来源,全量拉取
// + 整库解密的成本与其不成比例。同一窗口内按 id 去重（后到的 op 覆盖）。
const pendingNoteChanges = new Map<string, string>();
let noteChangeTimer: number | null = null;

function scheduleNoteChanges(noteId: string, op: string): void {
  pendingNoteChanges.set(noteId, op);
  if (noteChangeTimer !== null) return;
  noteChangeTimer = window.setTimeout(() => {
    noteChangeTimer = null;
    const batch = Array.from(pendingNoteChanges.entries());
    pendingNoteChanges.clear();
    useStore
      .getState()
      .applyRemoteNoteChanges(batch)
      .catch(() => {
        /* 兜底已在 action 内部处理（异常回退全量 loadAll） */
      });
  }, LOAD_DEBOUNCE_MS);
}

function wsUrl(): string {
  // 桌面端 webview origin 是 tauri://localhost，不能用 location.host；
  // 必须从 mode-store 读用户配置的 serverUrl 拼绝对地址，否则桌面端联机模式 WS 永远连不上。
  const { serverUrl } = useModeStore.getState();
  const base = serverUrl ? serverUrl.replace(/\/+$/, '') : `${location.protocol}//${location.host}`;
  const proto = base.startsWith('https')
    ? 'wss:'
    : base.startsWith('http')
      ? 'ws:'
      : location.protocol === 'https:'
        ? 'wss:'
        : 'ws:';
  return `${proto}//${base.replace(/^https?:\/\//, '')}/api/v1/sync/ws`;
}

function getAccessToken(): string | null {
  return useStore.getState().accessToken;
}

export function startSyncWs(): void {
  stopSyncWs();

  const token = getAccessToken();
  if (!token) return;

  // access token 不放 URL query：会原样进入反代 access log，日志泄露即会话劫持。
  // 通过 WebSocket 子协议 ["dustnote", <token>] 携带（服务端从 Sec-WebSocket-Protocol 头读取），
  // 与分享密码不走 URL 的既有约定保持一致。
  const url = `${wsUrl()}?v=${APP_VERSION}&platform=web&deviceId=${getDeviceId()}`;

  try {
    ws = new WebSocket(url, ['dustnote', token]);
  } catch (err) {
    console.error('WS 创建失败', err);
    scheduleReconnect();
    return;
  }

  ws.addEventListener('open', () => {
    // 连接成功：重置指数退避计数
    reconnectAttempts = 0;
    // 连接已恢复：先重放离线队列，再订阅 + 增量拉取
    void useStore
      .getState()
      .flushQueue()
      .finally(() => {
        ws?.send(JSON.stringify({ type: 'subscribe', channels: ['notes', 'shares', 'state'] }));
        // 重连后对账跨端配置/操作状态（有待上传先上传，否则拉取最新）
        clientStateSync.resume();
        // 增量同步（性能）：断线窗口通常只有几秒到几分钟,按 since 水位只拉
        // 变化行,替代整库 loadAll（传输+解密 O(全库)）。
        // 永久删除不进 since 变化集（行已消失）,延迟全量对账兜底最终一致。
        useStore
          .getState()
          .syncSince()
          .catch(() => {});
        reconcileTimer = window.setTimeout(() => {
          reconcileTimer = null;
          useStore
            .getState()
            .loadAll()
            .catch(() => {});
        }, RECONCILE_DELAY_MS);
        // 标记为在线
        useStore.getState().setOnline(true);
      });
  });

  ws.addEventListener('message', (ev) => {
    try {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : '') as {
        type: string;
        noteId?: string;
        shareId?: string;
        op?: string;
        version?: number;
      };
      if (msg.type === 'note_changed' && msg.noteId) {
        // 技术债清理：按 noteId 增量同步（不再整库 loadAll）
        scheduleNoteChanges(msg.noteId, msg.op ?? 'update');
      } else if (msg.type === 'share_changed' && msg.shareId) {
        // 分享变更影响份额列表/编辑器弹层,非高频且无单条读取端点,保持全量
        scheduleLoadAll();
      } else if (msg.type === 'state_changed') {
        // 其他端/服务端修改了功能开关或操作状态：立即拉取（有 pending 则先上传）
        clientStateSync.handleRemoteNotification(msg.version);
      }
    } catch {
      /* ignore */
    }
  });

  // Q7：具名 handler + removeEventListener——stopSyncWs 此前只置 onclose 槽位,
  // addEventListener 注册的 close 监听仍在,主动 stop 后仍触发一次
  // scheduleReconnect(switchMode 瞬间可能复活指向旧 server 的连接)
  const handleClose = (): void => {
    scheduleReconnect();
  };
  const handleError = (): void => {
    ws?.close();
  };
  ws.addEventListener('close', handleClose);
  ws.addEventListener('error', handleError);
  wsCloseHandler = handleClose;
  wsErrorHandler = handleError;
}

/** 当前连接的 close/error 监听（Q7:供 stopSyncWs 精确解绑） */
let wsCloseHandler: (() => void) | null = null;
let wsErrorHandler: (() => void) | null = null;

function scheduleReconnect(): void {
  if (reconnectTimer) return;
  const delay = Math.min(RECONNECT_BASE_MS * 2 ** reconnectAttempts, RECONNECT_MAX_MS);
  reconnectAttempts += 1;
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    if (getAccessToken()) startSyncWs();
  }, delay);
}

export function stopSyncWs(): void {
  if (ws) {
    // Q7：解绑 addEventListener 注册的 close/error 监听,防止主动 stop 后
    // 仍触发 scheduleReconnect（switchMode 瞬间可能复活指向旧 server 的连接）
    if (wsCloseHandler) ws.removeEventListener('close', wsCloseHandler);
    if (wsErrorHandler) ws.removeEventListener('error', wsErrorHandler);
    wsCloseHandler = null;
    wsErrorHandler = null;
    ws.onclose = null;
    ws.close();
    ws = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (loadDebounceTimer !== null) {
    clearTimeout(loadDebounceTimer);
    loadDebounceTimer = null;
  }
  // 增量同步的待处理批次也要清（否则 stop 后仍会拉取旧 server 的单条）
  if (noteChangeTimer !== null) {
    clearTimeout(noteChangeTimer);
    noteChangeTimer = null;
  }
  pendingNoteChanges.clear();
  // 重连后的全量对账定时器同样清：stop 后不该再拉旧 server
  if (reconcileTimer !== null) {
    clearTimeout(reconcileTimer);
    reconcileTimer = null;
  }
}
