/**
 * 小程序 WebCrypto 回退：安全随机源
 *
 * 背景：微信小程序运行时（含开发者工具）不提供 Web Crypto API——
 * crypto.subtle / crypto.getRandomValues 均不存在（实测 SDK 3.16.2 亦如此），
 * 只有 wx.getUserCryptoManager().getRandomValues() / wx.getRandomValues()
 * 能生成密码学安全随机数，且是异步 API。
 *
 * 本模块：
 * 1. 启动时用 wx 安全随机 API 预填充一个随机池（异步，容量 1024B）
 * 2. 通过 shared 的 setSecureRandomSource 注入同步取用函数，
 *    使 shared/crypto.ts 的 randomBytes 在无 WebCrypto 环境下也能工作
 * 3. 池剩余不足时后台续池（wx API 单次上限 1024 字节）
 *
 * 必须在应用入口最先引入（app.tsx 顶部），保证任何加密操作前已就绪。
 */

import { setSecureRandomSource, setUniquenessRandomSource } from '@dustnote/shared';

/** wx getRandomValues 单次请求上限 */
const POOL_CAPACITY = 1024;
/** 池剩余低于该阈值时后台续池 */
const REFILL_THRESHOLD = 128;

let pool: Uint8Array = new Uint8Array(POOL_CAPACITY);
let poolPos = POOL_CAPACITY; // 初始为空
let filling = false;

/** wx 安全随机 API 返回体（只声明本模块用到的字段） */
interface WxRandomResult {
  randomValues?: ArrayBuffer | Uint8Array;
  random?: ArrayBuffer | Uint8Array;
}

interface WxRandomOptions {
  length: number;
  success: (res: WxRandomResult) => void;
  fail: (err: unknown) => void;
}

interface WxCryptoManager {
  getRandomValues(opts: WxRandomOptions): void;
}

/** 微信运行时的最小形状：只声明本模块用到的两个方法 */
interface WxLike {
  getUserCryptoManager?: () => WxCryptoManager;
  getRandomValues?: (opts: WxRandomOptions) => void;
}

function getWx(): WxLike | undefined {
  return (globalThis as unknown as { wx?: WxLike }).wx;
}

/** 通过 wx 安全随机 API 异步获取 length 字节 */
function wxFetchRandomBytes(length: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const wx = getWx();
    if (!wx) {
      reject(new Error('wx 不可用，无法获取安全随机数'));
      return;
    }
    const onSuccess = (res: WxRandomResult) => {
      const buf = res && (res.randomValues ?? res.random);
      if (!buf) {
        reject(new Error('getRandomValues 未返回数据'));
        return;
      }
      const out = new Uint8Array(buf);
      // 校验长度：短填会让池"看似就绪实则不足"，必须视为失败，避免静默降级
      if (out.length !== length) {
        reject(new Error(`getRandomValues 返回长度不足(${out.length}<${length})`));
        return;
      }
      resolve(out);
    };
    const onFail = (err: unknown) => reject(err);
    // 用 const 箭头而不是函数声明：hoisted function 会被 TS 当成「可能在 !wx
    // 守卫之前调用」，从而丢掉守卫的 narrowing；箭头在守卫之后才创建。
    const fallback = (): void => {
      try {
        if (wx.getRandomValues) {
          wx.getRandomValues({ length, success: onSuccess, fail: onFail });
        } else {
          onFail(new Error('当前环境无 wx 安全随机 API'));
        }
      } catch (err) {
        onFail(err);
      }
    };
    try {
      // 优先官方推荐 UserCryptoManager，失败回退 wx.getRandomValues
      const mgr = wx.getUserCryptoManager ? wx.getUserCryptoManager() : null;
      if (mgr && typeof mgr.getRandomValues === 'function') {
        mgr.getRandomValues({ length, success: onSuccess, fail: () => fallback() });
      } else {
        fallback();
      }
    } catch {
      fallback();
    }
  });
}

/** 异步续池（保留旧池，失败不影响已有数据） */
async function refillPool(): Promise<void> {
  if (filling) return;
  filling = true;
  try {
    const fresh = await wxFetchRandomBytes(POOL_CAPACITY);
    pool = fresh;
    poolPos = 0;
    poolEverFilled = true;
    notifyPoolReady();
  } catch {
    /* 保留旧池 */
  } finally {
    filling = false;
  }
}

/** 池是否至少成功填充过一次(真机上 wx 安全随机 API 可用的标志) */
let poolEverFilled = false;

/**
 * 池就绪的等待者。ensureRandomReady 注册一个回调，续池成功时统一唤醒。
 *
 * 为什么不是轮询：原来是 `setInterval(..., 100)` 每 100ms 醒一次去读一个布尔量，
 * 最坏要空转 80 次才超时——纯属把「等一个事件」写成「反复查一个状态」。
 * 池填充是异步事件，事件驱动才是对的形状：成功即唤醒，失败仍由超时兜底。
 */
