/**
 * 运维管理台 API（/api/v1/admin/*）
 *
 * 为什么存在：备份执行/恢复、用户与设备、分享、审计、诊断、配置这些「服务起来
 * 以后要做的操作」此前只有 SSH/CLI。用户要求运行期操作全部图形化，这就是那条
 * 要求的落地——管理台是网页，不是又一份命令行手册。
 *
 * 权限模型：独立 ADMIN_TOKEN（middleware/admin-auth.ts），与用户 JWT 无关。
 * 未配置 token 时整组路由 503，不会退化成「谁都能进」。
 *
 * 隐私边界：服务端本来就能看到密文与统计，管理台只做**聚合与脱敏**
 * （不列 password_hash / wrapped_master_key / 密文内容），并且每个写操作
 * 都写 audit_log，做到「谁改了什么」可追。
 */
import { Router, type Request, type Response } from 'express';
import { readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { getDb } from '../db.js';
import { config } from '../env.js';
import { logger } from '../logger.js';
import { register } from '../metrics.js';
import { activeConnections } from '../services/sync-ws.js';
import { purgeExpiredTrash, pruneAuditLog } from '../services/trash-cleanup.js';
import { runBackup } from '../scripts/backup.js';
import {
  BACKUP_NAME_RE,
  RestoreError,
  restoreBackup,
  verifyBackup,
} from '../services/backup-restore.js';
import {
  PolicyValidationError,
  getUpdatePolicy,
  setUpdatePolicy,
} from '../services/server-policy.js';
import { getOtaStatus, setOtaEnabled } from '../services/ota.js';
import { recordAudit } from './audit.js';

export const adminRouter = Router();

const backupDir = (): string => config.backupDir;

const num = (sql: string): number => {
  const row = getDb().prepare(sql).get() as { c: number } | undefined;
  return row?.c ?? 0;
};

/** 概览：所有数字都是聚合，不含任何用户内容 */
adminRouter.get('/admin/overview', async (_req: Request, res: Response) => {
  const db = getDb();
  let dbSize: number | null = null;
  try {
    dbSize = (await stat(config.dbPath)).size;
  } catch {
    dbSize = null;
  }
  let backups: string[] = [];
  let lastBackup: string | null = null;
  try {
    backups = (await readdir(backupDir()))
      .filter((f) => BACKUP_NAME_RE.test(f))
      .sort()
      .reverse();
    lastBackup = backups[0] ?? null;
  } catch {
    /* 备份目录不存在 = 还没备份过 */
  }
  const userRows = db
    .prepare(
      `SELECT u.id, u.created_at,
              (SELECT COUNT(*) FROM devices d WHERE d.user_id = u.id) AS device_count,
              (SELECT MAX(last_active_at) FROM devices d WHERE d.user_id = u.id) AS last_active,
              (SELECT COUNT(*) FROM notes n WHERE n.user_id = u.id AND n.deleted_at IS NULL) AS note_count
       FROM users u ORDER BY u.created_at DESC LIMIT 5`
    )
    .all();
  res.json({
    version: config.serverVersion,
    nodeEnv: config.nodeEnv,
    uptimeSeconds: Math.round(process.uptime()),
    dbSizeBytes: dbSize,
    counts: {
      users: num('SELECT COUNT(*) AS c FROM users'),
      devices: num('SELECT COUNT(*) AS c FROM devices'),
      notes: num('SELECT COUNT(*) AS c FROM notes WHERE deleted_at IS NULL'),
      trashedNotes: num('SELECT COUNT(*) AS c FROM notes WHERE deleted_at IS NOT NULL'),
      shares: num('SELECT COUNT(*) AS c FROM shares WHERE revoked = 0'),
      revokedShares: num('SELECT COUNT(*) AS c FROM shares WHERE revoked = 1'),
      auditEvents: num('SELECT COUNT(*) AS c FROM audit_log'),
      diagnostics: num('SELECT COUNT(*) AS c FROM diagnostics'),
    },
    realtime: { activeConnections: activeConnections() },
    backups: { total: backups.length, last: lastBackup },
    latestUsers: userRows,
  });
});

/** 生效配置：敏感值只报「是否设置」，不报内容 */
const SECRET_KEYS = new Set([
  'jwtSecret',
  'jwtPrivateKey',
  'jwtPublicKey',
  'adminToken',
  'backupEncryptionKey',
  'metricsToken',
  'sentryDsn',
  'fieldEncryptionKey',
]);
adminRouter.get('/admin/config', (_req: Request, res: Response) => {
  const view: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(config)) {
    if (SECRET_KEYS.has(k)) {
      view[k] = v ? { set: true } : { set: false };
    } else {
      view[k] = v;
    }
  }
  res.json({ config: view, canonicalServerUrl: config.serverPublicUrl });
});

