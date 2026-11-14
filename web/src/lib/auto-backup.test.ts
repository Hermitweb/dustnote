/**
 * auto-backup 测试
 */
import { describe, it, expect, vi } from 'vitest';

// jsdom 无 indexedDB；为 idb-keyval 装一个最简 in-memory 桩
const memoryStore = new Map<string, unknown>();
// auto-backup 只用到 del，但同文件 import 的 diagnostics.ts 会用到 get/set，
// 桩必须覆盖整个 idb-keyval 模块面，否则 logger.info 触发 unhandled rejection。
vi.mock('idb-keyval', () => ({
  get: async (k: string) => memoryStore.get(k),
  set: async (k: string, v: unknown) => {
    memoryStore.set(k, v);
  },
  del: async (k: string) => {
    memoryStore.delete(k);
  },
  clear: async () => {
    memoryStore.clear();
  },
}));

import { clearAutoBackups } from './auto-backup';

describe('auto-backup', () => {
  it('clearAutoBackups 清空两条 key', async () => {
    memoryStore.set('dustnote:auto-backups', { x: 1 });
    memoryStore.set('dustnote:last-auto-backup', '2026-09-25');
    await clearAutoBackups();
    expect(memoryStore.has('dustnote:auto-backups')).toBe(false);
    expect(memoryStore.has('dustnote:last-auto-backup')).toBe(false);
  });
});
