import { describe, it, expect, vi } from 'vitest';
import {
  applyClientStatePatch,
  EMPTY_CLIENT_STATE,
  type ClientStateDoc,
  type ClientStatePatch,
} from '@dustnote/shared';
import {
  ClientStateSync,
  type ClientStateApi,
  type ClientStateStorage,
  type ClientStateSource,
} from './client-state-sync.js';

class MemoryStorage implements ClientStateStorage {
  raw: string | null = null;
  saves = 0;
  load(): string | null {
    return this.raw;
  }
  save(raw: string | null): void {
    this.saves += 1;
    this.raw = raw;
  }
}

class FakeServer {
  doc: ClientStateDoc = { ...EMPTY_CLIENT_STATE, settings: {}, state: {} };
  patchCalls: Array<{ patch: ClientStatePatch; baseVersion: number }> = [];
  getCalls = 0;
  failPatchTimes = 0;
  conflictNext = false;
  updatedBy = 'device-a';

  private conflict(): Error {
    const e = new Error('version_mismatch') as Error & {
      err: { status: number; data: unknown };
    };
    e.err = { status: 409, data: { error: 'version_mismatch', current: this.doc } };
    return e;
  }

  api(): ClientStateApi {
    return {
      get: async () => {
        this.getCalls += 1;
        return this.doc;
      },
      patch: async (patch: ClientStatePatch, baseVersion: number) => {
        this.patchCalls.push({ patch, baseVersion });
        if (this.failPatchTimes > 0) {
          this.failPatchTimes -= 1;
          throw new Error('offline');
        }
        if (this.conflictNext || baseVersion !== this.doc.version) {
          this.conflictNext = false;
          throw this.conflict();
        }
        const next = applyClientStatePatch(this.doc, patch);
        this.doc = {
          ...next,
          version: this.doc.version + 1,
          updatedAt: new Date().toISOString(),
          updatedBy: this.updatedBy,
        };
        return this.doc;
      },
    };
  }
}

const flushMicrotasks = () => new Promise((r) => setTimeout(r, 0));

