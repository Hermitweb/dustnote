/**
 * 热更新包签名/校验工具单测（mobile/scripts/ota-build.mjs 的纯函数部分；
 * Metro 打包与 hermesc 编译不在这里跑——那两步由 CI 的发版任务覆盖）。
 *
 * 签名是整套热更新的信任根：服务器被攻破也只能分发「内置公钥验得过」的包。
 * 这里锁住：签验互通、篡改必败、换钥匙必败、meta 形状校验。
 */
import { describe, it, expect } from 'vitest';
import { createHash, generateKeyPairSync } from 'node:crypto';
import {
  ALGORITHM,
  generateKeyPair,
  isHermesBytecode,
  hermesBytecodeVersion,
  publicKeyFromHex,
  signBundle,
  validateMeta,
  verifyBundle,
} from '../../scripts/ota-build.mjs';

const bytes = Buffer.from('hermes bytecode placeholder', 'utf8');
const sha256 = (b: Buffer) => `sha256:${createHash('sha256').update(b).digest('hex')}`;

function validMeta() {
  const kp = generateKeyPair();
  const signature = signBundle(bytes, kp.privateKeyPkcs8Pem);
  return {
    meta: {
      version: '2.5.55',
      runtimeVersion: '0123456789abcdef',
      hash: sha256(bytes),
      signature,
      algorithm: ALGORITHM,
      builtAt: '2026-12-27T00:00:00.000Z',
    },
    kp,
    signature,
  };
}

describe('签名与验签', () => {
  it('自己签的自己验得过；DER 签名 70~72 字节', () => {
    const kp = generateKeyPair();
    const sig = signBundle(bytes, kp.privateKeyPkcs8Pem);
    expect(Buffer.from(sig, 'base64').length).toBeGreaterThanOrEqual(70);
    expect(verifyBundle(bytes, sig, publicKeyFromHex(kp.publicKeySpkiDerHex))).toBe(true);
  });

  it('包被改一个字节 → 验不过', () => {
    const kp = generateKeyPair();
    const sig = signBundle(bytes, kp.privateKeyPkcs8Pem);
    const tampered = Buffer.from(bytes);
    tampered[0] ^= 1;
    expect(verifyBundle(tampered, sig, publicKeyFromHex(kp.publicKeySpkiDerHex))).toBe(false);
  });

  it('不是这把公钥对应的私钥签的 → 验不过', () => {
    const signer = generateKeyPair();
    const other = generateKeyPair();
    const sig = signBundle(bytes, signer.privateKeyPkcs8Pem);
    expect(verifyBundle(bytes, sig, publicKeyFromHex(other.publicKeySpkiDerHex))).toBe(false);
  });

  it('签名不是合法 base64 → 验不过而不是抛', () => {
    const kp = generateKeyPair();
    expect(verifyBundle(bytes, 'not base64!!', publicKeyFromHex(kp.publicKeySpkiDerHex))).toBe(
      false
    );
  });

  it('公钥必须是 EC P-256：RSA / Ed25519 / 畸形十六进制一律拒绝', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    expect(() =>
      publicKeyFromHex(rsa.publicKey.export({ type: 'spki', format: 'der' }).toString('hex'))
    ).toThrow(/P-256/);
    const ed = generateKeyPairSync('ed25519');
    expect(() =>
      publicKeyFromHex(ed.publicKey.export({ type: 'spki', format: 'der' }).toString('hex'))
    ).toThrow(/P-256/);
    expect(() => publicKeyFromHex('abc')).toThrow();
    expect(() => publicKeyFromHex('zz'.repeat(64))).toThrow();
  });

  it('公钥十六进制大小写不敏感', () => {
    const kp = generateKeyPair();
    expect(
      publicKeyFromHex(kp.publicKeySpkiDerHex.toUpperCase()).asymmetricKeyDetails?.namedCurve
    ).toBe('prime256v1');
  });
});

describe('meta 校验（与服务端、shared 清单 schema 同一口径）', () => {
  it('合法 meta 原样通过，assets 去重排序', () => {
    const { meta } = validMeta();
    const out = validateMeta({ ...meta, assets: ['b.png', 'a.png', 'b.png'] });
    expect(out.assets).toEqual(['a.png', 'b.png']);
    expect(out.format).toBe(1);
    expect(out.platform).toBe('android');
  });

  it('缺字段 / 字段形状不对，逐项报出原因', () => {
    const { meta } = validMeta();
    expect(() => validateMeta({ ...meta, version: 'not-semver' })).toThrow(/version/);
    expect(() => validateMeta({ ...meta, runtimeVersion: 'XYZ' })).toThrow(/runtimeVersion/);
    expect(() => validateMeta({ ...meta, hash: 'md5:abc' })).toThrow(/hash/);
    expect(() => validateMeta({ ...meta, signature: 'c2hvcnQ=' })).toThrow(/signature/);
    expect(() => validateMeta({ ...meta, signature: '' })).toThrow(/signature/);
    expect(() => validateMeta({ ...meta, algorithm: 'ed25519' })).toThrow(/algorithm/);
    expect(() => validateMeta(undefined)).toThrow(/version/);
  });

  it('assets 里的非法资源名被拒绝', () => {
    const { meta } = validMeta();
    expect(() => validateMeta({ ...meta, assets: ['../etc/passwd'] })).toThrow(/assets/);
    expect(() => validateMeta({ ...meta, assets: 'a.png' })).toThrow(/assets/);
  });
});

describe('Hermes 字节码文件头', () => {
  const magic = Buffer.from('c61fbc03c103191f', 'hex');

  it('offset 0 是 magic，offset 8 是字节码版本（LE）', () => {
    const buf = Buffer.concat([magic, Buffer.from([0x60, 0, 0, 0]), Buffer.alloc(20)]);
    expect(isHermesBytecode(buf)).toBe(true);
    expect(hermesBytecodeVersion(buf)).toBe(96);
  });

  it('普通 JS / 空文件 / magic 位置不对 → 不是字节码', () => {
    expect(isHermesBytecode(Buffer.from('__d(function(){});'))).toBe(false);
    expect(isHermesBytecode(Buffer.alloc(0))).toBe(false);
    expect(isHermesBytecode(Buffer.concat([Buffer.alloc(8), magic, Buffer.alloc(24)]))).toBe(false);
    expect(hermesBytecodeVersion(Buffer.from('x'))).toBeNull();
  });
});
