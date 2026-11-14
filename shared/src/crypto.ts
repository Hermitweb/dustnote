/**
 * 跨平台加密原语：PBKDF2/Argon2id / AES-GCM / HKDF / 编码
 *
 * 设计原则：
 * - 浏览器：WebCrypto API + @noble/hashes
 * - Node 20+：同上（WebCrypto 全局可用）
 * - 同一份代码在所有平台运行
 *
 * 安全参数：
 * - KEK 派生默认 PBKDF2-SHA256 100000（v2.5.24 起全端统一；各端走原生/快速实现，
 *   属"离线爆破成本 vs 移动端解锁体验"的有意取舍——Argon2id 纯 JS 在低端安卓真机
 *   解锁实测 182s，故非默认；服务端另有 scrypt N=2^17 的 authKey 哈希兜底）
 * - Argon2id 分支仅保留以兼容历史账号（按服务端 per-device kdf_params 派生）
 * - AES-GCM-256
 * - nonce: 12 字节随机
 * - salt: 16 字节随机
 */

import { argon2id as nobleArgon2id } from '@noble/hashes/argon2';
import { randomBytes as nobleRandomBytes } from '@noble/hashes/utils';
import { hmac as nobleHmac } from '@noble/hashes/hmac';
import { pbkdf2Async as noblePbkdf2 } from '@noble/hashes/pbkdf2';
import { sha256 } from '@noble/hashes/sha256';
import { gcm as nobleGcm } from '@noble/ciphers/aes';

// ========== 编码工具 ==========

// TextEncoder/TextDecoder 惰性实例化。
// 不能像 v2.4.4 之前那样在模块顶层直接 new —— 一旦运行环境（如低版本
// 基础库的小程序、部分嵌入容器）缺少这两个全局对象，整个 shared 包
// 在 import 阶段就崩溃，后续任何加密逻辑都无法执行。改为首次使用时
// 才实例化，缺失时抛出清晰错误而非静默白屏。
let textEncoder: TextEncoder | null = null;
let textDecoder: TextDecoder | null = null;

function getTextEncoder(): TextEncoder {
  if (!textEncoder) {
    if (typeof TextEncoder === 'undefined') {
      throw new Error('当前运行环境缺少 TextEncoder，无法进行 UTF-8 编码');
    }
    textEncoder = new TextEncoder();
  }
  return textEncoder;
}

function getTextDecoder(): TextDecoder {
  if (!textDecoder) {
    if (typeof TextDecoder === 'undefined') {
      throw new Error('当前运行环境缺少 TextDecoder，无法进行 UTF-8 解码');
    }
    textDecoder = new TextDecoder();
  }
  return textDecoder;
}

export function encodeUtf8(s: string): Uint8Array {
  return getTextEncoder().encode(s);
}

export function decodeUtf8(b: Uint8Array): string {
  return getTextDecoder().decode(b);
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * 纯 JS Base64 编码（不依赖 btoa）。
 * 微信小程序等无 btoa/atob 的运行环境也适用，输出与标准 Base64 完全一致。
 */
export function toBase64(b: Uint8Array): string {
  if (typeof btoa === 'function') {
    let s = '';
    for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]!);
    return btoa(s);
  }
  let out = '';
  for (let i = 0; i < b.length; i += 3) {
    const o1 = b[i]!;
    const o2 = i + 1 < b.length ? b[i + 1]! : 0;
    const o3 = i + 2 < b.length ? b[i + 2]! : 0;
    out += B64_CHARS[o1 >> 2]!;
    out += B64_CHARS[((o1 & 3) << 4) | (o2 >> 4)]!;
    out += i + 1 < b.length ? B64_CHARS[((o2 & 15) << 2) | (o3 >> 6)]! : '=';
    out += i + 2 < b.length ? B64_CHARS[o3 & 63]! : '=';
  }
  return out;
}

/**
 * 纯 JS Base64 解码（不依赖 atob），输出与标准 Base64 完全一致。
 */