describe('ClientStateSync', () => {
  it('init 从缓存恢复文档与待上传补丁，并通知订阅方', async () => {
    const storage = new MemoryStorage();
    const server = new FakeServer();
    const a = new ClientStateSync({ storage, api: server.api() });
    a.setSettings({ allowScreenshot: true });
    await flushMicrotasks();
    expect(a.getSnapshot().settings.allowScreenshot).toBe(true);

    const b = new ClientStateSync({ storage, api: server.api() });
    const events: ClientStateSource[] = [];
    b.subscribe((_doc, meta) => events.push(meta.source));
    await b.init();
    expect(b.getSnapshot().settings.allowScreenshot).toBe(true);
    expect(events).toEqual(['cache']);
  });

  it('setSettings：本地乐观更新 + 立即上传，成功后 version 更新且 pending 清空', async () => {
    const storage = new MemoryStorage();
    const server = new FakeServer();
    const sync = new ClientStateSync({ storage, api: server.api() });
    await sync.init();
    const ok = sync.setSettings({ allowScreenshot: true });
    expect(ok).toBe(true);
    expect(sync.getSnapshot().settings.allowScreenshot).toBe(true);
    expect(sync.hasPending()).toBe(true);
    await flushMicrotasks();
    expect(server.patchCalls).toHaveLength(1);
    expect(server.patchCalls[0]).toEqual({
      patch: { settings: { allowScreenshot: true }, state: {} },
      baseVersion: 0,
    });
    expect(sync.hasPending()).toBe(false);
    expect(sync.getSnapshot().version).toBe(1);
    expect(server.doc.settings.allowScreenshot).toBe(true);
    // 缓存里也持久化了服务端确认的版本
    expect(JSON.parse(storage.raw!).doc.version).toBe(1);
  });

  it('无实际变化的 setState/setSettings 不上传（避免广播回环）', async () => {
    const storage = new MemoryStorage();
    const server = new FakeServer();
    const sync = new ClientStateSync({ storage, api: server.api() });
    await sync.init();
    sync.setState({ openNoteId: 'n1', editing: false });
    sync.setSettings({ allowScreenshot: false });
    await flushMicrotasks();
    const calls = server.patchCalls.length;
    expect(sync.setState({ openNoteId: 'n1', editing: false })).toBe(false);
    expect(sync.setSettings({ allowScreenshot: false })).toBe(false);
    await flushMicrotasks();
    expect(server.patchCalls.length).toBe(calls);
  });

  it('离线：上传失败保留 pending 并持久化，resume() 重连后补传成功', async () => {
    const storage = new MemoryStorage();
    const server = new FakeServer();
    server.failPatchTimes = 1;
    const errors: unknown[] = [];
    const sync = new ClientStateSync({
      storage,
      api: server.api(),
      retryBaseMs: 5,
      onError: (e) => errors.push(e),
    });
    await sync.init();
    sync.setSettings({ allowScreenshot: true });
    await flushMicrotasks();
    expect(sync.hasPending()).toBe(true);
    expect(errors.length).toBeGreaterThanOrEqual(1);
    const cached = JSON.parse(storage.raw!) as { pending: ClientStatePatch };
    expect(cached.pending.settings?.allowScreenshot).toBe(true);

    sync.resume();
    await new Promise((r) => setTimeout(r, 20));
    expect(sync.hasPending()).toBe(false);
    expect(server.doc.settings.allowScreenshot).toBe(true);
  });

  it('冲突（409）：以服务端最新 version 重放本地补丁，本地意图优先', async () => {
    const storage = new MemoryStorage();
    const server = new FakeServer();
    const sync = new ClientStateSync({ storage, api: server.api() });
    await sync.init();
    // 另一端先写入：服务端 version=1，allowScreenshot=true
    await server.api().patch({ settings: { allowScreenshot: true, diagnosticsEnabled: true } }, 0);
    server.patchCalls.length = 0;
    // 本端仍基于 version=0 修改 allowScreenshot=false
    sync.setSettings({ allowScreenshot: false });
    await flushMicrotasks();
    await flushMicrotasks();
    expect(server.patchCalls.length).toBeGreaterThanOrEqual(2);
    expect(server.patchCalls[0]?.baseVersion).toBe(0);
    expect(server.patchCalls[1]?.baseVersion).toBe(1);
    expect(sync.getSnapshot().version).toBe(2);
    expect(server.doc.settings.allowScreenshot).toBe(false);
    // 服务端另一端的 diagnosticsEnabled 保留
    expect(server.doc.settings.diagnosticsEnabled).toBe(true);
    expect(sync.getSnapshot().settings.diagnosticsEnabled).toBe(true);
  });

  it('实时通知：handleRemoteNotification 拉取其他端修改并通知订阅方', async () => {
    const storageA = new MemoryStorage();
    const storageB = new MemoryStorage();
    const server = new FakeServer();
    const a = new ClientStateSync({ storage: storageA, api: server.api() });
    const b = new ClientStateSync({ storage: storageB, api: server.api() });
    await a.init();
    await b.init();
    const seen: Array<{ source: ClientStateSource; doc: ClientStateDoc }> = [];
    b.subscribe((doc, meta) => seen.push({ source: meta.source, doc }));

    a.setState({ openNoteId: 'note-1', editingNoteId: 'note-1', editing: true });
    await flushMicrotasks();
    expect(server.doc.state.openNoteId).toBe('note-1');

    // B 收到 WS state_changed 通知（带版本号）
    b.handleRemoteNotification(server.doc.version);
    await flushMicrotasks();
    expect(b.getSnapshot().state.openNoteId).toBe('note-1');
    expect(b.getSnapshot().state.editing).toBe(true);
    const last = seen[seen.length - 1];
    expect(last?.source).toBe('remote');
    expect(last?.doc.state.openNoteId).toBe('note-1');
  });

  it('过期的 state_changed 版本通知被忽略；有 pending 时先上传', async () => {
    const storage = new MemoryStorage();
    const server = new FakeServer();
    const sync = new ClientStateSync({ storage, api: server.api() });
    await sync.init();
    sync.setSettings({ allowScreenshot: true });
    await flushMicrotasks();
    const gets = server.getCalls;
    sync.handleRemoteNotification(1); // 与当前 version 相同且无 pending → 忽略
    await flushMicrotasks();
    expect(server.getCalls).toBe(gets);

    server.failPatchTimes = 1;
    sync.setSettings({ reducedMotion: true });
    await flushMicrotasks();
    expect(sync.hasPending()).toBe(true);
    // 通知到来时本地有 pending → 走 flush 而不是 pull
    sync.handleRemoteNotification();
    await flushMicrotasks();
    expect(sync.hasPending()).toBe(false);
    expect(server.doc.settings.reducedMotion).toBe(true);
  });

  it('canSync=false（单机/未解锁）时只本地生效与缓存，不发起网络请求', async () => {
    const storage = new MemoryStorage();
    const server = new FakeServer();
    const sync = new ClientStateSync({
      storage,
      api: server.api(),
      canSync: () => false,
    });
    await sync.init();
    sync.setSettings({ allowScreenshot: true });
    await flushMicrotasks();
    expect(server.patchCalls).toHaveLength(0);
    expect(sync.getSnapshot().settings.allowScreenshot).toBe(true);
    expect(sync.hasPending()).toBe(true);
  });

  it('sync()：无 pending 时拉取；有 pending 时上传后不重复拉取', async () => {
    const storage = new MemoryStorage();
    const server = new FakeServer();
    server.doc = {
      ...server.doc,
      version: 3,
      settings: { allowScreenshot: true },
      state: { openNoteId: 'n9' },
    };
    const sync = new ClientStateSync({ storage, api: server.api() });
    await sync.init();
    await sync.sync();
    expect(server.getCalls).toBe(1);
    expect(sync.getSnapshot().settings.allowScreenshot).toBe(true);
    expect(sync.getSnapshot().state.openNoteId).toBe('n9');
  });

  it('dispose 后不再处理通知', async () => {
    const storage = new MemoryStorage();
    const server = new FakeServer();
    const sync = new ClientStateSync({ storage, api: server.api() });
    await sync.init();
    const spy = vi.fn();
    sync.subscribe(spy);
    sync.dispose();
    sync.handleRemoteNotification(99);
    await flushMicrotasks();
    expect(server.getCalls).toBe(0);
    expect(spy).not.toHaveBeenCalled();
  });
});