/** Prometheus 文本透传（管理台「监控」页直接看，不必另开端口） */
adminRouter.get('/admin/metrics', async (_req: Request, res: Response) => {
  if (!config.metricsEnabled) {
    res.status(404).json({ error: 'metrics_disabled', message: 'METRICS_ENABLED 未开启' });
    return;
  }
  try {
    res.set('Content-Type', register.contentType);
    res.end(await register.metrics());
  } catch (err) {
    logger.error({ err }, 'admin metrics render failed');
    res.status(500).json({ error: 'metrics_unavailable' });
  }
});

adminRouter.get('/admin/backups', async (_req: Request, res: Response) => {
  let files: string[] = [];
  try {
    files = (await readdir(backupDir()))
      .filter((f) => BACKUP_NAME_RE.test(f))
      .sort()
      .reverse();
  } catch {
    files = [];
  }
  const items = [] as { name: string; size: number; mtime: string }[];
  for (const f of files) {
    try {
      const s = await stat(join(backupDir(), f));
      items.push({ name: f, size: s.size, mtime: s.mtime.toISOString() });
    } catch {
      /* 读取期间被滚动清理掉：跳过 */
    }
  }
  res.json({ dir: backupDir(), retention: config.backupRetention, backups: items });
});

adminRouter.post('/admin/backups', async (req: Request, res: Response) => {
  try {
    const path = await runBackup();
    recordAudit({ event: 'admin.backup_created', meta: { path } }, req);
    res.json({ ok: true, path });
  } catch (err) {
    logger.error({ err }, 'admin backup failed');
    res.status(500).json({ error: 'backup_failed' });
  }
});

