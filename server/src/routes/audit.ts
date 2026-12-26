/**
 * 审计写入的唯一出口
 *
 * 此前每条路由各自 `INSERT INTO audit_log`，列顺序与 ip_hash 口径靠抄。
 管理台要记「谁改了什么」，与用户登录事件必须落在同一张表、同一套口径里，
 所以先把写入收成一个函数，再由管理台与（后续）各路由复用。
 */
import type { Request } from 'express';
import { getDb } from '../db.js';
import { ipHash } from '../auth/ip-hash.js';

export interface AuditEntry {
  event: string;
  userId?: string | null;
  deviceId?: string | null;
  ip?: string | null;
  /** 结构化补充信息（对象会序列化；敏感值不要放） */
  meta?: Record<string, unknown>;
}

export function recordAudit(entry: AuditEntry, req?: Request): void {
  const ip = entry.ip ?? req?.ip ?? null;
  getDb()
    .prepare(
      `INSERT INTO audit_log (user_id, device_id, event, ip_hash, meta)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(
      entry.userId ?? null,
      entry.deviceId ?? null,
      entry.event,
      ip ? ipHash(req ?? ({ ip } as Request)) : null,
      entry.meta ? JSON.stringify(entry.meta) : null
    );
}
