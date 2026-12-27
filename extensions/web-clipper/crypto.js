/**
 * DustNote Web Clipper - 端到端加密原语（SEC-R05 / roadmap R1）
 *
 * 这个文件是 shared/src/crypto.ts 与 client-core/src/envelope.ts 的**逐字节等价**移植：
 * 浏览器扩展只有 WebCrypto，没有 @noble/hashes，因此这里用 crypto.subtle 重新实现
 * PBKDF2 / HKDF-SHA256 / AES-GCM-256，并把笔记打包成与四端相同的信封格式。
 *
 * 等价性不是靠肉眼：extensions/web-clipper/clipper.test.mjs 用固定向量比对，
 * client-core/src/clipper-parity.test.ts 与 @dustnote/shared 实时交叉验证
 *（扩展加密的信封必须能被客户端 decryptNote 解开，反之亦然）。
 *
 * 协议事实源（改动前必读）：
 * - shared/src/crypto.ts：KDF_VERSION=2、KEK_INFO/AUTH_INFO、Ciphertext{a} 语义
 * - client-core/src/envelope.ts：{v:1,payload} 信封、明文 = JSON.stringify(NotePlaintext)
 * - server/src/routes/notes.ts：ciphertext 只做长度校验，加解密全在客户端
 *
 * 安全边界：
 * - 主密码只在这个模块的调用栈里存在，调用方必须在使用后 zeroize；
 * - Argon2id 账号无法在 WebCrypto 下派生，显式抛错而不是静默换 KDF
 *   （换 KDF 会得到不匹配的 authKey，且恢复码路径也救不回来）。
 */

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function encodeUtf8(s) {
  return textEncoder.encode(s);
}

export function decodeUtf8(bytes) {
  return textDecoder.decode(bytes);
}

/** 标准 Base64 编码（带填充），输出与 shared 的 toBase64 完全一致。 */
export function toBase64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const o1 = bytes[i];
    const o2 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const o3 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64_CHARS[o1 >> 2];
    out += B64_CHARS[((o1 & 3) << 4) | (o2 >> 4)];
    out += i + 1 < bytes.length ? B64_CHARS[((o2 & 15) << 2) | (o3 >> 6)] : '=';
    out += i + 2 < bytes.length ? B64_CHARS[o3 & 63] : '=';
  }
  return out;
}

/** 标准 Base64 解码，输出与 shared 的 fromBase64 对合法输入完全一致。 */
export function fromBase64(s) {
  const lookup = new Map();
  for (let i = 0; i < B64_CHARS.length; i++) lookup.set(B64_CHARS[i], i);
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 61 /* = */) end--;
  const clean = end === s.length ? s : s.slice(0, end);
  const out = new Uint8Array(Math.floor((clean.length * 6) / 8));
  let buffer = 0;
  let bits = 0;
  let pos = 0;
  for (let i = 0; i < clean.length; i++) {
    const v = lookup.get(clean[i]);
    if (v === undefined) continue;
    buffer = (buffer << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[pos++] = (buffer >> bits) & 0xff;
    }
  }
  return out.subarray(0, pos);
}

/**
 * 随机 UUID v4。优先用 crypto.randomUUID（Chrome / Node 20+ 都有），
 * 缺失时用安全随机字节手工拼——设备 ID 与笔记 ID 都必须是真 UUID
 * （服务端 CreateNoteSchema 用 z.string().uuid() 校验）。
 */
export function randomUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function assertWebCrypto() {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('WebCrypto 不可用：扩展必须在安全上下文中运行');
  }
}

async function hmacSha256(key, data) {
  const ck = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return new Uint8Array(await crypto.subtle.sign({ name: 'HMAC' }, ck, data));
}

async function hkdfExpand(prk, info, length) {
  const n = Math.ceil(length / 32);
  if (n > 255) throw new Error('hkdf: length too large');
  const out = new Uint8Array(length);
  let t = new Uint8Array(0);
  let pos = 0;
  for (let i = 1; i <= n; i++) {
    const data = new Uint8Array(t.length + info.length + 1);
    data.set(t, 0);
    data.set(info, t.length);
    data[data.length - 1] = i;
    t = await hmacSha256(prk, data);
    const copyLen = Math.min(32, length - pos);
    out.set(t.subarray(0, copyLen), pos);
    pos += copyLen;
  }
  return out;
}

/** HKDF-SHA256，与 shared 的 hkdf(ikm, salt, info, length) 同签名同输出。 */
export async function hkdf(ikm, salt, info, length = 32) {
  assertWebCrypto();
  const prk = await hmacSha256(salt, ikm);
  return hkdfExpand(prk, encodeUtf8(info), length);
}

/**
 * 从主密码派生 KEK 与 authKey。
 *
 * 只支持 PBKDF2-SHA256（WebCrypto 唯一可达的 KDF）。账号若记录为 argon2id
 * 必须显式报错：扩展无法派生，硬着头皮用 PBKDF2 只会得到 401 或更糟的
 * 「authKey 通过但 KEK 错」——后者会让我们把 masterKey 解封失败误判成别的问题。
 */
