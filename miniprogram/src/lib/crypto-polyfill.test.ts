/**
 * 安全随机池的等待机制（密钥材料的门禁）
 *
 * 锁三件事：
 * 1. 池就绪即唤醒，不用空转到超时（原来每 100ms 轮询一次，最坏空转 80 次）；
 * 2. 池一直填不上时仍按超时 reject，绝不静默降级到弱随机；
 * 3. H5 有原生 crypto.getRandomValues 时立即就绪，不依赖 wx 池。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** wx.getUserCryptoManager().getRandomValues 的桩（opts: {length, success, fail}） */
const m = vi.hoisted(() => ({ getRandomValues: vi.fn() }));

function stubWx(): void {
  vi.stubGlobal('crypto', {}); // 遮住 H5 原生路径，强制走 wx 分支
  vi.stubGlobal('wx', {
    getUserCryptoManager: () => ({ getRandomValues: m.getRandomValues }),
  });
}

async function loadModule(): Promise<typeof import('./crypto-polyfill')> {
  return import('./crypto-polyfill');
}

/**
 * 加载模块并拿掉它自己补的 `crypto.getRandomValues` 垫片。
 * 不拿掉的话 `ensureRandomReady` 会走 H5 短路，根本测不到 wx 池的等待路径。
 */
async function loadModuleWithoutNativeCrypto(): Promise<typeof import('./crypto-polyfill')> {
  const mod = await loadModule();
  delete (globalThis.crypto as { getRandomValues?: unknown }).getRandomValues;
  return mod;
}

describe('crypto-polyfill ensureRandomReady', () => {
  beforeEach(() => {
    vi.resetModules();
    m.getRandomValues.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('池就绪即唤醒，且不留挂起的定时器（不再是轮询）', async () => {
    vi.useFakeTimers();
    stubWx();
    m.getRandomValues.mockImplementation(({ success }) => {
      success({ randomValues: new Uint8Array(1024) });
    });

    const { ensureRandomReady } = await loadModuleWithoutNativeCrypto();
    const pending = ensureRandomReady(8000);
    await vi.advanceTimersByTimeAsync(0); // 只跑微任务，不推进时钟

    await expect(pending).resolves.toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('多个等待者同时被唤醒', async () => {
    vi.useFakeTimers();
    stubWx();
    m.getRandomValues.mockImplementation(({ success }) => {
      success({ randomValues: new Uint8Array(1024) });
    });

    const { ensureRandomReady } = await loadModuleWithoutNativeCrypto();
    const a = ensureRandomReady(8000);
    const b = ensureRandomReady(8000);
    await vi.advanceTimersByTimeAsync(0);

    await expect(a).resolves.toBeUndefined();
    await expect(b).resolves.toBeUndefined();
  });

  it('池一直填不上 → 到超时才 reject（不静默降级）', async () => {
    vi.useFakeTimers();
    stubWx();
    m.getRandomValues.mockImplementation(({ fail }) => fail(new Error('wx unavailable')));

    const { ensureRandomReady } = await loadModuleWithoutNativeCrypto();
    const pending = ensureRandomReady(1000);
    const assertion = expect(pending).rejects.toThrow('安全随机池未就绪');
    await vi.advanceTimersByTimeAsync(1200);
    await assertion;
  });

  it('H5 原生 crypto 可用时立即就绪，不依赖 wx 池', async () => {
    vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array) => a });
    vi.stubGlobal('wx', undefined);

    const { ensureRandomReady } = await loadModule();
    await expect(ensureRandomReady(50)).resolves.toBeUndefined();
  });
});
