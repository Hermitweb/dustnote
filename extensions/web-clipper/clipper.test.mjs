/**
 * Web Clipper 加密原语测试（SEC-R05）
 *
 * 这里用**固定向量**守住扩展 crypto.js 与 @dustnote/shared 的等价性：
 * 向量是在 2026-11-15 从 shared/src/crypto.ts 实跑导出的（脚本见
 * client-core/src/clipper-parity.test.ts 的注释）。共享实现若改动 KDF 参数、
 * HKDF info 或 Base64 编码，这里会先红，避免扩展悄悄产出客户端解不开的密文。
 *
 * 与客户端的实时交叉解密（扩展加密 → client-core decryptNote）在
 * client-core/src/clipper-parity.test.ts，那里能直接 import 两边的实现。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  deriveSecrets,
  hkdf,
  encrypt,
  decrypt,
  encryptNote,
  decryptNote,
  parseEnvelope,
  unwrapKey,
  noteAad,
  toBase64,
  fromBase64,
  encodeUtf8,
  randomUuid,
  zeroize,
} from './crypto.js';

/** 16 字节固定盐（base64 便于阅读） */
const SALT_B64 = 'AAECAwQFBgcICQoLDA0ODw==';
const SECRET = 'correct horse battery staple';
const KDF = { algorithm: 'pbkdf2', iterations: 100000, dkLen: 32 };

test('deriveSecrets 与 shared 的固定向量逐字节一致', async () => {
  const { kek, authKey } = await deriveSecrets(SECRET, fromBase64(SALT_B64), KDF);
  assert.equal(toBase64(kek), 'wSDNpRgMTd0iLIcZgy6yxdI8wuuwwrZ/bjsgxk62jVY=');
  assert.equal(toBase64(authKey), 'bT3+9bTrCwBPugmfSZvFAf7hNxtIaKtoIukXg+93G1E=');
});