adminRouter.get('/admin/backups/:name', async (req: Request, res: Response) => {
  const name = req.params.name ?? '';
  if (!BACKUP_NAME_RE.test(name)) {
    res.status(400).json({ error: 'invalid_name' });
    return;
  }
  const path = join(backupDir(), name);
  try {
    await stat(path);
  } catch {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  recordAudit({ event: 'admin.backup_downloaded', meta: { name } }, req);
  res.download(path, name);
});

adminRouter.delete('/admin/backups/:name', async (req: Request, res: Response) => {
  const name = req.params.name ?? '';
  if (!BACKUP_NAME_RE.test(name)) {
    res.status(400).json({ error: 'invalid_name' });
    return;
  }
  try {
    await unlink(join(backupDir(), name));
    recordAudit({ event: 'admin.backup_deleted', meta: { name } }, req);
    res.json({ ok: true });
  } catch {
    res.status(404).json({ error: 'not_found' });
  }
});

/**
 * 备份校验：只读打开 + integrity_check + schema 水位。
 * 恢复前必须先过这一关（路由层也再跑一次，不依赖前端是否调用过）。
 */
adminRouter.post('/admin/backups/:name/verify', async (req: Request, res: Response) => {
  const name = req.params.name ?? '';
  if (!BACKUP_NAME_RE.test(name)) {
    res.status(400).json({ error: 'invalid_name' });
    return;
  }
  try {
    const result = await verifyBackup(name);
    res.json(result);
  } catch (err) {
    if (err instanceof RestoreError && err.code === 'not_found') {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    if (err instanceof RestoreError && err.code === 'encryption_key_missing') {
      res.status(409).json({ error: 'encryption_key_missing', message: err.message });
      return;
    }
    logger.error({ err }, 'admin backup verify failed');
    res.status(500).json({ error: 'verify_failed' });
  }
});

/**
 * 备份恢复：把生产库替换成指定备份。全管理台最危险的操作，因此：
 * - 必须键入 `restore:<文件名>` 才算确认（防「点一下就覆盖生产库」）；
 * - 服务端内部再校验一次完整性与 schema 水位；
 * - 先给当前库做现场快照，任何一步失败都回滚；
 * - 全程审计。
 */
const RestoreSchema = z.object({ confirm: z.string().min(1).max(256) });
adminRouter.post('/admin/backups/:name/restore', async (req: Request, res: Response) => {
  const name = req.params.name ?? '';
  if (!BACKUP_NAME_RE.test(name)) {
    res.status(400).json({ error: 'invalid_name' });
    return;
  }
  const parsed = RestoreSchema.safeParse(req.body);
  if (!parsed.success || parsed.data.confirm !== `restore:${name}`) {
    res.status(400).json({
      error: 'confirm_required',
      message: `需要 confirm="restore:${name}" 才执行恢复`,
    });
    return;
  }
  try {
    const result = await restoreBackup(name);
    recordAudit(
      { event: 'admin.backup_restored', meta: { from: name, safetyBackup: result.safetyBackup } },
      req
    );
    res.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof RestoreError) {
      const status = err.code === 'not_found' ? 404 : 409;
      res.status(status).json({ error: err.code, message: err.message });
      return;
    }
    logger.error({ err }, 'admin backup restore failed');
    res.status(500).json({ error: 'restore_failed' });
  }
});

adminRouter.get('/admin/users', (_req: Request, res: Response) => {
  const rows = getDb()
    .prepare(
      `SELECT u.id, u.created_at, u.updated_at, u.kdf_version,
              (SELECT COUNT(*) FROM devices d WHERE d.user_id = u.id) AS device_count,
              (SELECT MAX(last_active_at) FROM devices d WHERE d.user_id = u.id) AS last_active,
              (SELECT COUNT(*) FROM notes n WHERE n.user_id = u.id AND n.deleted_at IS NULL) AS note_count,
              (SELECT COUNT(*) FROM shares s WHERE s.user_id = u.id AND s.revoked = 0) AS share_count
       FROM users u ORDER BY u.created_at DESC`
    )
    .all();
  res.json({ users: rows });
});

adminRouter.get('/admin/users/:id', (req: Request, res: Response) => {
  const id = req.params.id;
  const user = getDb()
    .prepare(`SELECT id, created_at, updated_at, kdf_version FROM users WHERE id = ?`)
    .get(id);
  if (!user) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const devices = getDb()
    .prepare(
      `SELECT id, name, platform, last_active_at, created_at,
              CASE WHEN refresh_token_hash IS NULL THEN 0 ELSE 1 END AS has_session
       FROM devices WHERE user_id = ? ORDER BY last_active_at DESC`
    )
    .all(id);
  res.json({ user, devices });
});

adminRouter.post('/admin/users/:id/devices/:deviceId/revoke', (req: Request, res: Response) => {
  const { id, deviceId } = req.params;
  if (!id || !deviceId) {
    res.status(400).json({ error: 'invalid_id' });
    return;
  }
  const info = getDb()
    .prepare(`UPDATE devices SET refresh_token_hash = NULL WHERE id = ? AND user_id = ?`)
    .run(deviceId, id);
  if (info.changes === 0) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  recordAudit({ event: 'admin.device_revoked', userId: id, deviceId: deviceId }, req);
  res.json({ ok: true });
});

const DeleteUserSchema = z.object({ confirm: z.literal('delete') });
adminRouter.delete('/admin/users/:id', (req: Request, res: Response) => {
  const id = req.params.id ?? '';
  if (!id) {
    res.status(400).json({ error: 'invalid_id' });
    return;
  }
  const parsed = DeleteUserSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'confirm_required', message: '需要 confirm=delete 才执行删除' });
    return;
  }
  const db = getDb();
  const info = db.transaction(() => {
    // audit_log 无外键，先做去标识化（与 account.ts 删除账户同口径）
    db.prepare(`UPDATE audit_log SET user_id = NULL, ip_hash = NULL WHERE user_id = ?`).run(id);
    return db.prepare(`DELETE FROM users WHERE id = ?`).run(id);
  })();
  if (info.changes === 0) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  recordAudit({ event: 'admin.user_deleted', userId: null, meta: { targetUserId: id } }, req);
  res.json({ ok: true });
});

