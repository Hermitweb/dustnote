/**
 * 剪藏扩展加密契约测试（SEC-R05 / roadmap R1）
 *
 * 为什么这个测试在 client-core：扩展只有 WebCrypto，其 crypto.js 是
 * shared/src/crypto.ts 的重新实现；要证明「扩展写进去的密文，四端客户端
 * 真的能解开」，就必须让两边的实现直接对话。client-core 同时依赖
 * @dustnote/shared 与本仓的扩展源码，是唯一的交汇点。
 *
 * 扩展侧的固定向量在 extensions/web-clipper/clipper.test.mjs；
 * 本文件用**随机输入**做实时交叉验证，两边任一实现漂移都会红。
 */
import { describe, it, expect } from 'vitest';
import {
  deriveSecrets,
  hkdf,
  toBase64,
  fromBase64,
  noteAad,
  wrapKey,
  unwrapKey,
  decrypt,
  randomBytes,
  type Ciphertext,
} from '@dustnote/shared';
import { decryptNote, encryptNote, parseEnvelope } from './envelope.js';
// 扩展源码是纯 ESM（extensions/web-clipper/package.json: type=module），可直接导入
import {
  deriveSecrets as clipperDeriveSecrets,
  hkdf as clipperHkdf,
  encrypt as clipperEncrypt,
  encryptNote as clipperEncryptNote,
  decryptNote as clipperDecryptNote,
  unwrapKey as clipperUnwrapKey,
  wrapKey as clipperWrapKey,
  noteAad as clipperNoteAad,
  toBase64 as clipperToBase64,
} from '../../extensions/web-clipper/crypto.js';

const KDF = { algorithm: 'pbkdf2' as const, m: 0, t: 0, p: 0, iterations: 100000, dkLen: 32 };

function randomB64(n: number): string {
  return toBase64(randomBytes(n));
}

describe('web-clipper 加密契约', () => {
  it('deriveSecrets 与 shared 逐字节一致（随机盐/密码）', async () => {
    for (let i = 0; i < 3; i++) {
      const salt = randomBytes(16);
      const secret = `pw-${randomB64(12)}`;
      const [a, b] = await Promise.all([
        deriveSecrets(secret, salt, KDF),
        clipperDeriveSecrets(secret, salt, KDF),
      ]);
      expect(clipperToBase64(b.kek)).toBe(toBase64(a.kek));
      expect(clipperToBase64(b.authKey)).toBe(toBase64(a.authKey));
    }
  });

  it('hkdf 与 shared 逐字节一致（随机 ikm/盐/info/长度）', async () => {
    const ikm = randomBytes(32);
    const salt = randomBytes(16);
    for (const info of ['dustnote-kek-v2', 'dustnote-auth-v2', '']) {
      for (const length of [32, 48]) {
        const [a, b] = await Promise.all([
          hkdf(ikm, salt, info, length),
          clipperHkdf(ikm, salt, info, length),
        ]);
        expect(clipperToBase64(b)).toBe(toBase64(a));
      }
    }
  });

  it('noteAad 与 shared 一致', () => {
    const id = randomB64(8);
    const userId = randomB64(8);
    expect(clipperToBase64(clipperNoteAad(id, userId))).toBe(toBase64(noteAad(id, userId)));
  });

  it('扩展加密的信封能被客户端 decryptNote 解开', async () => {
    const masterKey = randomBytes(32);
    const noteId = '11111111-2222-4333-8444-555555555555';
    const userId = 'user-1';
    const pt = { title: '剪藏', content: '# 剪藏\n\n正文', tags: [] };
    const { json } = await clipperEncryptNote(masterKey, pt, clipperNoteAad(noteId, userId));
    const envelope = parseEnvelope(json);
    await expect(decryptNote(masterKey, envelope, noteAad(noteId, userId))).resolves.toEqual(pt);
  });

  it('客户端加密的信封能被扩展 decryptNote 解开', async () => {
    const masterKey = randomBytes(32);
    const noteId = '11111111-2222-4333-8444-555555555555';
    const userId = 'user-1';
    const pt = { title: '客户端笔记', content: '正文', tags: ['a'] };
    const { json } = await encryptNote(masterKey, pt, noteAad(noteId, userId));
    const envelope = parseEnvelope(json);
    await expect(
      clipperDecryptNote(masterKey, envelope, clipperNoteAad(noteId, userId))
    ).resolves.toEqual(pt);
  });

  it('AAD 不匹配时两边都拒绝解密', async () => {
    const masterKey = randomBytes(32);
    const noteId = '11111111-2222-4333-8444-555555555555';
    const userId = 'user-1';
    const pt = { title: 't', content: 'c', tags: [] };
    const { json } = await clipperEncryptNote(masterKey, pt, clipperNoteAad(noteId, userId));
    const envelope = parseEnvelope(json);
    await expect(decryptNote(masterKey, envelope, noteAad('other-note', userId))).rejects.toThrow(
      /decryption failed|解密/
    );
    await expect(
      clipperDecryptNote(masterKey, envelope, clipperNoteAad('other-note', userId))
    ).rejects.toThrow(/decryption failed|解密/);
  });

  it('密钥包装（wrapKey/unwrapKey）在两边互通', async () => {
    const kek = randomBytes(32);
    const masterKey = randomBytes(32);
    const wrappedByShared: Ciphertext = await wrapKey(kek, masterKey);
    expect(clipperToBase64(await clipperUnwrapKey(kek, wrappedByShared))).toBe(toBase64(masterKey));
    const wrappedByClipper: Ciphertext = await clipperWrapKey(kek, masterKey);
    expect(toBase64(await unwrapKey(kek, wrappedByClipper))).toBe(toBase64(masterKey));
  });

  it('扩展 encrypt 产物可用 shared decrypt 解开（含 AAD）', async () => {
    const key = randomBytes(32);
    const aad = noteAad('n1', 'u1');
    const blob = await clipperEncrypt(key, randomBytes(64), 1, aad);
    await expect(decrypt(key, blob, aad)).resolves.toBeInstanceOf(Uint8Array);
  });

  it('扩展 crypto.js 拒绝 Argon2id（WebCrypto 无法派生，不静默降级）', async () => {
    await expect(
      clipperDeriveSecrets('pw', randomBytes(16), {
        algorithm: 'argon2id',
        m: 1024,
        t: 1,
        p: 1,
        dkLen: 32,
      })
    ).rejects.toThrow(/unsupported_kdf/);
  });

  it('扩展 toBase64/fromBase64 与 shared 一致', () => {
    for (let i = 0; i < 8; i++) {
      const bytes = randomBytes(Math.floor(Math.random() * 40));
      expect(clipperToBase64(bytes)).toBe(toBase64(bytes));
      expect(clipperToBase64(fromBase64(toBase64(bytes)))).toBe(toBase64(bytes));
    }
  });
});
