/**
 * offline-queue 容量上限测试（P0-5）：
 * 真实操作 MemoryQueueStorage，锁死 MAX_QUEUE_OPS / MAX_QUEUE_BYTES 两条边界。
 */
import { describe, it, expect } from 'vitest';
import {
  OfflineQueue,
  MemoryQueueStorage,
  MAX_QUEUE_OPS,
  MAX_QUEUE_BYTES,
  OfflineQueueFullError,
  type QueuedOp,
} from './offline-queue';

function makeQueue() {
  const storage = new MemoryQueueStorage();
  return new OfflineQueue(storage);
}

/** 构造一条最小合法 QueuedOp（method/path/body），id/createdAt/retries 由 enqueue 填。 */
function op(noteTitle: string): Omit<QueuedOp, 'id' | 'createdAt' | 'retries'> {
  return { method: 'PATCH', path: '/notes/abc', body: { title: noteTitle } };
}

describe('OfflineQueue 容量上限', () => {
  it('正常入队：未达上限时接受', async () => {
    const q = makeQueue();
    const full = await q.enqueue(op('a'));
    expect(full.id).toBeTruthy();
    expect(full.retries).toBe(0);
    expect(await q.size()).toBe(1);
  });

  // 这两条要在内存里真跑满队列（OPS 上限逐条入队 / 600KB × 8 条做体积累加），
  // CI runner 上曾撞 5s 默认超时（node 22 三次里偶发一次）。给足预算，别让它变成假红。
  it(
    'MAX_QUEUE_OPS 上限：达到上限后再入队抛 OfflineQueueFullError',
    async () => {
      const q = makeQueue();
      for (let i = 0; i < MAX_QUEUE_OPS; i++) await q.enqueue(op(`n${i}`));
      expect(await q.size()).toBe(MAX_QUEUE_OPS);
      await expect(q.enqueue(op('overflow'))).rejects.toBeInstanceOf(OfflineQueueFullError);
      // 拒绝后队列不变
      expect(await q.size()).toBe(MAX_QUEUE_OPS);
    },
    30_000
  );

  it(
    'MAX_QUEUE_BYTES 上限：累计体积超 5MB 时抛错',
    async () => {
      const q = makeQueue();
      // 单条 600KB；7 条 = 4.2MB（不超 5MB），第 8 条 → 4.8MB 仍不超，
      // 第 9 条 → 5.4MB 必超 MAX_QUEUE_BYTES(5MB)。
      const big = 'x'.repeat(600 * 1024);
      for (let i = 0; i < 8; i++) await q.enqueue(op(big));
      expect(await q.size()).toBe(8);
      await expect(q.enqueue(op(big))).rejects.toBeInstanceOf(OfflineQueueFullError);
      // 拒绝后队列不变
      expect(await q.size()).toBe(8);
      expect(MAX_QUEUE_BYTES).toBe(5 * 1024 * 1024);
    },
    30_000
  );

  it('remove 后腾出空间，可再入队', async () => {
    const q = makeQueue();
    for (let i = 0; i < MAX_QUEUE_OPS; i++) await q.enqueue(op(`n${i}`));
    const first = await q.peek();
    await q.remove(first!.id);
    expect(await q.size()).toBe(MAX_QUEUE_OPS - 1);
    const added = await q.enqueue(op('new'));
    expect(added.id).toBeTruthy();
    expect(await q.size()).toBe(MAX_QUEUE_OPS);
  });

  it('clear 后恢复容量', async () => {
    const q = makeQueue();
    for (let i = 0; i < MAX_QUEUE_OPS; i++) await q.enqueue(op(`n${i}`));
    await q.clear();
    expect(await q.size()).toBe(0);
    await expect(q.enqueue(op('ok'))).resolves.toBeDefined();
  });
});

/** 会失败的存储后端：save 抛错、load/clear 正常 */
class FailingStorage extends MemoryQueueStorage {
  async save(): Promise<void> {
    throw new Error('quota exceeded');
  }
}

describe('OfflineQueue 字节计量与持久化一致性（2026-11 审计）', () => {
  it('中文按 UTF-8 真实字节计：同长度的中英内容不再等价', async () => {
    // 阈值 300 字节。ASCII 载荷 59+100=159 字节 → 通过；
    // 中文载荷 59+300=359 字节 → 拒绝。旧算法按 UTF-16 码元算两者都是 159，
    // 会误判为都放得下,5MB 闸在中文笔记场景下形同虚设。
    const ascii = new OfflineQueue(new MemoryQueueStorage(), 300);
    await expect(ascii.enqueue(op('x'.repeat(100)))).resolves.toBeDefined();
    expect(await ascii.size()).toBe(1);

    const cjk = new OfflineQueue(new MemoryQueueStorage(), 300);
    await expect(cjk.enqueue(op('笔'.repeat(100)))).rejects.toBeInstanceOf(OfflineQueueFullError);
    expect(await cjk.size()).toBe(0);
  });

  it('emoji 代理对按 4 字节计', async () => {
    // 阈值 200：'⭐'×50 的 UTF-8 载荷 59+200=259 → 拒绝；
    // 若按 UTF-16 码元（每星 2 位）只有 159 → 会被错误放行。
    const q = new OfflineQueue(new MemoryQueueStorage(), 200);
    await expect(q.enqueue(op('⭐'.repeat(50)))).rejects.toBeInstanceOf(OfflineQueueFullError);
    expect(await q.size()).toBe(0);
  });

  it('persist 失败时回滚内存缓存，不留下"幽灵 op"', async () => {
    const q = new OfflineQueue(new FailingStorage());
    await expect(q.enqueue(op('a'))).rejects.toThrow(/quota exceeded/);
    // 关键断言：内存缓存也必须退回原状,否则 size/peekAll 会基于一条从未落盘的 op
    expect(await q.size()).toBe(0);
    expect(await q.peekAll()).toEqual([]);
  });

  it('可通过构造参数覆盖字节上限（平台单 key 天花板更低时必须下调）', async () => {
    // 默认 MAX_QUEUE_BYTES(5MB) 对微信小程序单 key 1MB 来说永远撞不到，
    // 必须允许按平台传入更低的闸值。
    const q = new OfflineQueue(new MemoryQueueStorage(), 20);
    await expect(q.enqueue(op('任意长度内容'))).rejects.toBeInstanceOf(OfflineQueueFullError);
    expect(await q.size()).toBe(0);
  });
});
