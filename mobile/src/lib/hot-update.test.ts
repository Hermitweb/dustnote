/**
 * 热更新编排层单测：决策纯函数 + 与原生模块的交互。
 *
 * 守的是几条不能错的线：
 *  - 服务器回滚（清单里没有 bundle 了）→ 正在跑热更新包的设备必须回退；
 *  - 给别的 APK 的包（原生指纹不同）不能装到这台设备上；
 *  - 验签失败不能弹「重启」，更不能改变设备状态。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Alert, NativeModules } from 'react-native';
import type { AndroidOtaBundle } from '@dustnote/shared';
import {
  checkAndApplyOta,
  debugApplyFromManifestUrl,
  decideOtaAction,
  getDebugOtaManifestUrl,
  isHotUpdateAvailable,
  markHotUpdateReady,
  normalizeBundleHash,
  type HotUpdateState,
} from './hot-update';
import { enqueueDiagEvent } from './diagnostics';
import { checkUpdateOnce } from './use-update-check';

const manifestState = vi.hoisted(() => ({
  result: { status: 'ok', manifest: undefined as unknown } as Record<string, unknown>,
}));

vi.mock('./use-update-check', () => ({
  checkUpdateOnce: vi.fn(async () => manifestState.result),
}));
vi.mock('./diagnostics', () => ({
  enqueueDiagEvent: vi.fn(async () => undefined),
}));

const HASH_A = `sha256:${'a'.repeat(64)}`;

const bundle: AndroidOtaBundle = {
  url: 'https://notes.example.com/downloads/dustnote-android.bundle',
  hash: HASH_A,
  size: 1024,
  version: '2.5.55',
  runtimeVersion: 'aaaa1111aaaa1111',
  signature: 'MEUCIQ==',
  algorithm: 'ecdsa-p256-sha256',
};

function state(partial: Partial<HotUpdateState> = {}): HotUpdateState {
  return {
    runtimeVersion: 'aaaa1111aaaa1111',
    source: 'builtin',
    activeHash: null,
    activeVersion: null,
    pendingHash: null,
    pendingVersion: null,
    loadedHash: null,
    ...partial,
  };
}

function withManifest(b: AndroidOtaBundle | undefined) {
  manifestState.result = {
    status: 'ok',
    manifest: { latest: { artifacts: { android: { apk: undefined, bundle: b } } } },
  };
}

const fakeNative = () => ({
  getStatus: vi.fn(async () => state()),
  applyUpdate: vi.fn(async () => state({ pendingHash: 'a'.repeat(64), pendingVersion: '2.5.55' })),
  markReady: vi.fn(),
  revertToBuiltin: vi.fn(async () => state()),
  restart: vi.fn(),
});
type FakeNative = ReturnType<typeof fakeNative>;

let native: FakeNative;
let alertSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  native = fakeNative();
  (NativeModules as Record<string, unknown>).DustNoteHotUpdate = native;
  alertSpy = vi.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  withManifest(bundle);
  vi.mocked(checkUpdateOnce).mockClear();
  vi.mocked(enqueueDiagEvent).mockClear();
});

afterEach(() => {
  delete (NativeModules as Record<string, unknown>).DustNoteHotUpdate;
  alertSpy.mockRestore();
});

describe('decideOtaAction', () => {
  it('内置包 + 清单有同原生指纹的包 → apply', () => {
    expect(decideOtaAction(state(), bundle)).toBe('apply');
  });

  it('原生指纹不一致（给别的 APK 的包）→ none，当前包继续用', () => {
    expect(decideOtaAction(state(), { ...bundle, runtimeVersion: 'ffff0000ffff0000' })).toBe(
      'none'
    );
    expect(
      decideOtaAction(state({ source: 'ota', loadedHash: 'b'.repeat(64) }), {
        ...bundle,
        runtimeVersion: 'ffff0000ffff0000',
      })
    ).toBe('none');
  });

  it('本进程已经在这个包上 → none（hash 前缀与大小写不敏感）', () => {
    expect(decideOtaAction(state({ source: 'ota', loadedHash: 'A'.repeat(64) }), bundle)).toBe(
      'none'
    );
  });

  it('包已下载、等重启生效 → none（不重复下载、不重复提示）', () => {
    expect(decideOtaAction(state({ pendingHash: 'a'.repeat(64) }), bundle)).toBe('none');
  });

  it('正在跑热更新包而清单里已经没有它（服务器回滚）→ revert', () => {
    expect(decideOtaAction(state({ source: 'ota', loadedHash: 'b'.repeat(64) }), undefined)).toBe(
      'revert'
    );
    // 加载的是「待转正」包时同样算正在跑热更新包
    expect(
      decideOtaAction(
        state({ source: 'ota', loadedHash: 'b'.repeat(64), activeHash: null }),
        undefined
      )
    ).toBe('revert');
  });

  it('内置包 + 清单没有包 → none', () => {
    expect(decideOtaAction(state(), undefined)).toBe('none');
  });

  it('换了另一个包 → apply', () => {
    expect(decideOtaAction(state({ source: 'ota', loadedHash: 'b'.repeat(64) }), bundle)).toBe(
      'apply'
    );
  });

  it('normalizeBundleHash 去掉前缀并转小写', () => {
    expect(normalizeBundleHash(`SHA256:${'AB'.repeat(32)}`)).toBe('ab'.repeat(32));
  });
});

describe('checkAndApplyOta', () => {
  it('没有原生模块（iOS / 旧构建）→ none，且不查清单', async () => {
    delete (NativeModules as Record<string, unknown>).DustNoteHotUpdate;
    expect(isHotUpdateAvailable()).toBe(false);
    const r = await checkAndApplyOta();
    expect(r).toEqual({ action: 'none', changed: false });
    expect(checkUpdateOnce).not.toHaveBeenCalled();
  });

  it('内置包 + 清单有包 → applyUpdate(完整参数) + 提示重启', async () => {
    const r = await checkAndApplyOta();
    expect(r).toEqual({ action: 'apply', changed: true, version: '2.5.55' });
    expect(native.applyUpdate).toHaveBeenCalledWith(bundle.url, HASH_A, bundle.signature, '2.5.55');
    expect(native.revertToBuiltin).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0]?.[0]).toBe('ota.ready_title');
  });

  it('提示里的「立即重启」调原生 restart，「稍后」不动', async () => {
    await checkAndApplyOta();
    const buttons = alertSpy.mock.calls[0]?.[2] as Array<{ text: string; onPress?: () => void }>;
    expect(buttons.map((b) => b.text)).toEqual(['ota.later', 'ota.restart_now']);
    expect(native.restart).not.toHaveBeenCalled();
    buttons[1]?.onPress?.();
    expect(native.restart).toHaveBeenCalledTimes(1);
  });

  it('已经在这个包上 → none，不调任何写操作、不弹窗', async () => {
    native.getStatus.mockResolvedValue(state({ source: 'ota', loadedHash: 'a'.repeat(64) }));
    const r = await checkAndApplyOta();
    expect(r.changed).toBe(false);
    expect(native.applyUpdate).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('服务器回滚 → revertToBuiltin + 提示重启', async () => {
    withManifest(undefined);
    native.getStatus.mockResolvedValue(state({ source: 'ota', loadedHash: 'b'.repeat(64) }));
    const r = await checkAndApplyOta();
    expect(r).toEqual({ action: 'revert', changed: true });
    expect(native.revertToBuiltin).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0]?.[0]).toBe('ota.revert_title');
  });

  it('整包强制升级优先：status=force_update 时不碰热更新', async () => {
    manifestState.result = {
      status: 'force_update',
      manifest: { latest: { artifacts: { android: { bundle } } } },
    };
    const r = await checkAndApplyOta();
    expect(r).toEqual({ action: 'none', changed: false });
    expect(native.getStatus).not.toHaveBeenCalled();
  });

  it('原生拒绝（验签失败）→ 不弹窗、不重启，错误码进诊断', async () => {
    native.applyUpdate.mockRejectedValue({ code: 'signature_invalid', message: '签名校验失败' });
    const r = await checkAndApplyOta();
    expect(r).toEqual({ action: 'apply', changed: false, error: 'signature_invalid' });
    expect(alertSpy).not.toHaveBeenCalled();
    expect(native.restart).not.toHaveBeenCalled();
    expect(enqueueDiagEvent).toHaveBeenCalledWith('error', 'hot_update_failed: signature_invalid');
  });

  it('清单请求失败 → none，不抛', async () => {
    manifestState.result = { status: 'error', message: 'HTTP 500' };
    const r = await checkAndApplyOta();
    expect(r).toEqual({ action: 'none', changed: false });
    expect(native.getStatus).not.toHaveBeenCalled();
  });

  it('markHotUpdateReady → 原生 markReady', () => {
    markHotUpdateReady();
    expect(native.markReady).toHaveBeenCalledTimes(1);
  });
});

describe('debug 清单入口（原生守门：只有 debug 包导出清单地址）', () => {
  const manifest = (b: AndroidOtaBundle | undefined) => ({
    serverVersion: '2.5.54',
    channel: 'stable',
    latest: {
      version: '2.5.54',
      releaseDate: '2026-12-27T00:00:00.000Z',
      artifacts: { android: { bundle: b } },
    },
    minClientVersion: '2.0.2',
    recommendedClientVersion: '2.5.54',
    forceUpdateVersion: null,
  });

  afterEach(() => vi.unstubAllGlobals());

  it('没有原生模块（iOS / 旧构建）→ 入口关闭，什么都不做', async () => {
    delete (NativeModules as Record<string, unknown>).DustNoteHotUpdate;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await debugApplyFromManifestUrl('http://x/m.json')).toEqual({
      action: 'none',
      changed: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('清单里有合法的包 → 与正式路径一样调 applyUpdate 并提示', async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify(manifest(bundle)), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);
    const r = await debugApplyFromManifestUrl('http://10.0.2.2:8000/update-manifest.json');
    expect(r).toEqual({ action: 'apply', changed: true, version: '2.5.55' });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://10.0.2.2:8000/update-manifest.json',
      expect.objectContaining({ headers: { Accept: 'application/json' } })
    );
    expect(native.applyUpdate).toHaveBeenCalledWith(bundle.url, HASH_A, bundle.signature, '2.5.55');
    expect(alertSpy).toHaveBeenCalledTimes(1);
  });

  it('清单 HTTP 失败 / 形状不对 → 报错且不碰原生写操作', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('nope', { status: 404 }))
    );
    expect((await debugApplyFromManifestUrl('http://x/manifest.json')).error).toMatch(/HTTP 404/);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ hello: 'world' }), { status: 200 }))
    );
    expect((await debugApplyFromManifestUrl('http://x/manifest.json')).error).toBe(
      'manifest invalid'
    );
    expect(native.applyUpdate).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('getDebugOtaManifestUrl：常量里没有地址 → null；有 → 原样返回', () => {
    expect(getDebugOtaManifestUrl()).toBeNull();
    (NativeModules as Record<string, unknown>).DustNoteHotUpdate = {
      debugOtaManifestUrl: 'http://10.0.2.2:8000/m.json',
    };
    expect(getDebugOtaManifestUrl()).toBe('http://10.0.2.2:8000/m.json');
  });
});
