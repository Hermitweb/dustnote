/**
 * 小程序诊断采集与上报
 *
 * 与 mobile 同口径：只上报到用户自己的服务器（POST /diagnostics/reports），
 * 只采集错误 message（截断并剥离 URL）+ 堆栈 + 版本/设备信息，不含笔记内容与密钥。
 * 本地队列 ≤50 条，上传成功清空，失败保留到下次启动/回前台重试。
 */
import Taro from '@tarojs/taro';
import { getApi } from '../state/auth';
import { APP_VERSION } from '../state/auth';
import { useModeStore } from './mode-store';

const QUEUE_KEY = 'dustnote:diag-queue';
const DISABLED_KEY = 'dustnote:diag-disabled';
const MAX_QUEUE = 50;

export type DiagKind = 'error' | 'rejection' | 'network';

interface DiagEvent {
  kind: DiagKind;
  message: string;
  stack?: string;
  at: string;
}

export interface ServerDiagnosticEvent {
  id: number;
  kind: string;
  message: string;
  stack: string | null;
  platform: string;
  client_version: string;
  device_model: string | null;
  os_version: string | null;
  created_at: string;
}

function loadQueue(): DiagEvent[] {
  try {
    const raw = Taro.getStorageSync(QUEUE_KEY);
    if (!raw) return [];
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(parsed) ? (parsed as DiagEvent[]) : [];
  } catch {
    return [];
  }
}

function truncate(text: string, max: number): string {
  return text.replace(/https?:\/\/\S+/g, '[url]').slice(0, max);
}

export function getDiagnosticsEnabled(): boolean {
  try {
    return Taro.getStorageSync(DISABLED_KEY) !== '1';
  } catch {
    return true;
  }
}

export function setDiagnosticsEnabled(enabled: boolean): void {
  try {
    Taro.setStorageSync(DISABLED_KEY, enabled ? '0' : '1');
    if (!enabled) Taro.removeStorageSync(QUEUE_KEY);
  } catch {
    /* ignore */
  }
}

export function enqueueDiagEvent(kind: DiagKind, message: string, stack?: string): void {
  if (!getDiagnosticsEnabled()) return;
  const norm = truncate(message || '(empty)', 600);
  const ev: DiagEvent = {
    kind,
    message: norm,
    stack: stack ? truncate(stack, 4000) : undefined,
    at: new Date().toISOString(),
  };
  const queue = loadQueue();
  const idx = queue.findIndex((e) => e.kind === kind && e.message === norm);
  if (idx >= 0) queue.splice(idx, 1);
  queue.push(ev);
  if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE);
  try {
    Taro.setStorageSync(QUEUE_KEY, JSON.stringify(queue));
  } catch {
    /* 诊断通道不得成为崩溃源 */
  }
}

let flushInFlight: Promise<void> | null = null;

/** 回传本地队列（联机模式；批量 ≤20 条/请求） */
export function flushDiagnostics(): Promise<void> {
  if (flushInFlight) return flushInFlight;
  flushInFlight = (async () => {
    try {
      if (!getDiagnosticsEnabled()) return;
      const { mode, serverUrl } = useModeStore.getState();
      if (mode !== 'online' || !serverUrl) return;
      const queue = loadQueue();
      if (queue.length === 0) return;
      const batch = queue.slice(-20);
      await getApi().post('/diagnostics/reports', {
        events: batch.map((e) => ({
          kind: e.kind,
          message: e.message,
          stack: e.stack,
          platform: 'miniprogram' as const,
          clientVersion: APP_VERSION,
          deviceModel: 'miniprogram',
        })),
      });
      const rest = queue.slice(0, -batch.length);
      Taro.setStorageSync(QUEUE_KEY, JSON.stringify(rest));
    } catch (err) {
      console.warn(
        '[DustNote] diagnostics flush failed:',
        err instanceof Error ? err.message : err
      );
    }
  })().finally(() => {
    flushInFlight = null;
  });
  return flushInFlight;
}

export async function listServerDiagnostics(): Promise<ServerDiagnosticEvent[]> {
  const r = await getApi().get<{ events: ServerDiagnosticEvent[] }>('/diagnostics');
  return r.events ?? [];
}

export async function clearServerDiagnostics(): Promise<number> {
  const r = await getApi().delete<{ cleared: number }>('/diagnostics');
  return r.cleared ?? 0;
}
