/**
 * update-manifest 清单契约：Android 热更新包条目（bundle）。
 *
 * 守的是一条底线：热更新条目坏了，只能丢掉它自己，不能让整份清单校验失败——
 * APK 整包更新是热更新的兜底通道，清单挂了等于兜底也没了。
 */
import { describe, it, expect } from 'vitest';
import {
  UpdateManifestSchema,
  AndroidOtaBundleSchema,
  checkForUpdate,
  type UpdateManifest,
} from './update-check.js';

const HASH = `sha256:${'a'.repeat(64)}`;

function manifestWith(bundle: unknown): UpdateManifest {
  return {
    serverVersion: '2.99.0',
    channel: 'stable',
    latest: {
      version: '2.99.0',
      releaseDate: '2026-12-27T00:00:00.000Z',
      mandatory: false,
      artifacts: {
        android: {
          apk: {
            url: 'https://napi.example.com/downloads/DustNote_2.99.0_android.apk',
            hash: HASH,
            size: 1,
          },
          ...(bundle === undefined ? {} : { bundle }),
        },
      },
    },
    minClientVersion: '2.0.2',
    recommendedClientVersion: '2.99.0',
    forceUpdateVersion: null,
  } as UpdateManifest;
}

const validBundle = {
  url: 'https://napi.example.com/downloads/dustnote-android.bundle',
  hash: HASH,
  size: 2,
  version: '2.5.55',
  runtimeVersion: '0123456789abcdef',
  signature: 'MEUCIQ==',
  algorithm: 'ecdsa-p256-sha256',
};

describe('Android 热更新包条目', () => {
  it('完整合法的 bundle 原样保留', () => {
    const parsed = UpdateManifestSchema.parse(manifestWith(validBundle));
    expect(parsed.latest.artifacts.android?.bundle).toEqual(validBundle);
  });

  it('没有 bundle 的旧清单照常通过', () => {
    const parsed = UpdateManifestSchema.parse(manifestWith(undefined));
    expect(parsed.latest.artifacts.android?.bundle).toBeUndefined();
    expect(parsed.latest.artifacts.android?.apk?.url).toContain('android.apk');
  });

  it('缺签名的 bundle 被丢弃，清单其余部分仍然有效（APK 更新提示不受影响）', () => {
    const { signature: _dropped, ...unsigned } = validBundle;
    const parsed = UpdateManifestSchema.parse(manifestWith(unsigned));
    expect(parsed.latest.artifacts.android?.bundle).toBeUndefined();
    expect(parsed.latest.artifacts.android?.apk).toBeDefined();
    expect(parsed.latest.version).toBe('2.99.0');
  });

  it('算法名不认识的 bundle 被丢弃', () => {
    const parsed = UpdateManifestSchema.parse(
      manifestWith({ ...validBundle, algorithm: 'ed25519' })
    );
    expect(parsed.latest.artifacts.android?.bundle).toBeUndefined();
  });

  it('原生指纹不是十六进制的 bundle 被丢弃', () => {
    const parsed = UpdateManifestSchema.parse(
      manifestWith({ ...validBundle, runtimeVersion: 'not-hex!' })
    );
    expect(parsed.latest.artifacts.android?.bundle).toBeUndefined();
  });

  it('checkForUpdate 拿到的 manifest 里带 bundle', async () => {
    const fetcher = (async () =>
      new Response(JSON.stringify(manifestWith(validBundle)), { status: 200 })) as typeof fetch;
    const r = await checkForUpdate({
      currentVersion: '2.99.0',
      platform: 'android',
      channel: 'stable',
      deviceId: 'device-1',
      fetcher,
    });
    expect(r.status).toBe('ok');
    expect(r.manifest?.latest.artifacts.android?.bundle?.runtimeVersion).toBe('0123456789abcdef');
  });
});

describe('AndroidOtaBundleSchema 单独校验', () => {
  it('签名必须是 base64 可解码的非空串', () => {
    expect(AndroidOtaBundleSchema.safeParse(validBundle).success).toBe(true);
    expect(AndroidOtaBundleSchema.safeParse({ ...validBundle, signature: '' }).success).toBe(false);
  });
});
