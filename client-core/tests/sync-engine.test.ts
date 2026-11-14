import { describe, it, expect, vi } from 'vitest';
import { SyncEngine, type SyncEngineHooks } from '../src/sync-engine.js';
import { OfflineQueue, MemoryQueueStorage, type QueuedOp } from '../src/offline-queue.js';

/** 构造一个 ApiException 鸭子类型（与 web ApiException 结构一致） */
function apiErr(status: number, data?: unknown): unknown {
  return { err: { status, data, code: 'x', message: 'm' } };
}

async function setup(
  ops: Array<Omit<QueuedOp, 'id' | 'createdAt' | 'retries'>>
): Promise<{ queue: OfflineQueue; replay: ReturnType<typeof vi.fn> }> {
  const storage = new MemoryQueueStorage();
  const queue = new OfflineQueue(storage);
  for (const op of ops) await queue.enqueue(op);
  const replay = vi.fn();
  return { queue, replay };
}

describe('SyncEngine.flush', () => {
  it('replays all ops successfully, removes them, remaining=0', async () => {
    const { queue, replay } = await setup([
      { method: 'PATCH', path: '/notes/1', body: {} },
      { method: 'PATCH', path: '/notes/2', body: {} },
    ]);
    replay.mockResolvedValue(undefined);
    const onFlushed = vi.fn();
    const engine = new SyncEngine(queue, { replayOp: replay, onFlushed });

    const summary = await engine.flush();

    expect(replay).toHaveBeenCalledTimes(2);
    expect(summary.remaining).toBe(0);
    expect(summary.hadConflict).toBe(false);
    expect(onFlushed).toHaveBeenCalledWith({
      hadConflict: false,
      remaining: 0,
      rateLimited: false,
      authHalt: false,
    });
  });

  it('empty queue → no replay, remaining=0', async () => {
    const { queue, replay } = await setup([]);
    const engine = new SyncEngine(queue, { replayOp: replay });
    const summary = await engine.flush();
    expect(replay).not.toHaveBeenCalled();
    expect(summary.remaining).toBe(0);
  });

  it('409 → calls onConflict with server data, removes op', async () => {
    const { queue, replay } = await setup([
      { method: 'PATCH', path: '/notes/1', body: {}, noteId: 'n1' },
    ]);
    const serverCurrent = { id: 'n1', version: 5, ciphertext: 'enc' };
    replay.mockRejectedValueOnce(apiErr(409, { current: serverCurrent }));
    const onConflict = vi.fn().mockResolvedValue(true);
    const engine = new SyncEngine(queue, { replayOp: replay, onConflict });

    const summary = await engine.flush();

    expect(onConflict).toHaveBeenCalledTimes(1);
    const [opArg, dataArg] = onConflict.mock.calls[0]!;
    expect(opArg.path).toBe('/notes/1');
    expect(dataArg).toEqual({ current: serverCurrent });
    expect(summary.hadConflict).toBe(true);
    expect(await queue.size()).toBe(0); // op removed
  });

  it('409 without onConflict hook → still removes op (no crash)', async () => {
    const { queue, replay } = await setup([{ method: 'PATCH', path: '/notes/1', body: {} }]);
    replay.mockRejectedValueOnce(apiErr(409, { current: {} }));
    const engine = new SyncEngine(queue, { replayOp: replay });

    const summary = await engine.flush();

    expect(summary.hadConflict).toBe(true);
    expect(await queue.size()).toBe(0);
  });

  it('other 4xx (e.g. 404) → removes op, hadConflict=true', async () => {
    const { queue, replay } = await setup([{ method: 'DELETE', path: '/notes/1/permanent' }]);
    replay.mockRejectedValueOnce(apiErr(404));
    const engine = new SyncEngine(queue, { replayOp: replay });

    const summary = await engine.flush();

    expect(summary.hadConflict).toBe(true);
    expect(await queue.size()).toBe(0);
  });

  it('5xx → bumpRetries + keeps op, continues to next', async () => {
    const { queue, replay } = await setup([
      { method: 'PATCH', path: '/notes/1', body: {} },
      { method: 'PATCH', path: '/notes/2', body: {} },
    ]);
    // 第一条 500（保留+退避），第二条成功
    replay.mockRejectedValueOnce(apiErr(500)).mockResolvedValueOnce(undefined);
    const engine = new SyncEngine(queue, { replayOp: replay });

    const summary = await engine.flush();

    expect(replay).toHaveBeenCalledTimes(2);
    expect(await queue.size()).toBe(1); // 第一条保留
    expect(summary.remaining).toBe(1);
  });

  it('429 → 中止本轮、队列完整保留、不消耗重试预算（M3）', async () => {
    const { queue, replay } = await setup([
      { method: 'POST', path: '/notes', body: {} },
      { method: 'PATCH', path: '/notes/2', body: {} },
    ]);
    replay.mockRejectedValue(apiErr(429)); // 持续限流
    const engine = new SyncEngine(queue, { replayOp: replay });

    const summary = await engine.flush();

    // 第一条 429 即中止：第二条不再尝试（避免继续撞限流）
    expect(replay).toHaveBeenCalledTimes(1);
    expect(summary.rateLimited).toBe(true);
    expect(summary.remaining).toBe(2); // 两条都完整保留
    // 重试预算未被消耗：retries 仍为 0（此前 bumpRetries 到阈值会静默删 op）
    const remaining = await queue.peekAll();
    expect(remaining).toHaveLength(2);
    expect(remaining[0]!.retries).toBe(0);
  });

  it('429 反复触发也不会丢 op（30 轮 flush 后队列仍完整）', async () => {
    const { queue, replay } = await setup([{ method: 'POST', path: '/notes', body: {} }]);
    replay.mockRejectedValue(apiErr(429));
    const engine = new SyncEngine(queue, { replayOp: replay });

    // 429 分支不再 sleep/bumpRetries,30 轮 flush 很快且 op 永不被移除
    for (let i = 0; i < 30; i++) {
      const s = await engine.flush();
      expect(s.rateLimited).toBe(true);
    }

    const remaining = await queue.peekAll();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.retries).toBe(0);
  });

  it('TypeError (network down) → stops, keeps remaining', async () => {
    const { queue, replay } = await setup([
      { method: 'PATCH', path: '/notes/1', body: {} },
      { method: 'PATCH', path: '/notes/2', body: {} },
      { method: 'PATCH', path: '/notes/3', body: {} },
    ]);
    // 第一条 TypeError → 停止，后两条不再 replay
    replay.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const engine = new SyncEngine(queue, { replayOp: replay });

    const summary = await engine.flush();

    expect(replay).toHaveBeenCalledTimes(1);
    expect(await queue.size()).toBe(3); // 全部保留
    expect(summary.remaining).toBe(3);
  });

  it('unknown error → 有界重试而非静默删除（C-H 对齐 web flushQueue）', async () => {
    // 静默 remove 就是静默丢数据：未知错误此前被当作「丢弃避免阻塞」处理,
    // 与 web 端「走 5xx 同款有界重试 + 留日志」的语义不一致。
    vi.useFakeTimers();
    try {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { queue, replay } = await setup([{ method: 'PATCH', path: '/notes/1', body: {} }]);
      replay.mockRejectedValueOnce(new Error('weird'));
      const engine = new SyncEngine(queue, { replayOp: replay });

      const promise = engine.flush();
      await vi.runAllTimersAsync();
      await promise;

      expect(await queue.size()).toBe(1);
      expect((await queue.peek())?.retries).toBe(1);
      expect(warn).toHaveBeenCalledWith(
        '[sync] unknown error replaying op',
        '/notes/1',
        'PATCH',
        expect.any(Error)
      );
      warn.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  for (const status of [401, 403]) {
    it(`${status} → 鉴权中止：队列完整保留、不消耗重试预算（C-H 对齐 web）`, async () => {
      const { queue, replay } = await setup([
        { method: 'POST', path: '/notes', body: {} },
        { method: 'PATCH', path: '/notes/2', body: {} },
      ]);
      replay.mockRejectedValue(apiErr(status));
      const engine = new SyncEngine(queue, { replayOp: replay });

      const summary = await engine.flush();

      // 第一条即中止：第二条不再尝试
      expect(replay).toHaveBeenCalledTimes(1);
      expect(summary.authHalt).toBe(true);
      expect(summary.rateLimited).toBe(false);
      expect(summary.remaining).toBe(2); // 两条都完整保留
      const remaining = await queue.peekAll();
      expect(remaining).toHaveLength(2);
      expect(remaining[0]!.retries).toBe(0); // 重试预算未被消耗
    });
  }

  it('401 中止后，恢复登录的下一轮 flush 能正常重放（不永久卡死）', async () => {
    const { queue, replay } = await setup([{ method: 'PATCH', path: '/notes/1', body: {} }]);
    replay.mockRejectedValueOnce(apiErr(401)).mockResolvedValueOnce(undefined);
    const engine = new SyncEngine(queue, { replayOp: replay });

    const first = await engine.flush();
    expect(first.authHalt).toBe(true);
    expect(await queue.size()).toBe(1);

    const second = await engine.flush();
    expect(second.authHalt).toBe(false);
    expect(second.remaining).toBe(0);
    expect(await queue.size()).toBe(0);
  });

  it('其他 4xx（404）移除时留有告警日志（不再无迹可寻）', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { queue, replay } = await setup([{ method: 'DELETE', path: '/notes/1/permanent' }]);
    replay.mockRejectedValueOnce(apiErr(404));
    const engine = new SyncEngine(queue, { replayOp: replay });

    await engine.flush();
    expect(await queue.size()).toBe(0);
    expect(warn).toHaveBeenCalledWith(
      '[sync] dropping op on client error',
      '/notes/1/permanent',
      'DELETE',
      404
    );
    warn.mockRestore();
  });

  it('reentrancy guard: concurrent flush runs once', async () => {
    const { queue, replay } = await setup([{ method: 'PATCH', path: '/notes/1', body: {} }]);
    // 让 replay 慢一点，以便并发触发第二次 flush
    replay.mockImplementation(() => new Promise((r) => setTimeout(() => r(undefined), 20)));
    const engine = new SyncEngine(queue, { replayOp: replay });

    const [a, b] = await Promise.all([engine.flush(), engine.flush()]);

    // 第二次因重入守卫直接返回，不重复 replay
    expect(replay).toHaveBeenCalledTimes(1);
    // 第一次 flush 处理完整个队列
    expect(a.remaining).toBe(0);
    // 第二次早返回，未处理；remaining 可能是 0 或 1（取决于与第一次的竞态），
    // 关键保证是 replay 只被调用一次（重入守卫生效）
    expect(b.remaining).toBeGreaterThanOrEqual(0);
  });

  it('onConflict failure does not crash flush (op still removed)', async () => {
    const { queue, replay } = await setup([{ method: 'PATCH', path: '/notes/1', body: {} }]);
    replay.mockRejectedValueOnce(apiErr(409, { current: {} }));
    const onConflict = vi.fn().mockRejectedValue(new Error('merge boom'));
    const engine = new SyncEngine(queue, { replayOp: replay, onConflict });

    const summary = await engine.flush();
    expect(summary.hadConflict).toBe(true);
    expect(await queue.size()).toBe(0);
  });

  it('custom classifyError is respected', async () => {
    const { queue, replay } = await setup([{ method: 'PATCH', path: '/notes/1', body: {} }]);
    // 抛一个非标准错误，用自定义分类器把它归为 409
    replay.mockRejectedValueOnce({ kind: 'version_conflict', serverNote: { v: 9 } });
    const onConflict = vi.fn().mockResolvedValue(true);
    const classifyError = (err: unknown) => {
      const e = err as { kind?: string; serverNote?: unknown };
      if (e && e.kind === 'version_conflict') {
        return { status: 409, data: e.serverNote };
      }
      return null;
    };
    const engine = new SyncEngine(queue, {
      replayOp: replay,
      onConflict,
      classifyError,
    } as SyncEngineHooks);

    const summary = await engine.flush();
    expect(onConflict).toHaveBeenCalledWith(expect.anything(), { v: 9 });
    expect(summary.hadConflict).toBe(true);
  });
});
