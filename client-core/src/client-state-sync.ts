/**
 * 跨端功能配置与操作状态同步引擎（服务端 /client-state）
 *
 * 三端（web/desktop、mobile、miniprogram）共用同一套编排，平台只注入：
 * - storage：本地缓存（离线可用 + 待上传补丁持久化）
 * - api：GET/PATCH /client-state（乐观锁 baseVersion）
 * - canSync：当前是否允许联网同步（如仅联机模式且已解锁）
 *
 * 行为：
 * - 任意端 setSettings / setState：本地乐观更新 → 立即 persist → 立即 flush 上传
 * - 离线/网络失败：保留 pending 补丁并持久化，退避重试；调用方在 online / WS 重连时 resume()
 * - 冲突（409 version_mismatch）：以服务端最新 version 为基线重放本地 pending（本地意图优先），
 *   最多重试 MAX_CONFLICT_RETRIES 次；仍失败则采用服务端文档并保留 pending 稍后重试
 * - 实时通知：handleRemoteNotification() 收到 state_changed 后拉取最新文档（有 pending 则先上传）
 * - 其他端修改：pull() 采用服务端文档并通知订阅方（app 应用开关/操作状态）
 */
import {
  EMPTY_CLIENT_STATE,
  applyClientStatePatch,
  hasClientStatePatch,
  normalizeClientStateCache,
  normalizeClientStateDoc,
  type ClientOperationState,
  type ClientSettings,
  type ClientStateDoc,
  type ClientStatePatch,
} from '@dustnote/shared';

export interface ClientStateStorage {
  load(): Promise<string | null> | string | null;
  save(raw: string | null): Promise<void> | void;
}

export interface ClientStateApi {
  get(): Promise<ClientStateDoc>;
  patch(patch: ClientStatePatch, baseVersion: number): Promise<ClientStateDoc>;
}

export type ClientStateSource = 'local' | 'remote' | 'cache';

export type ClientStateListener = (
  doc: ClientStateDoc,
  meta: { source: ClientStateSource }
) => void;

export interface ClientStateSyncOptions {
  storage: ClientStateStorage;
  api: ClientStateApi;
  /** 是否允许与服务端同步（默认 true）；false 时仅本地缓存与通知 */
  canSync?: () => boolean;
  onError?: (err: unknown) => void;
  /** 网络失败重试退避基数（毫秒，默认 2000） */
  retryBaseMs?: number;
  /** 网络失败重试退避上限（毫秒，默认 60000） */
  retryMaxMs?: number;
}

const MAX_CONFLICT_RETRIES = 5;

function clonePatch(patch: ClientStatePatch): ClientStatePatch {
  const settings: Record<string, boolean | string | number | null | undefined> = {};
  const state: Record<string, string | boolean | number | null | undefined> = {};
  for (const [k, v] of Object.entries(patch.settings ?? {})) {
    if (v !== undefined) settings[k] = v;
  }
  for (const [k, v] of Object.entries(patch.state ?? {})) {
    if (v !== undefined) state[k] = v;
  }
  return { settings, state };
}

/** 从 pending 中移除「已按原值发送成功」的字段，保留发送期间新产生的变更 */
function subtractPatch(pending: ClientStatePatch, sent: ClientStatePatch): ClientStatePatch {
  const settings: Record<string, boolean | string | number | null | undefined> = {};
  const state: Record<string, string | boolean | number | null | undefined> = {};
  for (const [k, v] of Object.entries(pending.settings ?? {})) {
    if (v === undefined) continue;
    if (sent.settings && k in sent.settings && sent.settings[k] === v) continue;
    settings[k] = v;
  }
  for (const [k, v] of Object.entries(pending.state ?? {})) {
    if (v === undefined) continue;
    if (sent.state && k in sent.state && sent.state[k] === v) continue;
    state[k] = v;
  }
  return { settings, state };
}

