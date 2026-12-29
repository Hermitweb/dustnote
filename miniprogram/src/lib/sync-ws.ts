/**
 * WebSocket 客户端:监听服务端 note_changed / share_changed 广播
 * (移植自 web/src/lib/sync-ws.ts,Taro.connectSocket 实现)
 *
 * - token 走子协议 ["dustnote", <token>],不进 URL(避免反代日志泄露会话)
 * - 断线指数退避 5s→10s→…→60s 封顶
 * - note_changed/share_changed → 防抖 300ms 后广播 dustnote:data-changed
 *   (index/folders/trash 已监听该事件自动刷新)
 * - Taro.connectSocket 在部分基础库返回 Promise<SocketTask>,两种形态都兼容
 */

import Taro from '@tarojs/taro';
import { createDeviceIdStore } from '@dustnote/client-core';
import { useModeStore } from './mode-store';
import { useAuthStore, APP_VERSION } from '../state/auth';
import { flushOfflineQueue } from './offline-queue';
import { clientStateSync, startClientStateSync, stopClientStateSync } from './client-state-sync';

// 统一设备 ID：缺失即生成 UUIDv4 并持久化（修复此前只读不写、缺省返回空串导致
// 按设备撤销/灰度分流失效的问题，审计 ARCH-R03）
const deviceIdStore = createDeviceIdStore({
  get: (k) => {
    try {
      return Taro.getStorageSync(k) || null;
    } catch {
      return null;
    }
  },
  set: (k, v) => {
    try {
      Taro.setStorageSync(k, v);
    } catch {
      /* ignore */
    }
  },
});

let task: Taro.SocketTask | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempts = 0;
const RECONNECT_BASE_MS = 5_000;
const RECONNECT_MAX_MS = 60_000;
let loadDebounceTimer: ReturnType<typeof setTimeout> | null = null;
const LOAD_DEBOUNCE_MS = 300;

function getDeviceId(): string {
  return deviceIdStore();
}

function scheduleReload(): void {
  if (loadDebounceTimer !== null) return;
  loadDebounceTimer = setTimeout(() => {
    loadDebounceTimer = null;
    try {
      Taro.eventCenter.trigger('dustnote:data-changed', { source: 'ws' });
    } catch {
      /* ignore */
    }
  }, LOAD_DEBOUNCE_MS);
}

function wsUrl(): string {
  const { serverUrl } = useModeStore.getState();
  const base = (serverUrl ?? '').replace(/\/+$/, '');
  const proto = base.startsWith('https') ? 'wss:' : 'ws:';
  return `${proto}//${base.replace(/^https?:\/\//, '')}/api/v1/sync/ws?v=${APP_VERSION}&platform=miniprogram&deviceId=${getDeviceId()}`;
}

function scheduleReconnect(): void {
  if (reconnectTimer) return;
  const delay = Math.min(RECONNECT_BASE_MS * 2 ** reconnectAttempts, RECONNECT_MAX_MS);
  reconnectAttempts += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (useAuthStore.getState().accessToken) startSyncWs();
  }, delay);
}

function bindTask(t: Taro.SocketTask): void {
  t.onOpen(() => {
    reconnectAttempts = 0;
    // 离线队列重放失败（如服务器暂不可达）不能变成未处理拒绝，静默留给下次
    void flushOfflineQueue()
      .catch(() => undefined)
      .finally(() => {
        try {
          t.send({
            data: JSON.stringify({ type: 'subscribe', channels: ['notes', 'shares', 'state'] }),
          });
        } catch {
          /* ignore */
        }
        // 重连后对账跨端配置/操作状态（有待上传先上传，否则拉取最新）
        clientStateSync.resume();
        scheduleReload();
      });
  });

  t.onMessage((res) => {
    try {
      const msg = JSON.parse(typeof res.data === 'string' ? res.data : '') as {
        type?: string;
        noteId?: string;
        shareId?: string;
        version?: number;
      };
      if (
        (msg.type === 'note_changed' && msg.noteId) ||
        (msg.type === 'share_changed' && msg.shareId)
      ) {
        scheduleReload();
      } else if (msg.type === 'state_changed') {
        // 其他端/服务端修改了功能开关或操作状态：立即拉取（有 pending 则先上传）
        clientStateSync.handleRemoteNotification(msg.version);
      }
    } catch {
      /* ignore */
    }
  });

  t.onClose((res: { code?: number; reason?: string }) => {
    // 诊断日志：code/reason 区分链路失败（1006/空）与鉴权吊销（4001/1008），
    // 服务端握手 401 表现为 code=1006 空原因
    console.log('[WS] closed', res?.code ?? '-', res?.reason ?? '-');
    scheduleReconnect();
  });
  t.onError(() => {
    console.log('[WS] error（多为链路不可达/握手失败）');
    try {
      t.close({});
    } catch {
      /* ignore */
    }
  });
}

export function startSyncWs(): void {
  stopSyncWs();
  const token = useAuthStore.getState().accessToken;
  const { serverUrl } = useModeStore.getState();
  if (!token || !serverUrl) return;
  // 跨端配置/操作状态同步：与 WS 同生命周期（解锁启动、锁定停止）
  void startClientStateSync();

  let t: Taro.SocketTask | null = null;
  try {
    const ret = Taro.connectSocket({
      url: `${wsUrl()}&t=${Date.now()}`,
      protocols: ['dustnote', token],
      fail: () => scheduleReconnect(),
    }) as unknown as Taro.SocketTask | Promise<Taro.SocketTask>;
    if (ret && typeof (ret as Promise<unknown>).then === 'function') {
      // Promise 形态:异步拿 task;拒绝时也要走重连(fail 回调不保证触发)
      void (ret as Promise<Taro.SocketTask>)
        .then((sock) => {
          task = sock;
          if (task) bindTask(task);
        })
        .catch(() => scheduleReconnect());
      return;
    }
    t = ret as Taro.SocketTask;
  } catch {
    scheduleReconnect();
    return;
  }
  if (!t) {
    scheduleReconnect();
    return;
  }
  task = t;
  bindTask(t);
}

export function stopSyncWs(): void {
  stopClientStateSync();
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  // 防抖中的延迟重载必须一并清掉：否则 stop 之后定时器仍会触发
  // dustnote:data-changed，让三个页面做一次已经不需要的全量重载。
  if (loadDebounceTimer !== null) {
    clearTimeout(loadDebounceTimer);
    loadDebounceTimer = null;
  }
  if (task) {
    try {
      task.close({});
    } catch {
      /* ignore */
    }
    task = null;
  }
}
