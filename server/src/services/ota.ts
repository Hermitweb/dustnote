/**
 * Android 热更新（OTA）服务层：清单里的 bundle 条目 + 运行期开关。
 *
 * 为什么要服务端把关（客户端自己会验签，这里不是信任边界，是「别发出自相矛盾的清单」）：
 *   - 包文件与 meta 必须是同一次构建的产物。只替换了一半（或传输中断）时，
 *     客户端拿到的 hash 与签名对不上，逐台设备下载完再失败——白耗流量。
 *   - 开关写在 server_config：出问题时管理台一键停发，不必改 env 重启容器。
 *
 * 信任模型不变：包的完整性由客户端用内置公钥验签保证，服务器被攻破也签不出可加载的包。
 */

import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { getDb } from '../db.js';
import { config } from '../env.js';
import { logger } from '../logger.js';
import { SEMVER_RE } from './server-policy.js';

/** 包文件与 meta 的固定文件名（宿主 /downloads/ 目录下，单槽位：后放的覆盖先放的） */
export const OTA_BUNDLE_FILE = 'dustnote-android.bundle';
export const OTA_META_FILE = 'dustnote-android.bundle.json';

// 与 update-manifest.ts 同一个托管目录（compose 只读挂载 /opt/dustnote-downloads）
const DOWNLOADS_DIR = process.env.DOWNLOADS_DIR ?? '/app/web-dist/downloads';
const META_MAX_BYTES = 16 * 1024;
const DB_KEY = 'ota_enabled';

/** ECDSA P-256 / SHA-256 的 DER 签名：70~72 字节，base64 后不超过 100 字符 */
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const OtaMetaSchema = z.object({
  version: z.string().regex(SEMVER_RE),
  runtimeVersion: z.string().regex(/^[a-f0-9]{8,64}$/),
  hash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  signature: z
    .string()
    .regex(BASE64_RE)
    .refine((s) => {
      const bytes = Buffer.from(s, 'base64');
      return bytes.length >= 70 && bytes.length <= 144 && bytes.toString('base64') === s;
    }, 'signature 不是合法的 ECDSA DER 签名'),
  algorithm: z.literal('ecdsa-p256-sha256'),
});

export interface OtaBundleInfo {
  url: string;
  hash: string;
  size: number;
  version: string;
  runtimeVersion: string;
  signature: string;
  algorithm: 'ecdsa-p256-sha256';
}

export interface OtaStatus {
  enabled: boolean;
  /** 开关当前生效值的来源 */
  source: 'db' | 'env';
  /** 当前会下发的包；未就绪（文件缺失 / meta 非法 / hash 对不上 / 开关关闭）时为 null */
  bundle: OtaBundleInfo | null;
  /** bundle 为 null 时的原因，管理台如实展示，免得「放了文件怎么没生效」靠猜 */
  problem: string | null;
}

// ========== 文件哈希（mtime + size 指纹缓存，同版本覆盖产物后自动重算） ==========

const hashCache = new Map<string, { mtimeMs: number; size: number; hash: string; bytes: number }>();

/**
 * 单次 openSync 之后 stat 与 read 都落在同一个 fd 上（CodeQL #16 file-system-race）：
 * 分三次寻径会把「旧文件的 mtime/size」与「新文件的 hash」拼在一起。
 */
function readAndHash(path: string): { hash: string; size: number } | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  try {
    const stat = fstatSync(fd);
    const cached = hashCache.get(path);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return { hash: cached.hash, size: stat.size };
    }
    const buf = readFileSync(fd);
    const hash = `sha256:${createHash('sha256').update(buf).digest('hex')}`;
    hashCache.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, hash, bytes: buf.length });
    return { hash, size: stat.size };
  } finally {
    closeSync(fd);
  }
}

// ========== 开关 ==========

function readOverride(): string | undefined {
  try {
    // 与 server-policy.readDbValues 同一种读法（.all）：表不存在 / 库不可用时
    // 由 catch 兜住，行为与版本政策一致
    const rows = getDb().prepare(`SELECT value FROM server_config WHERE key = ?`).all(DB_KEY) as {
      value: string;
    }[];
    const value = rows[0]?.value;
    return value === '' ? undefined : value;
  } catch (err) {
    // 降级而不是抛：这份读取发生在每个 update-manifest 请求上，库不可用时抛错
    // 等于把清单查询放大成全站 500；env 是可靠的基线。
    logger.warn({ err }, '读取热更新开关失败，回落环境变量');
    return undefined;
  }
}

export function getOtaPolicy(): { enabled: boolean; source: 'db' | 'env' } {
  const fromDb = readOverride();
  if (fromDb === 'true') return { enabled: true, source: 'db' };
  if (fromDb === 'false') return { enabled: false, source: 'db' };
  return { enabled: config.androidOtaEnabled !== false, source: 'env' };
}

export function setOtaEnabled(enabled: boolean): OtaStatus {
  getDb()
    .prepare(
      `INSERT INTO server_config (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(DB_KEY, enabled ? 'true' : 'false', new Date().toISOString());
  return getOtaStatus();
}

// ========== 包 ==========

/** 读包文件 + meta 并做一致性校验；任何一步不满足都返回 undefined（省略优于输出非法值） */
export function getOtaBundle(): OtaBundleInfo | undefined {
  const bundlePath = join(DOWNLOADS_DIR, OTA_BUNDLE_FILE);
  const metaPath = join(DOWNLOADS_DIR, OTA_META_FILE);

  let file: ReturnType<typeof readAndHash>;
  try {
    file = readAndHash(bundlePath);
  } catch (err) {
    logger.warn({ err }, '读取热更新包失败');
    return undefined;
  }
  if (!file) return undefined;

  let metaRaw: Buffer;
  try {
    metaRaw = readFileSync(metaPath);
  } catch {
    return undefined;
  }
  if (metaRaw.length > META_MAX_BYTES) {
    logger.warn({ path: metaPath, bytes: metaRaw.length }, '热更新 meta 过大，忽略');
    return undefined;
  }

  let meta: z.infer<typeof OtaMetaSchema>;
  try {
    const parsed = OtaMetaSchema.safeParse(JSON.parse(metaRaw.toString('utf8')));
    if (!parsed.success) {
      logger.warn({ issues: parsed.error.issues }, '热更新 meta 非法，忽略');
      return undefined;
    }
    meta = parsed.data;
  } catch (err) {
    logger.warn({ err }, '热更新 meta 不是合法 JSON，忽略');
    return undefined;
  }

  // meta 与包必须是同一次构建：hash 对不上说明只替换了一半
  if (meta.hash !== file.hash) {
    logger.warn(
      { metaHash: meta.hash, fileHash: file.hash },
      '热更新包与 meta 的 hash 不一致（只替换了一半？），拒绝下发'
    );
    return undefined;
  }

  return {
    url: `${config.webOrigin}/downloads/${OTA_BUNDLE_FILE}`,
    hash: file.hash,
    size: file.size,
    version: meta.version,
    runtimeVersion: meta.runtimeVersion,
    signature: meta.signature,
    algorithm: 'ecdsa-p256-sha256',
  };
}

/** 管理台用：开关 + 当前会下发的包 + 不可用原因 */
export function getOtaStatus(): OtaStatus {
  const policy = getOtaPolicy();
  const bundle = getOtaBundle();
  if (!policy.enabled) {
    return { ...policy, bundle: null, problem: 'disabled' };
  }
  if (!bundle) {
    return { ...policy, bundle: null, problem: 'bundle_missing_or_invalid' };
  }
  return { ...policy, bundle, problem: null };
}