adminRouter.get('/admin/shares', (_req: Request, res: Response) => {
  const rows = getDb()
    .prepare(
      `SELECT s.id, s.user_id, s.note_id, s.token, s.expires_at, s.view_count, s.revoked,
              s.created_at, s.password_hash IS NOT NULL AS has_password
       FROM shares s ORDER BY s.created_at DESC LIMIT 200`
    )
    .all();
  res.json({ shares: rows });
});

adminRouter.post('/admin/shares/:id/revoke', (req: Request, res: Response) => {
  const id = req.params.id ?? '';
  if (!id) {
    res.status(400).json({ error: 'invalid_id' });
    return;
  }
  const info = getDb().prepare(`UPDATE shares SET revoked = 1 WHERE id = ?`).run(id);
  if (info.changes === 0) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  recordAudit({ event: 'admin.share_revoked', meta: { shareId: id } }, req);
  res.json({ ok: true });
});

adminRouter.get('/admin/audit', (req: Request, res: Response) => {
  const limitRaw = Number(req.query.limit);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(1, Math.floor(limitRaw)), 200) : 50;
  const rows = getDb()
    .prepare(
      `SELECT id, user_id, device_id, event, meta, created_at
       FROM audit_log ORDER BY id DESC LIMIT ?`
    )
    .all(limit);
  res.json({ events: rows, count: rows.length, retentionDays: config.auditRetentionDays });
});

adminRouter.get('/admin/diagnostics', (req: Request, res: Response) => {
  const limitRaw = Number(req.query.limit);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(1, Math.floor(limitRaw)), 200) : 50;
  const rows = getDb()
    .prepare(
      `SELECT id, kind, message, stack, platform, client_version, device_model, os_version, created_at
       FROM diagnostics ORDER BY id DESC LIMIT ?`
    )
    .all(limit);
  res.json({ events: rows, count: rows.length });
});

adminRouter.delete('/admin/diagnostics', (req: Request, res: Response) => {
  const info = getDb().prepare(`DELETE FROM diagnostics`).run();
  recordAudit({ event: 'admin.diagnostics_cleared', meta: { cleared: info.changes } }, req);
  res.json({ cleared: info.changes });
});

/** 立即跑一次例行清理（回收站过期 + 审计保留期），不必等定时任务 */
adminRouter.post('/admin/maintenance', async (req: Request, res: Response) => {
  const purged = purgeExpiredTrash();
  const prunedAudit = pruneAuditLog();
  try {
    getDb().pragma('wal_checkpoint(TRUNCATE)');
  } catch (err) {
    logger.warn({ err }, 'wal_checkpoint 失败（不影响管理台结果）');
  }
  recordAudit({ event: 'admin.maintenance', meta: { purgedTrash: purged, prunedAudit } }, req);
  res.json({ ok: true, purgedTrash: purged, prunedAudit });
});

/**
 * 重启服务进程。
 *
 * 为什么默认关闭（ADMIN_ALLOW_RESTART=true 才可用）：本进程若没有
 * systemd / pm2 / Docker restart 策略兜底，退出就是彻底停服——那不是一个
 * 「重启按钮」，而是「停机按钮」。默认拒绝，把决定权交给部署配置而不是
 * 手滑。开启后响应 202 并在响应落盘后退出，由外部 supervisor 拉起。
 */
const RestartSchema = z.object({ confirm: z.literal('restart') });
adminRouter.post('/admin/server/restart', (req: Request, res: Response) => {
  if (!config.adminAllowRestart) {
    res.status(503).json({
      error: 'restart_disabled',
      message: '服务端未开启 ADMIN_ALLOW_RESTART，重启入口不可用（无 supervisor 兜底时退出即停服）',
    });
    return;
  }
  const parsed = RestartSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'confirm_required', message: '需要 confirm=restart' });
    return;
  }
  recordAudit({ event: 'admin.server_restart', meta: { pid: process.pid } }, req);
  res.json({ ok: true, note: '服务正在退出，需由 systemd / pm2 / Docker restart 策略拉起' });
  // 先让响应落盘再退出；supervisor 负责拉起
  setTimeout(() => process.exit(0), 300);
});