/** 从 ApiException 形态中提取 409 冲突携带的 current 文档 */
function extractConflict(err: unknown): ClientStateDoc | null {
  const e = err as
    | { err?: { status?: number; data?: unknown }; status?: number; data?: unknown }
    | null
    | undefined;
  const status = e?.err?.status ?? e?.status;
  const data = e?.err?.data ?? e?.data;
  if (status !== 409 || typeof data !== 'object' || data === null) return null;
  const current = (data as { current?: unknown }).current;
  if (typeof current !== 'object' || current === null) return null;
  return normalizeClientStateDoc(current);
}

function sameDoc(a: ClientStateDoc, b: ClientStateDoc): boolean {
  return (
    a.version === b.version &&
    a.updatedAt === b.updatedAt &&
    a.updatedBy === b.updatedBy &&
    JSON.stringify(a.settings) === JSON.stringify(b.settings) &&
    JSON.stringify(a.state) === JSON.stringify(b.state)
  );
}

export class ClientStateSync {
  private doc: ClientStateDoc = { ...EMPTY_CLIENT_STATE, settings: {}, state: {} };
  private pending: ClientStatePatch = {};
  private listeners = new Set<ClientStateListener>();
  private initialized = false;
  private flushing: Promise<void> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempts = 0;
  private disposed = false;

  constructor(private readonly opts: ClientStateSyncOptions) {}