test('hkdf 与 shared 的固定向量一致（kek/auth 两个 info）', async () => {
  const ikm = fromBase64('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
  const salt = fromBase64(SALT_B64);
  assert.equal(
    toBase64(await hkdf(ikm, salt, 'dustnote-kek-v2', 32)),
    'TzNKC9zSXmQho954K+KLFtPDXyk11SrqhvljveRllLk='
  );
  assert.equal(
    toBase64(await hkdf(ikm, salt, 'dustnote-auth-v2', 32)),
    'kCWDNRXfYZHigHiq3RCzFKaqf80fAGGfwug4hERdiPE='
  );
});

test('noteAad 编码与 shared 一致（noteId||userId 的 UTF-8）', () => {
  const noteId = '11111111-2222-4333-8444-555555555555';
  assert.equal(
    toBase64(noteAad(noteId, 'user-1')),
    'MTExMTExMTEtMjIyMi00MzMzLTg0NDQtNTU1NTU1NTU1NTU1fHx1c2VyLTE='
  );
  assert.deepEqual(noteAad(noteId, 'user-1'), encodeUtf8(`${noteId}||user-1`));
});

test('Base64 编码/解码往返（含 1/2 字节尾块填充）', () => {
  for (const s of ['', 'f', 'fo', 'foo', 'foob', 'fooba', 'foobar', '尘渊笔记']) {
    const bytes = encodeUtf8(s);
    assert.equal(toBase64(fromBase64(toBase64(bytes))), toBase64(bytes));
  }
  assert.equal(toBase64(encodeUtf8('foo')), 'Zm9v');
  assert.equal(toBase64(encodeUtf8('fo')), 'Zm8=');
  assert.equal(toBase64(encodeUtf8('f')), 'Zg==');
});

test('encrypt → decrypt 往返，AAD 绑定后必须回传同一份', async () => {
  const key = fromBase64('wSDNpRgMTd0iLIcZgy6yxdI8wuuwwrZ/bjsgxk62jVY=');
  const aad = noteAad('note-1', 'user-1');
  const blob = await encrypt(key, encodeUtf8('hello dustnote'), 1, aad);
  assert.equal(blob.v, 1);
  assert.equal(blob.k, 1);
  assert.equal(blob.a, 1);
  assert.equal(decode(await decrypt(key, blob, aad)), 'hello dustnote');
});

test('AAD 不匹配 / 缺失 / 多余均解密失败', async () => {
  const key = fromBase64('wSDNpRgMTd0iLIcZgy6yxdI8wuuwwrZ/bjsgxk62jVY=');
  const blob = await encrypt(key, encodeUtf8('secret'), 1, noteAad('note-1', 'user-1'));
  await assert.rejects(() => decrypt(key, blob, noteAad('note-2', 'user-1')), /decryption failed/);
  await assert.rejects(() => decrypt(key, blob), /decryption failed/);
});

test('错误密钥解密失败；无 AAD 的历史密文多传 AAD 也失败', async () => {
  const key = fromBase64('wSDNpRgMTd0iLIcZgy6yxdI8wuuwwrZ/bjsgxk62jVY=');
  const wrong = fromBase64('bT3+9bTrCwBPugmfSZvFAf7hNxtIaKtoIukXg+93G1E=');
  const blob = await encrypt(key, encodeUtf8('secret'), 1);
  assert.equal(blob.a, 0);
  assert.equal(decode(await decrypt(key, blob)), 'secret');
  await assert.rejects(() => decrypt(wrong, blob), /decryption failed/);
  await assert.rejects(() => decrypt(key, blob, noteAad('note-1', 'user-1')), /decryption failed/);
});

test('unwrapKey 用错误 KEK 解封失败', async () => {
  const kek = fromBase64('wSDNpRgMTd0iLIcZgy6yxdI8wuuwwrZ/bjsgxk62jVY=');
  const wrong = fromBase64('bT3+9bTrCwBPugmfSZvFAf7hNxtIaKtoIukXg+93G1E=');
  const masterKey = encodeUtf8('0123456789abcdef0123456789abcdef');
  const wrapped = await encrypt(kek, masterKey, 1);
  assert.deepEqual(await unwrapKey(kek, wrapped), masterKey);
  await assert.rejects(() => unwrapKey(wrong, wrapped), /decryption failed/);
});

test('encryptNote → decryptNote 往返，产物可被 parseEnvelope 解析', async () => {
  const masterKey = fromBase64('wSDNpRgMTd0iLIcZgy6yxdI8wuuwwrZ/bjsgxk62jVY=');
  const noteId = '11111111-2222-4333-8444-555555555555';
  const userId = 'user-1';
  const pt = { title: '剪藏标题', content: '# 剪藏标题\n\n正文', tags: [] };
  const { envelope, json } = await encryptNote(masterKey, pt, noteAad(noteId, userId));
  assert.equal(envelope.v, 1);
  assert.equal(envelope.payload.a, 1);
  assert.deepEqual(await decryptNote(masterKey, envelope, noteAad(noteId, userId)), pt);
  const parsed = parseEnvelope(json);
  assert.deepEqual(await decryptNote(masterKey, parsed, noteAad(noteId, userId)), pt);
});

test('parseEnvelope 兼容旧 Ciphertext 格式，非法输入抛错', () => {
  const legacy = JSON.stringify({ v: 1, k: 1, n: 'AAECAwQFBgcICQoL', c: 'Zm9v', a: 0 });
  assert.equal(parseEnvelope(legacy).v, 1);
  assert.equal(parseEnvelope(legacy).payload.c, 'Zm9v');
  assert.throws(() => parseEnvelope(JSON.stringify({ hello: 'world' })), /invalid envelope/);
});

test('Argon2id 账号显式拒绝，不静默换 KDF', async () => {
  await assert.rejects(
    () =>
      deriveSecrets(SECRET, fromBase64(SALT_B64), {
        algorithm: 'argon2id',
        m: 1024,
        t: 1,
        p: 1,
        dkLen: 32,
      }),
    /unsupported_kdf:argon2id/
  );
});

test('randomUuid 产出合法 UUID v4', () => {
  const seen = new Set();
  for (let i = 0; i < 32; i++) {
    const id = randomUuid();
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    seen.add(id);
  }
  assert.equal(seen.size, 32);
});

test('zeroize 覆写密钥缓冲区', () => {
  const buf = encodeUtf8('0123456789abcdef');
  zeroize(buf);
  assert.equal(toBase64(buf), 'AAAAAAAAAAAAAAAAAAAAAA==');
});

/** 小工具：把字节解回字符串，便于断言 */
function decode(bytes) {
  return new TextDecoder().decode(bytes);
}
