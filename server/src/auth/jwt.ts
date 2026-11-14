/**
 * 标准 JWT 工具（支持 EdDSA / Ed25519 与 HS256 双算法）
 *
 * 签名算法选择（启动时一次性决定，不随请求变化）：
 *   1. 配置了 JWT_PRIVATE_KEY + JWT_PUBLIC_KEY → EdDSA（Ed25519，非对称）
 *      优势：私钥只在服务端，即使密钥泄露也无法签发新 token；
 *            公钥可分发给客户端 / 网关做离线验签。
 *   2. 否则回退到 JWT_SECRET → HS256（HMAC-SHA256，对称）
 *      保持向后兼容，迁移期间旧 token 仍可验签。
 *
 * 单用户无注册系统：access token 短期（15min），refresh token 长期（30d）
 *
 * 安全说明：
 * - EdDSA 使用 Node.js crypto.sign/verify（原生 Ed25519，无第三方依赖）
 * - HS256 使用 timingSafeEqual 恒定时间比较，防时序攻击
 * - verifyToken 同时支持两种算法（按 header.alg 分发），平滑迁移
 */

import {
  createHmac,
  createHash,
  randomBytes,
  timingSafeEqual,
  sign as cryptoSign,
  verify as cryptoVerify,
  createPrivateKey,
  createPublicKey,
  type KeyObject,
} from 'node:crypto';
import { config } from '../env.js';
import { logger } from '../logger.js';

// 有效期走 env（ACCESS_TTL_SECONDS / REFRESH_TTL_SECONDS），默认值与原硬编码一致
const ACCESS_TTL_S = config.accessTtlSeconds;
const REFRESH_TTL_S = config.refreshTtlSeconds;

// ========== 算法选择 ==========

type JwtAlgorithm = 'EdDSA' | 'HS256';

function resolveAlgorithm(): {
  alg: JwtAlgorithm;
  privateKey?: KeyObject;
  publicKey?: KeyObject;
} {
  // 优先 EdDSA：需要同时配置私钥和公钥
  if (config.jwtPrivateKey && config.jwtPublicKey) {
    try {
      const privateKey = createPrivateKey(config.jwtPrivateKey);
      const publicKey = createPublicKey(config.jwtPublicKey);
      return { alg: 'EdDSA', privateKey, publicKey };
    } catch (err) {
      logger.warn({ err }, 'JWT_PRIVATE_KEY/JWT_PUBLIC_KEY 解析失败，回退到 HS256');
    }
  }
  return { alg: 'HS256' };
}

const resolved = resolveAlgorithm();
const ACTIVE_ALG = resolved.alg;
const ED25519_PRIVATE_KEY = resolved.privateKey;
const ED25519_PUBLIC_KEY = resolved.publicKey;

const JWT_HEADER_EDDSA = JSON.stringify({ alg: 'EdDSA', typ: 'JWT' });
const JWT_HEADER_HS256 = JSON.stringify({ alg: 'HS256', typ: 'JWT' });

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString('base64url');
}

function fromB64url(s: string): Buffer {
  return Buffer.from(s, 'base64url');
}

// ========== 签名 ==========

/** EdDSA 签名（Ed25519）—— Node.js crypto.sign(null, ...) 即 Ed25519 */
function signEdDSA(input: string): string {
  // cryptoSign 的算法参数对 Ed25519 必须为 null（由 key 推断）
  const sig = cryptoSign(null, Buffer.from(input), ED25519_PRIVATE_KEY!);
  return sig.toString('base64url');
}

/** HS256 签名（HMAC-SHA256） */
function signHS256(input: string): string {
  return createHmac('sha256', config.jwtSecret).update(input).digest('base64url');
}

/** 按当前激活算法签名 */
function sign(input: string): string {
  return ACTIVE_ALG === 'EdDSA' ? signEdDSA(input) : signHS256(input);
}

export interface JwtPayload {
  sub: string; // userId
  device: string; // deviceId
  type: 'access' | 'refresh';
  iat: number;
  exp: number;
  jti: string;
}

