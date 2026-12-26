/**
 * 运行期运维策略：版本政策（server_config 覆盖 env）
 *
 * 为什么要有这一层：`FORCE_UPDATE_VERSION` / `MIN_CLIENT_VERSION` /
 * `RECOMMENDED_CLIENT_VERSION` 此前只能改 env 再重启容器。可「紧急把线上客户端
 * 强制升级到某一版」恰恰是**运行期**要做的动作——等一次维护窗口重启，
 * 等于让一个安全版本停在旧版上。现在这三个值可以在管理台改，立即生效。
 *
 * 优先级：server_config 里显式配置的值 > 环境变量。
 * 清空（写空串）= 回落到 env，而不是一条空值把策略打成「未配置」。
 *
 * 只读多写少，且表就一行级数据，这里不做缓存：策略变更必须立刻可见，
 * 缓存带来的「改了但没生效」排障成本远高于一次主键查询。
 */
import { getDb } from '../db.js';
import { config } from '../env.js';
import { logger } from '../logger.js';

export type PolicyKey = 'forceUpdateVersion' | 'minClientVersion' | 'recommendedClientVersion';

const DB_KEY: Record<PolicyKey, string> = {
  forceUpdateVersion: 'force_update_version',
  minClientVersion: 'min_client_version',
  recommendedClientVersion: 'recommended_client_version',
};

const ENV_KEY: Record<PolicyKey, string | null> = {
  forceUpdateVersion: config.forceUpdateVersion,
  minClientVersion: config.minClientVersion,
  recommendedClientVersion: config.recommendedClientVersion,
};

export interface UpdatePolicy {
  forceUpdateVersion: string | null;
  minClientVersion: string;
  recommendedClientVersion: string;
  /** 仅展示用（EOL 日期没有运行期入口，永远来自 env） */
  eolDateForV0: string | null;
  /** 每个字段当前生效值的来源，界面如实标注，避免「改了 env 不生效」的误判 */
  sources: Record<PolicyKey, 'db' | 'env'>;
}

export interface UpdatePolicyPatch {
  forceUpdateVersion?: string | null;
  minClientVersion?: string;
  recommendedClientVersion?: string;
}

export const SEMVER_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export class PolicyValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PolicyValidationError';
  }
}

function readDbValues(): Partial<Record<PolicyKey, string>> {
  try {
    const keys = Object.values(DB_KEY);
    const rows = getDb()
      .prepare(
        `SELECT key, value FROM server_config WHERE key IN (${keys.map(() => '?').join(',')})`
      )
      .all(...keys) as { key: string; value: string }[];
    const out: Partial<Record<PolicyKey, string>> = {};
    for (const row of rows) {
      if (row.value === '') continue;
      const key = (Object.keys(DB_KEY) as PolicyKey[]).find((k) => DB_KEY[k] === row.key);
      if (key) out[key] = row.value;
    }
    return out;
  } catch (err) {
    /**
     * 降级而不是抛：这份读取发生在**每个请求**的 version-check 上，
     * 库不可用/表不存在时抛错等于把版本政策查询放大成全站 500。
     * env 是可靠的基线（部署时必定有值），回落它保持既有行为不变；
     * 写入路径不降级——写失败必须让调用方知道。
     */
    logger.warn({ err }, '读取版本政策覆盖失败，回落环境变量');
    return {};
  }
}

export function getUpdatePolicy(): UpdatePolicy {
  const db = readDbValues();
  const pick = (k: PolicyKey): { value: string | null; source: 'db' | 'env' } => {
    const fromDb = db[k];
    if (fromDb !== undefined) return { value: fromDb, source: 'db' };
    return { value: ENV_KEY[k], source: 'env' };
  };
  const force = pick('forceUpdateVersion');
  const min = pick('minClientVersion');
  const rec = pick('recommendedClientVersion');
  return {
    forceUpdateVersion: force.value,
    minClientVersion: min.value ?? '0.0.0',
    recommendedClientVersion: rec.value ?? config.serverVersion,
    eolDateForV0: config.eolDateForV0 ?? null,
    sources: {
      forceUpdateVersion: force.source,
      minClientVersion: min.source,
      recommendedClientVersion: rec.source,
    },
  };
}

function assertSemver(key: PolicyKey, value: string): void {
  if (!SEMVER_RE.test(value)) {
    throw new PolicyValidationError(`${key} 不是合法版本号：${value}`);
  }
}

export function setUpdatePolicy(patch: UpdatePolicyPatch): UpdatePolicy {
  const db = getDb();
  const write = (key: PolicyKey, value: string | null) => {
    const dbKey = DB_KEY[key];
    if (value === null || value === '') {
      // 清空 = 回落 env：删掉覆盖行，而不是写一条空值
      db.prepare(`DELETE FROM server_config WHERE key = ?`).run(dbKey);
      return;
    }
    assertSemver(key, value);
    db.prepare(
      `INSERT INTO server_config (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ).run(dbKey, value, new Date().toISOString());
  };
  const txn = db.transaction(() => {
    if (patch.forceUpdateVersion !== undefined)
      write('forceUpdateVersion', patch.forceUpdateVersion);
    if (patch.minClientVersion !== undefined) write('minClientVersion', patch.minClientVersion);
    if (patch.recommendedClientVersion !== undefined) {
      write('recommendedClientVersion', patch.recommendedClientVersion);
    }
  });
  txn();
  return getUpdatePolicy();
}