export async function deriveSecrets(
  secret,
  salt,
  params = { algorithm: 'pbkdf2', iterations: 100000, dkLen: 32 }
) {
  assertWebCrypto();
  const algorithm = params.algorithm ?? 'pbkdf2';
  if (algorithm !== 'pbkdf2') {
    throw new Error(`unsupported_kdf:${algorithm}`);
  }
  const iterations = params.iterations ?? 100000;
  const dkLen = params.dkLen ?? 32;

  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encodeUtf8(secret),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    keyMaterial,
    dkLen * 8
  );
  const ikm = new Uint8Array(bits);
  try {
    const [kek, authKey] = await Promise.all([
      hkdf(ikm, salt, 'dustnote-kek-v2', 32),
      hkdf(ikm, salt, 'dustnote-auth-v2', 32),
    ]);
    return { kek, authKey };
  } finally {
    zeroize(ikm);
  }
}

async function importAesKey(key) {
  if (key.length !== 32) throw new Error('AES-256-GCM key must be 32 bytes');
  return crypto.subtle.importKey('raw', key, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/** AES-GCM-256 加密；产物格式「密文 || 16 字节 tag」，与 WebCrypto/noble 一致。 */
async function aesGcmEncrypt(key, nonce, plaintext, aad) {
  const ck = await importAesKey(key);
  const params = { name: 'AES-GCM', iv: nonce };
  if (aad) params.additionalData = aad;
  return new Uint8Array(await crypto.subtle.encrypt(params, ck, plaintext));
}

async function aesGcmDecrypt(key, nonce, ciphertext, aad) {
  const ck = await importAesKey(key);
  const params = { name: 'AES-GCM', iv: nonce };
  if (aad) params.additionalData = aad;
  return new Uint8Array(await crypto.subtle.decrypt(params, ck, ciphertext));
}

/**
 * 加密任意字节，返回 Ciphertext 信封（v/k/n/c/a）。
 * a 字段语义与 shared 一致：1 = 绑定了 AAD，解密必须回传同一份 AAD。
 */
export async function encrypt(key, plaintext, keyVersion = 1, aad) {
  assertWebCrypto();
  const nonce = new Uint8Array(12);
  crypto.getRandomValues(nonce);
  const ct = await aesGcmEncrypt(key, nonce, plaintext, aad);
  return { v: 1, k: keyVersion, n: toBase64(nonce), c: toBase64(ct), a: aad ? 1 : 0 };
}

/** 解密 Ciphertext；认证失败一律抛 'decryption failed'（与 shared 相同，不泄露细节）。 */
export async function decrypt(key, blob, aad) {
  const nonce = fromBase64(blob.n);
  const ct = fromBase64(blob.c);
  const blobHasAad = blob.a === 1;
  if (blobHasAad) {
    if (!aad) throw new Error('decryption failed');
  } else if (aad) {
    throw new Error('decryption failed');
  }
  try {
    return await aesGcmDecrypt(key, nonce, ct, blobHasAad ? aad : undefined);
  } catch {
    throw new Error('decryption failed');
  }
}

/** 笔记 AAD：`noteId || userId`，与 shared.noteAad 完全一致（防密文重排）。 */
export function noteAad(entityId, userId) {
  return encodeUtf8(`${entityId}||${userId}`);
}

/** 用 KEK 解封 masterKey；KEK 不对则抛 'decryption failed'。 */
export async function unwrapKey(kek, wrapped) {
  return decrypt(kek, wrapped);
}

export async function wrapKey(kek, key) {
  return encrypt(kek, key, 1);
}

export function zeroize(buf) {
  if (!buf) return;
  try {
    buf.fill(0);
  } catch {
    /* 只读视图或 detached buffer，忽略 */
  }
}

const ENVELOPE_VERSION = 1;

/**
 * 把笔记明文打包成服务端可存的信封 JSON。
 * 明文结构 {title, content, tags} 与 shared.NotePlaintext 一致。
 */
export async function encryptNote(masterKey, plaintext, aad) {
  const json = JSON.stringify(plaintext);
  const blob = await encrypt(masterKey, encodeUtf8(json), 1, aad);
  const envelope = { v: ENVELOPE_VERSION, payload: blob };
  return { envelope, json: JSON.stringify(envelope) };
}

/** 解开笔记信封（与 client-core decryptNote 同语义）。 */
export async function decryptNote(masterKey, envelope, aad) {
  if (envelope.v !== ENVELOPE_VERSION) {
    throw new Error(`envelope version mismatch: ${envelope.v}`);
  }
  const needsAad = envelope.payload.a === 1;
  if (needsAad && !aad) {
    throw new Error('decryptNote: 此密文绑定了 AAD，但解密时未提供 AAD');
  }
  const json = decodeUtf8(await decrypt(masterKey, envelope.payload, needsAad ? aad : undefined));
  return JSON.parse(json);
}

/** 解析服务端存的 ciphertext 字符串（新信封 / 旧 Ciphertext 两种历史格式）。 */
export function parseEnvelope(raw) {
  const parsed = JSON.parse(raw);
  if (typeof parsed === 'object' && parsed !== null && 'v' in parsed && 'payload' in parsed) {
    return parsed;
  }
  if (typeof parsed === 'object' && parsed !== null && 'c' in parsed && 'n' in parsed) {
    return { v: ENVELOPE_VERSION, payload: parsed };
  }
  throw new Error('invalid envelope');
}