const EndpointSchema = z.object({
  serverUrl: z
    .string()
    .trim()
    .min(1)
    .max(2048)
    .regex(/^https?:\/\//i),
});
/** 规范地址的运维覆盖：写 server_config（与 SERVER_PUBLIC_URL 同值时以服务端 env 优先） */
adminRouter.post('/admin/config/server-endpoint', (req: Request, res: Response) => {
  const parsed = EndpointSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input' });
    return;
  }
  const url = parsed.data.serverUrl.replace(/\/+$/, '');
  getDb()
    .prepare(
      `INSERT INTO server_config (key, value, updated_at) VALUES ('canonical_server_url', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(url, new Date().toISOString());
  recordAudit({ event: 'admin.endpoint_updated', meta: { serverUrl: url } }, req);
  res.json({ serverUrl: url, note: '若设置了 SERVER_PUBLIC_URL，GET 仍优先返回它' });
});

adminRouter.get('/admin/config/server-endpoint', (_req: Request, res: Response) => {
  const row = getDb()
    .prepare(`SELECT value FROM server_config WHERE key = 'canonical_server_url'`)
    .get() as { value: string } | undefined;
  res.json({ serverUrl: config.serverPublicUrl ?? row?.value ?? null });
});

/**
 * 版本政策（强制升级线 / 最低版本 / 推荐版本）。
 * 运行期可改：写 server_config，立即对 update-manifest 与 version-check 生效，
 * 不必改 env 重启。空串 = 清除覆盖，回落到 env。
 */
const PolicySchema = z.object({
  forceUpdateVersion: z.union([z.string().max(64), z.null()]).optional(),
  minClientVersion: z.string().max(64).optional(),
  recommendedClientVersion: z.string().max(64).optional(),
});

adminRouter.get('/admin/config/update-policy', (_req: Request, res: Response) => {
  try {
    res.json(getUpdatePolicy());
  } catch (err) {
    logger.error({ err }, 'admin update policy read failed');
    res.status(500).json({ error: 'policy_unavailable' });
  }
});

adminRouter.post('/admin/config/update-policy', (req: Request, res: Response) => {
  const parsed = PolicySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: '版本号格式不正确' });
    return;
  }
  const patch: {
    forceUpdateVersion?: string | null;
    minClientVersion?: string;
    recommendedClientVersion?: string;
  } = {};
  if (parsed.data.forceUpdateVersion !== undefined) {
    patch.forceUpdateVersion = parsed.data.forceUpdateVersion;
  }
  if (parsed.data.minClientVersion !== undefined) {
    patch.minClientVersion = parsed.data.minClientVersion;
  }
  if (parsed.data.recommendedClientVersion !== undefined) {
    patch.recommendedClientVersion = parsed.data.recommendedClientVersion;
  }
  try {
    const policy = setUpdatePolicy(patch);
    recordAudit({ event: 'admin.update_policy_updated', meta: { patch: { ...patch } } }, req);
    res.json(policy);
  } catch (err) {
    if (err instanceof PolicyValidationError) {
      res.status(400).json({ error: 'invalid_version', message: err.message });
      return;
    }
    logger.error({ err }, 'admin update policy write failed');
    res.status(500).json({ error: 'policy_write_failed' });
  }
});

/**
 * Android 热更新（OTA）：当前会下发的包 + 运行期开关。
 * 「发布」= 把 CI 产出的 dustnote-android.bundle(.json) 放进 /downloads/ 目录；
 * 「回滚」= 关掉开关（设备下次检查到清单里没有 bundle，就回退到内置包）。
 */
const OtaPatchSchema = z.object({ enabled: z.boolean() });

adminRouter.get('/admin/config/ota', (_req: Request, res: Response) => {
  try {
    res.json(getOtaStatus());
  } catch (err) {
    logger.error({ err }, 'admin ota read failed');
    res.status(500).json({ error: 'ota_unavailable' });
  }
});

adminRouter.post('/admin/config/ota', (req: Request, res: Response) => {
  const parsed = OtaPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: 'enabled 必须是布尔值' });
    return;
  }
  try {
    const status = setOtaEnabled(parsed.data.enabled);
    recordAudit({ event: 'admin.ota_updated', meta: { enabled: parsed.data.enabled } }, req);
    res.json(status);
  } catch (err) {
    logger.error({ err }, 'admin ota write failed');
    res.status(500).json({ error: 'ota_write_failed' });
  }
});