/**
 * 去掉 base64 尾部的填充 '='。
 *
 * 原先两处都写 s.replace(/=+$/, '')：这个模式在不匹配的输入上要逐起始位置
 * 回溯，一串 '=' 后跟任意字符就是二次方开销（CodeQL #1 polynomial-redos，
 * 输入来自存储/网络的密文信封，长度可控）。从尾部手工扫描是 O(n)，
 * 并且不再把正确性押在正则引擎的回溯行为上。
 */
function stripBase64Padding(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 61 /* = */) end--;
  return end === s.length ? s : s.slice(0, end);
}

export function fromBase64(s: string): Uint8Array {
  if (typeof atob === 'function') {
    const bin = atob(s);
    const b = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
    return b;
  }
  const lookup: Record<string, number> = {};
  for (let i = 0; i < B64_CHARS.length; i++) lookup[B64_CHARS[i]!] = i;
  const clean = stripBase64Padding(s);
  const out = new Uint8Array(Math.floor((clean.length * 6) / 8));
  let buffer = 0;
  let bits = 0;
  let pos = 0;
  for (let i = 0; i < clean.length; i++) {
    const v = lookup[clean[i]!];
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

export function toBase64Url(b: Uint8Array): string {
  return stripBase64Padding(toBase64(b).replace(/\+/g, '-').replace(/\//g, '_'));
}

export function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  // atob 要求长度是 4 的倍数，补回被去掉的 padding
  return fromBase64(b64.padEnd(Math.ceil(b64.length / 4) * 4, '='));
}

/** 随机源函数：给 n 字节；给不出安全字节就抛 */
type RandomSource = (n: number) => Uint8Array;

/** 严格安全随机源：密钥材料的唯一入口 */
let secureRandomFn: RandomSource | null = null;
/** 唯一性兜底源：只有 randomUniqueBytes 看得见它 */
let uniqueRandomFn: RandomSource | null = null;

/**
 * 注册同步安全随机源。
 *
 * 微信小程序等无 WebCrypto 的运行环境启动时调用（内部用 wx 的安全随机 API 预填充
 * 随机池供同步取用）。契约只有一条：给不出密码学安全字节就抛错，不许拿弱随机凑数
 * ——那种字节请另外注册给 setUniquenessRandomSource。
 */
export function setSecureRandomSource(fn: RandomSource): void {
  secureRandomFn = fn;
}

/**
 * 注册「只要唯一、不要保密」的兜底源。
 *
 * 为什么是第二个源、而不是一个布尔参数（上一版就是 randomBytes(n, { uniquenessOnly })）：
 * 参数式约束只在人眼里成立，在污点图上不成立——两条分支的返回值汇成同一个变量，
 * Math.random 到 deriveSecrets(salt) 的路径照旧连通，所以 CodeQL #6/#7/#8 一条都没关
 * （合并后 main 实测 16 → 9，这三条仍在，见台账）。拆成两个源、两个出口之后，弱随机
 * 在调用图里根本到不了密钥路径：这一次是结构，不是自觉。
 */
export function setUniquenessRandomSource(fn: RandomSource): void {
  uniqueRandomFn = fn;
}

/**
 * 检测当前运行时是否提供 WebCrypto subtle。
 *
 * 浏览器 / Node 20+ / RN quick-crypto 有，微信小程序等没有——它决定 AES-GCM 与 HKDF
 * 走原生还是回落到 noble 纯 JS 实现。上一版重构随机源时把这个函数一起删掉了，
 * typecheck 当场报 4 处 Cannot find name：门禁救了一次场。
 */
function hasWebCryptoSubtle(): boolean {
  try {
    const c = globalThis.crypto as Crypto | undefined;
    return !!c && !!c.subtle;
  } catch {
    return false;
  }
}
/**
 * 严格安全随机：WebCrypto → 注入源（其失败再试 noble）→ noble；全部拿不到即抛。
 *
 * 小程序上 crypto.getRandomValues 可能就是我们自己装的垫片：池耗尽时它抛错，而抛错
 * 正是这里要的失败姿态——宁可生成不了，也不要静默弱密钥。
 */
function strictRandomBytes(n: number): Uint8Array {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.getRandomValues === 'function') {
    const out = new Uint8Array(n);
    c.getRandomValues(out);
    return out;
  }
  if (secureRandomFn) {
    try {
      return secureRandomFn(n);
    } catch (e) {
      try {
        return nobleRandomBytes(n);
      } catch {
        throw e instanceof Error ? e : new Error(String(e));
      }
    }
  }
  try {
    return nobleRandomBytes(n);
  } catch {
    throw new Error(
      '当前运行环境无安全随机源（缺少 crypto.getRandomValues / wx 安全随机 API），无法生成密钥'
    );
  }
}

/**
 * 密钥材料一律走这里：盐、主密钥、恢复码、share token、jti……
 * 拿不到密码学安全字节就抛错，永不降级（CodeQL #6/#7/#8 的洞就在这条边界上）。
 */
export function randomBytes(n: number): Uint8Array {
  return strictRandomBytes(n);
}

/**
 * 只要唯一性的字节：优先安全源，拿不到才用注册的唯一性源。
 *
 * 全仓唯一合法调用点是 AES-GCM 的 IV（见 encrypt）：nonce 泄露无害，重复才是灾难，
 * 所以它要的是「不撞车」而不是「保密」。别拿它生成盐、密钥或 token。
 */
export function randomUniqueBytes(n: number): Uint8Array {
  try {
    return strictRandomBytes(n);
  } catch (err) {
    if (!uniqueRandomFn) throw err;
    return uniqueRandomFn(n);
  }
}

// ========== KDF（Argon2id）==========
//
// 服务端和客户端**必须**使用相同参数。

export interface KdfParams {
  /** KDF 算法，默认 'argon2id' */
  algorithm?: 'argon2id' | 'pbkdf2';
  // Argon2id 参数（algorithm='argon2id' 时使用）
  m: number;
  t: number;
  p: number;
  // PBKDF2 参数（algorithm='pbkdf2' 时使用）
  iterations?: number;
  // 通用
  dkLen: number;
}

/**
 * 全端默认 KDF 参数（v2.5.23 起统一为 PBKDF2-SHA256 100000）。
 *
 * 此前 web/desktop 注册默认 Argon2id（纯 JS 在移动端分钟级，真机实测
 * 182s）。PBKDF2 在所有端都可达原生或快速实现：
 * - web/desktop：浏览器 WebCrypto subtle.deriveBits（原生）
 * - mobile：quick-crypto 原生绑定（setPbkdf2NativeImpl 直连）
 * - miniprogram：@noble/hashes 纯 JS（约 1-2s，可接受）
 *
 * Argon2id 派生分支保留——历史账号（web 端创建）按服务端记录的
 * kdf_params 仍走 Argon2id，互不影响。
 */
export const KDF_PARAMS: KdfParams = {
  algorithm: 'pbkdf2',
  m: 0,
  t: 0,
  p: 0,
  iterations: 100000,
  dkLen: 32,
};

/**
 * 移动端 KDF 参数（React Native / Hermes）
 *
 * 背景：@noble/hashes/argon2 是纯 JS 实现，在 Hermes 引擎（无 JIT）上
 * 执行 8MB Argon2id 需要 60+ 秒（v2.3.5 实测），完全阻塞 JS 主线程。
 * 即使降到 1MB 仍需 10+ 秒，纯 JS Argon2id 在 Hermes 上不可行。
 *
 * 最终方案：移动端使用 PBKDF2-SHA256 替代 Argon2id
 * - PBKDF2 通过 react-native-quick-crypto 的 crypto.subtle.deriveBits 实现
 *   （原生 JSI 调用 OpenSSL，不阻塞 JS 主线程）
 * - 600000 次迭代（OWASP 2023 推荐最低值）
 * - 在中端手机上约需 0.5-2 秒
 *
 * 安全取舍：PBKDF2 对 GPU/ASIC 攻击的抗性弱于 Argon2id，
 * 但对于个人笔记应用，PBKDF2-SHA256 已足够安全。
 * 联机模式跨设备解锁时，服务端需记录每个设备的 KDF 算法版本。
 *
 * v2.5.20：迭代 310000 → 100000。用户真机反馈 310k（原生 JSI）仍达分钟级，
 * 且派生期间 JS 线程冻结导致无法生物识别。100000 是 OWASP 2021 文档的
 * PBKDF2-HMAC-SHA256 推荐档位；个人笔记应用 + 生物识别 + TOTP 多层防护下
 * 安全裕度足够。真机实测原生 100k ≈ 0.3-0.8 秒，满足"1 秒内解锁"目标。
 * 服务端按设备记录 kdf_params，新旧设备各自用创建时的参数派生，互不影响。
 */
export const KDF_PARAMS_MOBILE: KdfParams = {
  algorithm: 'pbkdf2',
  m: 0, // Argon2id 参数不用
  t: 0,
  p: 0,
  iterations: 100000, // OWASP 2021 档位（移动端性能取舍，见上）
  dkLen: 32,
};

/**
 * 密钥派生函数
 *
 * 根据 params.algorithm 选择 Argon2id（web/小程序，纯 JS）或
 * PBKDF2（mobile，原生 JSI 通过 crypto.subtle.deriveBits）。
 *
 * 改为 async 是因为 PBKDF2 通过 crypto.subtle 异步执行。
 * Argon2id 路径保持同步，但函数签名统一为 async 以兼容两种算法。
 */
// ========== 平台原生 PBKDF2 注入（mobile 直连 quick-crypto Node 风格 API）==========

/**
 * 移动端注入的原生 PBKDF2 实现。
 *
 * 为什么不直接用 globalThis.crypto.subtle：install() 是否真正接管了
 * globalThis.crypto 取决于运行时里其它 polyfill 的加载顺序——subtle
 * 「存在」不代表它是 quick-crypto 的原生实现（真机曾出现诊断显示
 * 「原生(JSI)」但派生仍走纯 JS 分钟级的案例）。Node 风格
 * quickCrypto.pbkdf2 是直接拿到的原生绑定，与 globalThis 状态无关。
 */
let pbkdf2NativeImpl:
  | ((
      password: string | Uint8Array,
      salt: Uint8Array,
      iterations: number,
      dkLen: number
    ) => Promise<Uint8Array>)
  | null = null;

export function setPbkdf2NativeImpl(
  fn: (
    password: string | Uint8Array,
    salt: Uint8Array,
    iterations: number,
    dkLen: number
  ) => Promise<Uint8Array>
): void {
  pbkdf2NativeImpl = fn;
}

export async function deriveKey(
  password: string,
  salt: Uint8Array,
  params = KDF_PARAMS
): Promise<Uint8Array> {
  // 解锁耗时诊断（移动端解锁页读取 __LAST_KDF 显示实际耗时与迭代数，
  // 用于区分「原生引擎+老账号高迭代」与「引擎未生效走纯 JS 回退」两种慢）
  const t0 = Date.now();
  let path = 'native-node';
  try {
    if (params.algorithm === 'pbkdf2' && pbkdf2NativeImpl) {
      path = 'native-node';
      return await pbkdf2NativeImpl(password, salt, params.iterations ?? 0, params.dkLen);
    }
    if (params.algorithm === 'pbkdf2') {
      path = hasWebCryptoSubtle() ? 'webcrypto-subtle' : 'noble-fallback';
    } else {
      path = 'argon2id-js';
    }
    return await deriveKeyInner(password, salt, params);
  } finally {
    (globalThis as Record<string, unknown>).__LAST_KDF = {
      ms: Date.now() - t0,
      algorithm: params.algorithm,
      iterations: params.iterations ?? 0,
      path,
    };
  }
}

async function deriveKeyInner(
  password: string,
  salt: Uint8Array,
  params: KdfParams
): Promise<Uint8Array> {
  if (params.algorithm === 'pbkdf2') {
    if (hasWebCryptoSubtle()) {
      // PBKDF2-SHA256 via crypto.subtle.deriveBits
      // react-native-quick-crypto 提供原生 JSI 实现，不阻塞主线程
      if (
        typeof console !== 'undefined' &&
        typeof process !== 'undefined' &&
        process.env?.NODE_ENV !== 'production'
      ) {
        console.log('[KDF] path=webcrypto-subtle iterations=' + (params.iterations ?? 100000));
      }
      const keyMaterial = await crypto.subtle.importKey(
        'raw',
        encodeUtf8(password) as BufferSource,
        { name: 'PBKDF2' },
        false,
        ['deriveBits']
      );
      const bits = await crypto.subtle.deriveBits(
        {
          name: 'PBKDF2',
          salt: salt as BufferSource,
          iterations: params.iterations ?? 100000,
          hash: 'SHA-256',
        } as Pbkdf2Params,
        keyMaterial,
        params.dkLen * 8
      );
      return new Uint8Array(bits);
    }
    // 纯 JS 回退（微信小程序等无 WebCrypto 环境）。@noble/hashes 的
    // PBKDF2 与 WebCrypto deriveBits 同为标准 PBKDF2-HMAC-SHA256，输出完全一致。
    // 审计 ARCH-006：生产环境不输出 KDF 路径日志
    if (
      typeof console !== 'undefined' &&
      typeof process !== 'undefined' &&
      process.env?.NODE_ENV !== 'production'
    ) {
      console.log('[KDF] path=noble-fallback iterations=' + (params.iterations ?? 100000));
    }
    return new Uint8Array(
      await noblePbkdf2(sha256, encodeUtf8(password), salt, {
        c: params.iterations ?? 100000,
        dkLen: params.dkLen,
      })
    );
  }
  // 默认 Argon2id（web/小程序，纯 JS，V8 引擎下高效）
  return nobleArgon2id(password, salt, {
    m: params.m,
    t: params.t,
    p: params.p,
    dkLen: params.dkLen,
  }) as Uint8Array;
}

// ========== HKDF-SHA256 ==========

async function hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  // react-native-quick-crypto 的 subtle.sign 未实现 HMAC（源码中 case 'HMAC' 被注释），
  // 会抛 "Unrecognized algorithm name" 错误。
  // 移动端改用 Node.js 风格的 createHmac API（react-native-quick-crypto 原生 JSI 实现）。
  // web/小程序端无 createHmac，回退到 WebCrypto subtle.sign。
  const cryptoObj = globalThis.crypto as Crypto & {
    createHmac?: (
      alg: string,
      key: BufferSource
    ) => {
      update(d: BufferSource): void;
      digest(): { buffer: ArrayBuffer; byteOffset: number; byteLength: number };
    };
  };
  // 微信小程序等环境 globalThis.crypto 可能完全不存在，必须先判空再访问
  if (cryptoObj && typeof cryptoObj.createHmac === 'function') {
    const hmac = cryptoObj.createHmac('sha256', key as BufferSource);
    hmac.update(data as BufferSource);
    const sig = hmac.digest();
    // digest() 返回 react-native-buffer 的 Buffer，可能带 byteOffset，
    // 复制到独立的 Uint8Array 避免引用整个底层 ArrayBuffer
    const result = new Uint8Array(sig.byteLength);
    result.set(new Uint8Array(sig.buffer, sig.byteOffset, sig.byteLength));
    return result;
  }

  if (hasWebCryptoSubtle()) {
    // web 端：使用 WebCrypto subtle.sign
    const ck = await crypto.subtle.importKey(
      'raw',
      key as BufferSource,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const sig = await crypto.subtle.sign({ name: 'HMAC' }, ck, data as BufferSource);
    return new Uint8Array(sig);
  }

  // 纯 JS 回退（微信小程序等无 WebCrypto 环境），输出与 WebCrypto HMAC-SHA256 一致
  return nobleHmac(sha256, key, data);
}

async function hkdfExtract(salt: Uint8Array, ikm: Uint8Array): Promise<Uint8Array> {
  return hmacSha256(salt, ikm);
}

async function hkdfExpand(prk: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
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
    const tNew = await hmacSha256(prk, data);
    // 重新包装为 ArrayBuffer-backed，避免 TypeScript strict generic
    t = new Uint8Array(tNew);
    const copyLen = Math.min(32, length - pos);
    out.set(t.subarray(0, copyLen), pos);
    pos += copyLen;
  }
  return out;
}

/** HKDF-SHA256 */
export async function hkdf(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: string,
  length = 32
): Promise<Uint8Array> {
  const prk = await hkdfExtract(salt, ikm);
  return hkdfExpand(prk, encodeUtf8(info), length);
}

// ========== 主密钥与密钥包装（协议 v2）==========
//
// 关键设计：masterKey 是**随机生成**的，不由密码派生。
//
// 密码只用来派生一把「密钥加密密钥」(KEK)，KEK 包装 masterKey 后存服务端。
// 这样改密码 / 用恢复码找回时，只需用新 KEK 重新包装同一把 masterKey，
// 历史笔记照常能解开。v1 的做法是 masterKey = f(password)，密码一变
// masterKey 就变，所有旧笔记直接成了解不开的密文（数据永久丢失）。
//
// 同一份 KDF 输出还会派生一把 authKey 上传给服务端做身份校验，
// 服务端因此**永远拿不到主密码**，也就无法自行推导 masterKey。

export const KDF_VERSION = 2;
/** KEK 的 HKDF info，用于包装/解封 masterKey */
export const KEK_INFO = `dustnote-kek-v${KDF_VERSION}`;
/** authKey 的 HKDF info，用于向服务端证明身份 */
export const AUTH_INFO = `dustnote-auth-v${KDF_VERSION}`;

export interface DerivedSecrets {
  /** 包装/解封 masterKey 用，绝不离开客户端 */
  kek: Uint8Array;
  /** 上传给服务端做身份校验，泄露它也解不开笔记 */
  authKey: Uint8Array;
}

/**
 * 从一个低熵秘密（主密码或恢复码）派生 KEK 和 authKey。
 *
 * 两者由同一次 KDF（Argon2id 或 PBKDF2）输出经不同 info 的 HKDF 分叉而来：
 * 服务端拿到 authKey 也无法反推 KEK。
 *
 * v2.3.5：deriveKey 改为 async 以支持 PBKDF2（移动端原生 JSI），
 * 需在此处 await。
 */
export async function deriveSecrets(
  secret: string,
  salt: Uint8Array,
  params = KDF_PARAMS
): Promise<DerivedSecrets> {
  const ikm = await deriveKey(secret, salt, params);
  try {
    const [kek, authKey] = await Promise.all([
      hkdf(ikm, salt, KEK_INFO, 32),
      hkdf(ikm, salt, AUTH_INFO, 32),
    ]);
    return { kek, authKey };
  } finally {
    // ikm 是从主密码派生的高熵中间值，用后立即零化，降低堆泄漏风险
    zeroize(ikm);
  }
}

/** 随机生成 masterKey。只在 setup 时调用一次，此后终生不变。 */
export function generateMasterKey(): Uint8Array {
  return randomBytes(32);
}

// ========== AES-GCM-256 ==========

export interface Ciphertext {
  /** 算法版本 */
  v: number;
  /** 密钥版本（用于双版本解密迁移） */
  k: number;
  /** nonce（base64） */
  n: string;
  /** 密文（base64） */
  c: string;
  /**
   * AAD 标记：1 = 加密时绑定了 AAD，解密时必须传入同一份 AAD，否则认证失败。
   * 缺省（undefined / 0）= 历史密文，无 AAD 绑定（向后兼容）。
   *
   * 注意：AAD 本身不存放在密文里——它必须是调用方上下文已知的值
   *（如 noteId、shareToken），存这里反而让攻击者能伪造。
   */
  a?: number;
}

async function importAesKey(key: Uint8Array): Promise<CryptoKey> {
  if (key.length !== 32) throw new Error('AES-256-GCM key must be 32 bytes');
  return crypto.subtle.importKey('raw', key as BufferSource, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

/** AES-GCM-256 加密。密文格式统一为「密文 || 16 字节 tag」（WebCrypto 与 @noble/ciphers 一致） */
async function aesGcmEncrypt(
  key: Uint8Array,
  nonce: Uint8Array,
  plaintext: Uint8Array,
  aad?: Uint8Array
): Promise<Uint8Array> {
  if (hasWebCryptoSubtle()) {
    const ck = await importAesKey(key);
    const params: AesGcmParams = { name: 'AES-GCM', iv: nonce as BufferSource };
    if (aad)
      (params as AesGcmParams & { additionalData: BufferSource }).additionalData =
        aad as BufferSource;
    return new Uint8Array(await crypto.subtle.encrypt(params, ck, plaintext as BufferSource));
  }
  // 纯 JS 回退（微信小程序等无 WebCrypto 环境），输出与 WebCrypto AES-GCM 完全一致
  return nobleGcm(key, nonce, aad ?? undefined).encrypt(plaintext);
}

/** AES-GCM-256 解密；认证失败（tag 不匹配）时抛错 */
async function aesGcmDecrypt(
  key: Uint8Array,
  nonce: Uint8Array,
  ciphertext: Uint8Array,
  aad?: Uint8Array
): Promise<Uint8Array> {
  if (hasWebCryptoSubtle()) {
    const ck = await importAesKey(key);
    const params: AesGcmParams = { name: 'AES-GCM', iv: nonce as BufferSource };
    if (aad)
      (params as AesGcmParams & { additionalData: BufferSource }).additionalData =
        aad as BufferSource;
    return new Uint8Array(await crypto.subtle.decrypt(params, ck, ciphertext as BufferSource));
  }
  return nobleGcm(key, nonce, aad ?? undefined).decrypt(ciphertext);
}

/**
 * AES-GCM 加密。
 *
 * @param key 32 字节密钥
 * @param plaintext 明文
 * @param keyVersion 密钥版本，写入密文信封以便双版本迁移
 * @param aad 可选的「附加认证数据」。绑定后，解密时必须传入相同 AAD，
 *            否则 AES-GCM 认证失败——可防止把一条密文挪用到另一个上下文
 *            （如把 note A 的密文塞给 note B 的记录）。
 */
export async function encrypt(
  key: Uint8Array,
  plaintext: Uint8Array,
  keyVersion = 1,
  aad?: Uint8Array
): Promise<Ciphertext> {
  // 全仓唯一一处允许降级的用途：GCM 的 IV 要的是不重复，不是保密（详见 randomUniqueBytes）。
  const nonce = randomUniqueBytes(12);
  const ct = await aesGcmEncrypt(key, nonce, plaintext, aad);
  return {
    v: 1,
    k: keyVersion,
    n: toBase64(nonce),
    c: toBase64(ct),
    a: aad ? 1 : 0,
  };
}

export async function decrypt(
  key: Uint8Array,
  blob: Ciphertext,
  aad?: Uint8Array
): Promise<Uint8Array> {
  const nonce = fromBase64(blob.n);
  const ct = fromBase64(blob.c);
  const blobHasAad = blob.a === 1;
  if (blobHasAad) {
    if (!aad) {
      throw new Error('decryption failed');
    }
  } else if (aad) {
    throw new Error('decryption failed');
  }
  try {
    return await aesGcmDecrypt(key, nonce, ct, blobHasAad ? aad : undefined);
  } catch {
    throw new Error('decryption failed');
  }
}

// ========== 高层便捷方法（字符串）==========

export async function encryptString(
  key: Uint8Array,
  plaintext: string,
  keyVersion = 1,
  aad?: Uint8Array
): Promise<Ciphertext> {
  return encrypt(key, encodeUtf8(plaintext), keyVersion, aad);
}

export async function decryptString(
  key: Uint8Array,
  blob: Ciphertext,
  aad?: Uint8Array
): Promise<string> {
  return decodeUtf8(await decrypt(key, blob, aad));
}

// ========== AAD 构造（security.md §2.2） ==========

/**
 * 构造笔记/模板密文的 AAD：`noteId || userId`，防重排攻击。
 * 解密时必须传入相同 AAD，否则 AES-GCM 认证失败——
 * 可防止把 note A 的密文挪到 note B 的记录行（重放/重排）。
 * 历史密文（无 AAD 绑定，Ciphertext.a === 0）解密时不传即可。
 */
export function noteAad(entityId: string, userId: string): Uint8Array {
  return encodeUtf8(`${entityId}||${userId}`);
}

// ========== 密钥零化 ==========
//
// JavaScript 没有真正的「析构」，Uint8Array 在 GC 前会一直留在堆里。
// 对持有 masterKey / KEK / shareKey 的 buffer，使用后应主动覆写零，
// 降低「堆转储 / 内存复用」场景下的密钥泄漏面。
//
// 注意：派生密钥的输入（如 Argon2id 的输出 ikm）即便零化，也无法清除
// noble 内部可能缓存的副本——这是 JS 运行时的固有局限。这里的零化
// 是「尽力而为」的纵深防御，不是密码学保证。

/**
 * 用零覆写 Uint8Array。对不可写视图静默跳过。
 * 接受 undefined 也安全（便于在 finally 块里直接传。
 */
export function zeroize(buf: Uint8Array | null | undefined): void {
  if (!buf) return;
  try {
    buf.fill(0);
  } catch {
    /* 只读视图或 detached buffer，忽略 */
  }
}

// ========== 密钥包装 ==========

/** 用 KEK 包装 masterKey，产物存服务端 */
export async function wrapKey(kek: Uint8Array, key: Uint8Array): Promise<Ciphertext> {
  return encrypt(kek, key, 1);
}

/** 用 KEK 解封 masterKey；KEK 不对会抛错（AES-GCM 认证失败） */
export async function unwrapKey(kek: Uint8Array, wrapped: Ciphertext): Promise<Uint8Array> {
  return decrypt(kek, wrapped);
}

// ========== Recovery Code ==========
//
// v1 用的是 6 位纯数字（10^6 ≈ 2^20），配上比主密码更弱的 KDF 参数，
// 拿到数据库的人可以直接离线穷举出 masterKey——整套 E2EE 的最短板。
//
// v2 改为 10 位 Crockford Base32（32^10 ≈ 2^50），并与主密码共用同一套
// 强 KDF 参数。展示时按 XXXXX-XXXXX 分组，方便用户抄写。

/** Crockford Base32：去掉了容易混淆的 I / L / O / U */
const RECOVERY_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const RECOVERY_LENGTH = 10;

/**
 * 生成恢复码，形如 `A7K2M-9PQR3`。
 *
 * 256 能被 32 整除，所以按字节取模不引入偏置。
 */
export function generateRecoveryCode(): string {
  const bytes = randomBytes(RECOVERY_LENGTH);
  let code = '';
  for (let i = 0; i < RECOVERY_LENGTH; i++) {
    code += RECOVERY_ALPHABET[bytes[i]! % 32];
  }
  return `${code.slice(0, 5)}-${code.slice(5)}`;
}

/**
 * 规范化用户输入的恢复码：去掉分隔符、转大写，并按 Crockford 约定
 * 把易混字符纠正回去（O→0，I/L→1）。
 *
 * 派生前必须调用，否则用户抄错一个字形就解不开。
 */
export function normalizeRecoveryCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}

/** 判断规范化后的恢复码是否形如合法的 v2 恢复码 */
export function isValidRecoveryCode(input: string): boolean {
  const normalized = normalizeRecoveryCode(input);
  if (normalized.length !== RECOVERY_LENGTH) return false;
  for (const ch of normalized) {
    if (!RECOVERY_ALPHABET.includes(ch)) return false;
  }
  return true;
}

// ========== 常量时间比较（防计时攻击）==========

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

// ========== 类型守卫 ==========

export function isCiphertext(x: unknown): x is Ciphertext {
  return (
    typeof x === 'object' &&
    x !== null &&
    typeof (x as Ciphertext).v === 'number' &&
    typeof (x as Ciphertext).k === 'number' &&
    typeof (x as Ciphertext).n === 'string' &&
    typeof (x as Ciphertext).c === 'string'
  );
}