  /** 从本地缓存恢复文档与待上传补丁（离线场景启动时先恢复再同步） */
  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    try {
      const raw = await this.opts.storage.load();
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      const cache = normalizeClientStateCache(parsed);
      if (!cache) return;
      this.doc = cache.doc;
      this.pending = cache.pending;
      this.emit('cache');
    } catch {
      /* 缓存损坏：从默认文档开始，下次拉取覆盖 */
    }
  }

  getSnapshot(): ClientStateDoc {
    return this.doc;
  }

  hasPending(): boolean {
    return hasClientStatePatch(this.pending);
  }

  subscribe(listener: ClientStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 修改功能开关：本地立即生效并上传（无实际变化时跳过） */
  setSettings(partial: Partial<ClientSettings>): boolean {
    const changed: Record<string, boolean | string | number | null> = {};
    for (const [k, v] of Object.entries(partial)) {
      if (v === undefined) continue;
      if (v === null) {
        if (k in this.doc.settings) changed[k] = null;
        continue;
      }
      if (this.doc.settings[k] !== v) changed[k] = v;
    }
    if (Object.keys(changed).length === 0) return false;
    this.pending = {
      settings: { ...(this.pending.settings ?? {}), ...changed },
      state: { ...(this.pending.state ?? {}) },
    };
    this.doc = applyClientStatePatch(this.doc, { settings: changed });
    this.afterLocalChange();
    return true;
  }

  /** 修改操作状态：本地立即生效并上传（无实际变化时跳过，避免广播回环） */
  setState(partial: Partial<ClientOperationState>): boolean {
    const changed: Record<string, string | boolean | number | null> = {};
    for (const [k, v] of Object.entries(partial)) {
      if (v === undefined) continue;
      if (this.doc.state[k] !== v) changed[k] = v;
    }
    if (Object.keys(changed).length === 0) return false;
    this.pending = {
      settings: { ...(this.pending.settings ?? {}) },
      state: { ...(this.pending.state ?? {}), ...changed },
    };
    this.doc = applyClientStatePatch(this.doc, { state: changed });
    this.afterLocalChange();
    return true;
  }

  private afterLocalChange(): void {
    this.persist();
    this.emit('local');
    void this.flush().catch(() => undefined);
  }

  private canSync(): boolean {
    if (this.disposed) return false;
    try {
      return this.opts.canSync ? this.opts.canSync() : true;
    } catch {
      return false;
    }
  }

  private persist(): void {
    try {
      const raw = JSON.stringify({ doc: this.doc, pending: this.pending });
      const res = this.opts.storage.save(raw);
      if (res && typeof (res as Promise<void>).then === 'function') {
        void (res as Promise<void>).catch(() => undefined);
      }
    } catch {
      /* 存储不可用不阻塞内存态 */
    }
  }

  private emit(source: ClientStateSource): void {
    for (const listener of this.listeners) {
      try {
        listener(this.doc, { source });
      } catch {
        /* 单个订阅方异常不影响其他订阅 */
      }
    }
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private scheduleRetry(): void {
    if (this.disposed || this.retryTimer !== null) return;
    const base = this.opts.retryBaseMs ?? 2_000;
    const max = this.opts.retryMaxMs ?? 60_000;
    const delay = Math.min(base * 2 ** this.retryAttempts, max);
    this.retryAttempts += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.flush().catch(() => undefined);
    }, delay);
  }

  /** 上传待同步补丁（单飞；发送期间的本地变更会在本轮结束后继续上传） */
  async flush(): Promise<void> {
    if (!this.canSync()) return;
    if (this.flushing) return this.flushing;
    if (!hasClientStatePatch(this.pending)) return;
    this.flushing = this.runFlush().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async runFlush(): Promise<void> {
    let conflictRetries = 0;
    for (;;) {
      if (!this.canSync()) return;
      const patch = clonePatch(this.pending);
      if (!hasClientStatePatch(patch)) return;
      try {
        const raw = await this.opts.api.patch(patch, this.doc.version);
        const serverDoc = normalizeClientStateDoc(raw);
        const remaining = subtractPatch(this.pending, patch);
        this.pending = remaining;
        this.doc = applyClientStatePatch(serverDoc, remaining);
        this.retryAttempts = 0;
        this.clearRetry();
        this.persist();
        this.emit('local');
        if (!hasClientStatePatch(this.pending)) return;
        conflictRetries = 0;
      } catch (err) {
        const current = extractConflict(err);
        if (current) {
          // 冲突：以服务端最新 version 为基线重放本地补丁（本地意图优先）
          conflictRetries += 1;
          this.doc = applyClientStatePatch(current, this.pending);
          this.persist();
          if (conflictRetries > MAX_CONFLICT_RETRIES) {
            this.opts.onError?.(err);
            this.emit('remote');
            this.scheduleRetry();
            return;
          }
          continue;
        }
        // 网络/服务端错误：保留 pending，退避重试（调用方在 online/WS 重连时 resume）
        this.opts.onError?.(err);
        this.scheduleRetry();
        return;
      }
    }
  }

  /** 拉取服务端最新文档；有未上传补丁时改为先上传（冲突在 flush 内重放） */
  async pull(): Promise<void> {
    if (!this.canSync()) return;
    if (hasClientStatePatch(this.pending)) {
      await this.flush();
      return;
    }
    try {
      const raw = await this.opts.api.get();
      const serverDoc = normalizeClientStateDoc(raw);
      if (sameDoc(serverDoc, this.doc)) return;
      this.doc = serverDoc;
      this.retryAttempts = 0;
      this.clearRetry();
      this.persist();
      this.emit('remote');
    } catch (err) {
      this.opts.onError?.(err);
    }
  }

  /** 启动/重连后的对账：有待上传先上传，否则拉取 */
  async sync(): Promise<void> {
    if (!this.canSync()) return;
    if (hasClientStatePatch(this.pending)) await this.flush();
    else await this.pull();
  }

  /** 收到 WS state_changed 通知：有 pending 先上传（必要时冲突重放），否则拉取 */
  handleRemoteNotification(version?: number): void {
    if (this.disposed) return;
    if (
      typeof version === 'number' &&
      version <= this.doc.version &&
      !hasClientStatePatch(this.pending)
    ) {
      return;
    }
    if (hasClientStatePatch(this.pending)) {
      void this.flush().catch(() => undefined);
    } else {
      void this.pull().catch(() => undefined);
    }
  }

  /** 网络恢复 / 回到前台 / WS 重连：重置退避并立即对账 */
  resume(): void {
    if (this.disposed) return;
    this.retryAttempts = 0;
    this.clearRetry();
    void this.sync().catch(() => undefined);
  }

  /** 账号切换/登出：丢弃内存态并清定时器（缓存由平台按需清理） */
  reset(): void {
    this.clearRetry();
    this.pending = {};
    this.doc = { ...EMPTY_CLIENT_STATE, settings: {}, state: {} };
    this.initialized = false;
    this.persist();
    this.emit('local');
  }

  dispose(): void {
    this.disposed = true;
    this.clearRetry();
    this.listeners.clear();
  }
}