function issueToken(
  userId: string,
  deviceId: string,
  type: 'access' | 'refresh',
  ttl: number
): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: JwtPayload = {
    sub: userId,
    device: deviceId,
    type,
    iat: now,
    exp: now + ttl,
    jti: randomBytes(16).toString('hex'),
  };
  const header = b64url(ACTIVE_ALG === 'EdDSA' ? JWT_HEADER_EDDSA : JWT_HEADER_HS256);
  const body = b64url(JSON.stringify(payload));
  const signature = sign(`${header}.${body}`);
  return `${header}.${body}.${signature}`;
}

export function issueAccessToken(userId: string, deviceId: string): string {
  return issueToken(userId, deviceId, 'access', ACCESS_TTL_S);
}

export function issueRefreshToken(userId: string, deviceId: string): string {
  return issueToken(userId, deviceId, 'refresh', REFRESH_TTL_S);
}

/**
 * 计算 refresh token 的 SHA-256 哈希（hex），用于持久化到 devices.refresh_token_hash。
 *
 * 设备吊销机制依赖此哈希：签发 refresh token 时写入其哈希；吊销时清空；
 * /auth/refresh 时校验传入 token 的哈希是否等于库中存储值。
 * 仅存哈希而非明文，库泄露后无法直接还原 refresh token。
 */
export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** 恒定时间比较两个 hex 哈希字符串（长度不等直接返回 false） */
export function safeEqualHash(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}

// ========== 验签 ==========

/** 验证 EdDSA 签名 */
function verifyEdDSA(input: string, signatureB64: string): boolean {
  try {
    const sigBuf = Buffer.from(signatureB64, 'base64url');
    return cryptoVerify(null, Buffer.from(input), ED25519_PUBLIC_KEY!, sigBuf);
  } catch {
    return false;
  }
}

/** 验证 HS256 签名（恒定时间比较） */
function verifyHS256(input: string, signatureB64: string): boolean {
  const expected = signHS256(input);
  const sigBuf = Buffer.from(signatureB64);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return false;
  return timingSafeEqual(sigBuf, expBuf);
}

export function verifyToken(token: string): JwtPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts as [string, string, string];

  // 验证 header 并按 alg 分发
  let alg: JwtAlgorithm | null = null;
  try {
    const decodedHeader = JSON.parse(fromB64url(header).toString()) as {
      alg?: string;
      typ?: string;
    };
    if (decodedHeader.typ !== 'JWT') return null;
    if (decodedHeader.alg === 'EdDSA') alg = 'EdDSA';
    else if (decodedHeader.alg === 'HS256') alg = 'HS256';
    else return null;
  } catch {
    return null;
  }

  const input = `${header}.${body}`;
  // 拒绝 alg=none 及算法降级攻击：只接受配置支持的算法
  let sigValid: boolean;
  if (alg === 'EdDSA') {
    // 仅当服务端配置了 EdDSA 公钥时才接受 EdDSA token
    if (!ED25519_PUBLIC_KEY) return null;
    sigValid = verifyEdDSA(input, signature);
  } else {
    // HS256：迁移期需兼容旧 HS256 token（有测试锁定此行为），故 EdDSA 部署仍接受 HS256；
    // 但 fail-closed——若 JWT_SECRET 未配置（如 EdDSA-only 部署），createHmac 会抛错，
    // 这里捕获后拒绝而非 500。
    try {
      sigValid = verifyHS256(input, signature);
    } catch {
      return null;
    }
  }
  if (!sigValid) return null;

  try {
    const payload = JSON.parse(fromB64url(body).toString()) as JwtPayload;
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    if (payload.type !== 'access' && payload.type !== 'refresh') return null;
    return payload;
  } catch {
    return null;
  }
}

export const ACCESS_TTL = ACCESS_TTL_S;
export const REFRESH_TTL = REFRESH_TTL_S;

/** 当前激活的签名算法（供启动日志 / 健康检查使用） */
export const ACTIVE_ALGORITHM: JwtAlgorithm = ACTIVE_ALG;