const poolReadyWaiters = new Set<() => void>();

function notifyPoolReady(): void {
  if (!poolEverFilled) return;
  const waiters = [...poolReadyWaiters];
  poolReadyWaiters.clear();
  for (const wake of waiters) {
    try {
      wake();
    } catch {
      /* 等待者回调异常不得影响池状态与其他等待者 */
    }
  }
}

/**
 * 等待安全随机池就绪(供密钥材料生成前调用)。
 * masterKey/盐/shareKey 属长期密钥材料,绝不允许落到时间戳+Math.random
 * 的本地兜底——必须在池就绪后生成。超时抛错而非静默降级。
 * (GCM IV 允许降级:随机池仅保证唯一性要求,由 randomBytes 路径处理。)
 */
export function ensureRandomReady(timeoutMs = 8000): Promise<void> {
  if (poolEverFilled) return Promise.resolve();
  // 浏览器/H5 运行时自带同步的 crypto.getRandomValues（密码学安全），
  // randomBytes 直接走该原生路径，无需等待 wx 随机池；wx API 在 H5 不存在，
  // 若不短路这里，H5 端所有长期密钥材料生成都会超时失败。
  if (typeof globalThis.crypto?.getRandomValues === 'function') return Promise.resolve();
  return new Promise((resolve, reject) => {
    let settled = false;
    // onReady 与超时回调互相引用（onReady 里 clearTimeout(timer)）；timer 在
    // 本 executor 内同步赋值，两个回调都只在之后被调用，运行期不会踩 TDZ。
    const onReady = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      poolReadyWaiters.delete(onReady);
      resolve();
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      poolReadyWaiters.delete(onReady);
      reject(new Error('安全随机池未就绪(请检查网络/微信版本),已取消密钥操作'));
    }, timeoutMs);
    poolReadyWaiters.add(onReady);
  });
}

/**
 * 同步从池中取 n 字节（单次请求不得超过池容量）。
 *
 * 只有强语义：池耗尽即抛。密钥材料绝不降级。
 *
 * 这条分界以前只写在注释里、靠调用方自觉先 await ensureRandomReady()；后来改成
 * 一个布尔参数（randomBytes(n, {uniquenessOnly})），设计上是收紧了，但污点图没变——
 * 两条分支的返回值汇成同一个变量，Math.random 照样能流到 deriveSecrets 的盐，
 * 所以 CodeQL #6/#7/#8 一条都没关。现在弱兜底单独注册给 setUniquenessRandomSource，
 * 只有 randomUniqueBytes（GCM 的 IV）看得见它：这里靠的是结构，不是自觉。
 */
function takeFromPool(n: number): Uint8Array {
  if (n > POOL_CAPACITY) {
    throw new Error('安全随机请求超过单次上限');
  }
  if (poolPos + n > pool.length) {
    // 开发者工具模拟器上 wx 安全随机 API 可能整体不可用（真机可用），池永远填不上。
    // 这时宁可让密钥生成失败：nonce 那类只要唯一性的请求由 shared 转去问唯一性源，
    // 不会走到这里来要弱字节。
    // 抛错而不是降级：shared 侧 randomBytes 会把它变成明确的生成失败，
    // 而 randomUniqueBytes 会改问唯一性源（同一个 localFallbackBytes）。
    throw new Error('安全随机池未就绪（wx 安全随机 API 不可用？），已拒绝生成弱随机密钥字节');
  }
  const out = new Uint8Array(n);
  out.set(pool.subarray(poolPos, poolPos + n));
  poolPos += n;
  // 剩余不足时后台续池，避免下次请求耗尽
  if (pool.length - poolPos < REFILL_THRESHOLD) {
    void refillPool();
  }
  return out;
}

// 计数器从一个随机起点开始，而不是 0。
//
// 为什么这算修 bug：兜底字节里前 12 位是「8B 毫秒时间戳 + 4B 递增计数器」，Math.random
// 只补 12 位之后的部分——也就是说 **AES-GCM 的 12 字节 IV 完全由时间戳+计数器决定**。
// 若计数器每次从 0 开始，那么「进程重启 + 时钟回拨到同一毫秒」会让两次进程产出逐字节相同
// 的 IV（已用现网算法实测复现：同毫秒下两次输出 123,192,44,200,153,1,0,0,1,0,0,0 完全一致）。
// GCM 下同一密钥重用 IV 是灾难级的，所以这里必须让它不可能自然撞车。
//
// 用 Math.random 定起点是正当的：它在这里只负责「不重复」，不负责保密——撞不撞由熵决定，
// 而 2^32 的起点空间把「同毫秒 + 同起点」压到约 2^-32。
let fallbackCounter = Math.floor(Math.random() * 0xffffffff);
/**
 * 池未就绪时的本地同步兜底：毫秒时间戳(8B) + 递增计数器(4B) + Math.random 补位。
 * 熵不足以产密钥，只保证「同一进程内不重复」。它唯一的出口是注册给 shared 的
 * setUniquenessRandomSource，因此只可能被 randomUniqueBytes（GCM 的 IV）取用；
 * 新增调用点请先想清楚：你要的是保密还是不撞车。
 */
function localFallbackBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  let v = Date.now();
  for (let i = 0; i < 8 && i < n; i++) {
    out[i] = v & 0xff;
    v = Math.floor(v / 256);
  }
  const c = ++fallbackCounter;
  for (let i = 8; i < 12 && i < n; i++) {
    out[i] = (c >> ((i - 8) * 8)) & 0xff;
  }
  for (let i = 12; i < n; i++) {
    out[i] = Math.floor(Math.random() * 256);
  }
  return out;
}

// 启动即预填充
void refillPool();

// 两个源分开注册：弱兜底绝不进 secure 通道，于是它在调用图上根本到不了密钥路径
setSecureRandomSource(takeFromPool);
setUniquenessRandomSource(localFallbackBytes);

// ========== crypto.getRandomValues 垫片 ==========
// randomBytes 的第一优先路径是 crypto.getRandomValues;若运行时有 crypto
// 对象但缺 getRandomValues(或注入顺序意外失效),在这里补上池化实现,
// 彻底杜绝「无安全随机源」类错误。
const gAny = globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } };
if (!gAny.crypto || typeof gAny.crypto.getRandomValues !== 'function') {
  const base = (gAny.crypto ?? {}) as object;
  gAny.crypto = Object.assign({}, base, {
    getRandomValues: (arr: Uint8Array): Uint8Array => {
      // 垫片对外就代表「安全随机源」，所以只有强语义：池耗尽即抛。
      // shared 的 randomUniqueBytes 抓到这个错后，才会去问唯一性源。
      arr.set(takeFromPool(arr.length));
      return arr;
    },
  });
}

// ========== TextEncoder / TextDecoder 垫片 ==========
// 部分真机基础库（如 vivo 低版本）不提供 TextEncoder/TextDecoder，
// 而 shared/crypto 的 UTF-8 编解码依赖它们。开发者工具模拟器有这两个
// 全局对象，因此该问题只在真机暴露。这里补纯 JS UTF-8 实现（无废弃 API）。
class TextEncoderShim {
  readonly encoding = 'utf-8';
  encode(input = ''): Uint8Array {
    const out: number[] = [];
    for (let i = 0; i < input.length; i++) {
      const cp = input.codePointAt(i)!;
      if (cp > 0xffff) i++; // 消费代理对
      if (cp <= 0x7f) {
        out.push(cp);
      } else if (cp <= 0x7ff) {
        out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
      } else if (cp <= 0xffff) {
        out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      } else {
        out.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 63),
          0x80 | ((cp >> 6) & 63),
          0x80 | (cp & 63)
        );
      }
    }
    return Uint8Array.from(out);
  }
}

class TextDecoderShim {
  decode(input?: ArrayBuffer | Uint8Array): string {
    const b =
      input instanceof Uint8Array ? input : input ? new Uint8Array(input) : new Uint8Array(0);
    let out = '';
    let i = 0;
    while (i < b.length) {
      const c = b[i]!;
      let cp: number;
      let len: number;
      if (c < 0x80) {
        cp = c;
        len = 1;
      } else if ((c & 0xe0) === 0xc0) {
        cp = c & 0x1f;
        len = 2;
      } else if ((c & 0xf0) === 0xe0) {
        cp = c & 0x0f;
        len = 3;
      } else if ((c & 0xf8) === 0xf0) {
        cp = c & 0x07;
        len = 4;
      } else {
        cp = 0xfffd;
        len = 1;
      }
      if (len > 1) {
        let valid = i + len <= b.length;
        for (let k = 1; valid && k < len; k++) {
          const cb = b[i + k]!;
          if ((cb & 0xc0) !== 0x80) valid = false;
          else cp = (cp << 6) | (cb & 63);
        }
        if (!valid) cp = 0xfffd;
      }
      out += String.fromCodePoint(cp);
      i += len;
    }
    return out;
  }
}

const g = globalThis as Record<string, unknown>;
if (typeof g.TextEncoder === 'undefined') g.TextEncoder = TextEncoderShim;
if (typeof g.TextDecoder === 'undefined') g.TextDecoder = TextDecoderShim;
