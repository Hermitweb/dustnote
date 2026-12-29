/**
 * 跨端功能配置与操作状态服务（client_state 表）
 *
 * 每用户一份文档：settings（功能开关）+ state（操作状态），version 单调递增做乐观锁。
 * 任何一端（客户端路由 / 管理台）修改都走 patchClientState：
 * - baseVersion 与当前版本不一致 → ClientStateConflictError（路由返回 409 + current）
 * - 成功落库后通过 sync-ws 广播 `state_changed`，其他端立即拉取
 */
import { z } from 'zod';
import { getDb } from '../db.js';
import { broadcastStateChanged } from './sync-ws.js';

export type ClientStateValue = string | number | boolean | null;

export interface ClientStateDoc {
  version: number;
  updatedAt: string | null;
  updatedBy: string;
  settings: Record<string, ClientStateValue>;
  state: Record<string, ClientStateValue>;
}

export interface ClientStatePatchInput {
  settings?: Record<string, ClientStateValue>;
  state?: Record<string, ClientStateValue>;
}

const ValueSchema = z.union([z.boolean(), z.string().max(512), z.number().finite(), z.null()]);
const RecordSchema = z
  .record(z.string().max(64), ValueSchema)
  .refine((obj) => Object.keys(obj).length <= 64, { message: 'too_many_keys' });

/** 已知功能开关的取值约束：必须是布尔（null 表示删除该开关） */
const SettingsSchema = RecordSchema.superRefine((obj, ctx) => {
  for (const key of ['allowScreenshot', 'diagnosticsEnabled', 'reducedMotion']) {
    if (key in obj) {
      const v = obj[key];
      if (v !== null && typeof v !== 'boolean') {
        ctx.addIssue({ code: 'custom', message: 'invalid_setting_type', path: [key] });
      }
    }
  }
});

/** 路由/管理台共用的 PATCH 入参校验 */
export const ClientStatePatchSchema = z.object({
  baseVersion: z.number().int().min(0).optional(),
  settings: SettingsSchema.optional(),
  state: RecordSchema.optional(),
});

export class ClientStateConflictError extends Error {
  override readonly name = 'ClientStateConflictError';
  constructor(public readonly current: ClientStateDoc) {
    super('version_mismatch');
  }
}

interface ClientStateRow {
  version: number;
  settings_json: string;
  state_json: string;
  updated_by: string;
  updated_at: string;
}

function safeParseRecord(raw: string): Record<string, ClientStateValue> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, ClientStateValue> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v === null || typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number') {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** 读取用户文档；无记录时返回 version=0 的空文档（不自动建行） */
export function getClientState(userId: string): ClientStateDoc {
  const row = getDb()
    .prepare(
      `SELECT version, settings_json, state_json, updated_by, updated_at
       FROM client_state WHERE user_id = ?`
    )
    .get(userId) as ClientStateRow | undefined;
  if (!row) {
    return { version: 0, updatedAt: null, updatedBy: 'server', settings: {}, state: {} };
  }
  return {
    version: row.version,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
    settings: safeParseRecord(row.settings_json),
    state: safeParseRecord(row.state_json),
  };
}

export interface PatchClientStateOptions {
  /** 乐观锁基线；缺省为无条件写（管理台覆盖） */
  baseVersion?: number | undefined;
  /** 最后修改来源：设备 id / 'admin' / 'server' */
  updatedBy: string;
  /** 是否通过 WS 广播（测试/批量场景可关） */
  broadcast?: boolean;
}

/**
 * 合并写入并递增版本。settings 中值为 null 表示删除开关；state 中 null 为有效值。
 * 冲突时抛 ClientStateConflictError（携带服务端当前文档，客户端据此重放本地补丁）。
 */
export function patchClientState(
  userId: string,
  patch: ClientStatePatchInput,
  opts: PatchClientStateOptions
): ClientStateDoc {
  const db = getDb();
  const run = db.transaction((): ClientStateDoc => {
    const current = getClientState(userId);
    if (opts.baseVersion !== undefined && opts.baseVersion !== current.version) {
      throw new ClientStateConflictError(current);
    }
    const settings: Record<string, ClientStateValue> = { ...current.settings };
    for (const [k, v] of Object.entries(patch.settings ?? {})) {
      if (v === null) delete settings[k];
      else settings[k] = v;
    }
    const state: Record<string, ClientStateValue> = { ...current.state, ...(patch.state ?? {}) };
    const nextVersion = current.version + 1;
    const updatedAt = new Date().toISOString();
    const settingsJson = JSON.stringify(settings);
    const stateJson = JSON.stringify(state);

    if (current.version === 0) {
      db.prepare(
        `INSERT INTO client_state (user_id, version, settings_json, state_json, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           version = excluded.version,
           settings_json = excluded.settings_json,
           state_json = excluded.state_json,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      ).run(userId, nextVersion, settingsJson, stateJson, opts.updatedBy, updatedAt);
    } else {
      const info = db
        .prepare(
          `UPDATE client_state
           SET version = ?, settings_json = ?, state_json = ?, updated_by = ?, updated_at = ?
           WHERE user_id = ? AND version = ?`
        )
        .run(
          nextVersion,
          settingsJson,
          stateJson,
          opts.updatedBy,
          updatedAt,
          userId,
          current.version
        );
      if (info.changes === 0) throw new ClientStateConflictError(getClientState(userId));
    }
    return { version: nextVersion, updatedAt, updatedBy: opts.updatedBy, settings, state };
  });

  const doc = run();
  if (opts.broadcast !== false) {
    broadcastStateChanged(userId, {
      version: doc.version,
      updatedAt: doc.updatedAt ?? new Date().toISOString(),
      updatedBy: doc.updatedBy,
    });
  }
  return doc;
}

/** 管理台读取：校验目标用户存在后返回文档（不存在返回 null） */
export function getClientStateForAdmin(rawUserId: string): ClientStateDoc | null {
  const user = getDb().prepare('SELECT id FROM users WHERE id = ?').get(rawUserId) as
    | { id: string }
    | undefined;
  if (!user) return null;
  return getClientState(user.id);
}

/** 管理台修改（服务端修改入口）：校验用户存在后写入并广播；不存在返回 null */
export function patchClientStateForAdmin(
  rawUserId: string,
  patch: ClientStatePatchInput,
  opts?: { baseVersion?: number | undefined }
): ClientStateDoc | null {
  const user = getDb().prepare('SELECT id FROM users WHERE id = ?').get(rawUserId) as
    | { id: string }
    | undefined;
  if (!user) return null;
  return patchClientState(user.id, patch, {
    ...(opts?.baseVersion !== undefined ? { baseVersion: opts.baseVersion } : {}),
    updatedBy: 'admin',
  });
}
