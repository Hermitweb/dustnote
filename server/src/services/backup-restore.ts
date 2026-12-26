/**
 * 备份校验与恢复（管理台「备份」页的底层实现）
 *
 * 为什么单独一个服务文件：恢复是**唯一一个会改写生产库文件**的操作，
 * 它的失败模式（写一半断电、备份比代码旧、加密备份没口令）必须集中在一处
 * 做显式处理，而不是散在路由里被 try/catch 吞掉。
 *
 * 恢复的事务边界（文件级，不是 SQLite 事务）：
 *   1. 先校验待恢复文件（完整性 + schema 水位），不合格根本不动生产库；
 *   2. 给当前库做一次现场快照（走 Online Backup API，不锁库）；
 *   3. checkpoint + 关闭连接 → 旧库改名保留 → 新库落位 → 重新打开并校验；
 *   4. 任何一步失败都把旧库改回去，绝不留下「半台恢复」。
 *
 * 前提：调用前服务处于低峰。恢复期间在途请求可能失败——这是文件替换的
 * 固有代价，管理台在按钮上明示，runbook 要求在维护窗口执行。
 */
import { copyFile, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database, { type Database as DatabaseType } from 'better-sqlite3';
import { config } from '../env.js';
import { assertSchemaNotNewerThan, closeDb, getDb } from '../db.js';
import { logger } from '../logger.js';
import { migrations } from '../migrations.js';
import { decryptBackupFile } from '../scripts/backup.js';

/** 备份文件名白名单：只允许服务自己产出的 db-<ts>.sqlite[.enc]，防路径穿越 */
export const BACKUP_NAME_RE = /^db-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.sqlite(\.enc)?$/;

/** 代码当前支持的最大迁移 id（schema 水位） */
const MAX_KNOWN_MIGRATION_ID = migrations.reduce((acc, m) => Math.max(acc, m.id), 0);

export class RestoreError extends Error {
  constructor(
    public readonly code:
      | 'not_found'
      | 'encryption_key_missing'
      | 'integrity_failed'
      | 'schema_newer'
      | 'restore_failed',
    message: string
  ) {
    super(message);
    this.name = 'RestoreError';
  }
}

const backupDirAbs = (): string => resolve(config.backupDir);

export interface BackupVerifyResult {
  name: string;
  encrypted: boolean;
  sizeBytes: number;
  integrity: 'ok' | 'failed';
  /** PRAGMA user_version = 已应用的最大迁移 id；0 = 更早的库 */
  schemaVersion: number | null;
  tables: number;
  users: number;
  error: string | null;
}

/**
 * 校验备份：解密（如加密）到临时目录 → 只读打开 → integrity_check + 结构清点。
 * 抛 RestoreError 的情形：文件不存在（not_found）、缺解密口令（encryption_key_missing）。
 */
export async function verifyBackup(name: string): Promise<BackupVerifyResult> {
  const src = join(backupDirAbs(), name);
  if (!existsSync(src)) {
    throw new RestoreError('not_found', `备份不存在：${name}`);
  }
  const tmp = await mkdtemp(join(tmpdir(), 'dustnote-verify-'));
  try {
    const plainPath = name.endsWith('.enc') ? await decryptTo(src, tmp) : src;
    return await inspectBackup(name, plainPath);
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function decryptTo(encPath: string, dir: string): Promise<string> {
  const passphrase = config.backupEncryptionKey;
  if (!passphrase) {
    throw new RestoreError(
      'encryption_key_missing',
      '这是加密备份，但服务端未设置 BACKUP_ENCRYPTION_KEY，无法解密'
    );
  }
  const out = join(dir, 'backup.sqlite');
  try {
    await decryptBackupFile(encPath, passphrase, out);
  } catch (err) {
    throw new RestoreError(
      'integrity_failed',
      `备份解密失败（口令错误或文件损坏）：${String(err)}`
    );
  }
  return out;
}

async function inspectBackup(name: string, plainPath: string): Promise<BackupVerifyResult> {
  const encrypted = name.endsWith('.enc');
  let db: DatabaseType | null = null;
  try {
    db = new Database(plainPath, { readonly: true, fileMustExist: true });
    const integrity = db.pragma('integrity_check', { simple: true }) as string;
    const schemaVersion = db.pragma('user_version', { simple: true }) as number;
    const tables =
      (
        db.prepare(`SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table'`).get() as {
          c: number;
        }
      ).c ?? 0;
    // users 表可能不存在（极早期的库）：按 0 计，不抛
    let users = 0;
    try {
      users = (db.prepare(`SELECT COUNT(*) AS c FROM users`).get() as { c: number }).c ?? 0;
    } catch {
      users = 0;
    }
    return {
      name,
      encrypted,
      sizeBytes: (await stat(plainPath)).size,
      integrity: integrity === 'ok' ? 'ok' : 'failed',
      schemaVersion: Number.isFinite(schemaVersion) ? schemaVersion : null,
      tables,
      users,
      error: integrity === 'ok' ? null : `integrity_check=${integrity}`,
    };
  } catch (err) {
    return {
      name,
      encrypted,
      sizeBytes: (await stat(plainPath).catch(() => ({ size: 0 }))).size,
      integrity: 'failed',
      schemaVersion: null,
      tables: 0,
      users: 0,
      error: String(err),
    };
  } finally {
    db?.close();
  }
}

export interface RestoreResult {
  from: string;
  schemaVersion: number;
  safetyBackup: string;
}

/**
 * 用备份替换当前生产库。危险操作，调用方必须先校验 confirm 串。
 */
export async function restoreBackup(name: string): Promise<RestoreResult> {
  const verify = await verifyBackup(name);
  if (verify.integrity !== 'ok') {
    throw new RestoreError('integrity_failed', verify.error ?? '备份完整性校验未通过');
  }
  if (verify.schemaVersion != null && verify.schemaVersion > MAX_KNOWN_MIGRATION_ID) {
    throw new RestoreError(
      'schema_newer',
      `备份 schema 版本 ${verify.schemaVersion} 高于当前代码支持的 ${MAX_KNOWN_MIGRATION_ID}，` +
        '恢复会造出「旧代码 + 新库」的降级运行，已拒绝'
    );
  }

  const tmp = await mkdtemp(join(tmpdir(), 'dustnote-restore-'));
  const staged = name.endsWith('.enc')
    ? await decryptTo(join(backupDirAbs(), name), tmp)
    : join(backupDirAbs(), name);
  const live = resolve(config.dbPath);
  const wal = `${live}-wal`;
  const shm = `${live}-shm`;
  const ts = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const safetyBackup = join(backupDirAbs(), `db-${ts}.sqlite`);
  const retired = `${live}.pre-restore-${ts}`;

  try {
    // 1. 现场快照（不裁剪保留期：待恢复的那份备份可能就在保留边缘上）
    await getDb().backup(safetyBackup);
    logger.warn({ safetyBackup, from: name }, '恢复前现场快照已生成');

    // 2. 落盘并关连接：文件替换要求没有打开句柄（Windows 尤其如此）
    try {
      getDb().pragma('wal_checkpoint(TRUNCATE)');
    } catch (err) {
      logger.warn({ err }, '恢复前 wal_checkpoint 失败（继续恢复）');
    }
    closeDb();

    // 3. 旧库改名保留 → 新库落位；失败即回滚
    await rename(live, retired);
    try {
      await copyFile(staged, live);
      await rm(wal, { force: true });
      await rm(shm, { force: true });
    } catch (err) {
      await rename(retired, live).catch(() => undefined);
      throw new RestoreError('restore_failed', `替换数据库文件失败，已回滚：${String(err)}`);
    }

    // 4. 重新打开并复核；不合格则整台回滚，不留半恢复状态
    try {
      const db = getDb();
      const integrity = db.pragma('integrity_check', { simple: true }) as string;
      if (integrity !== 'ok') throw new Error(`integrity_check=${integrity}`);
      assertSchemaNotNewerThan(db, MAX_KNOWN_MIGRATION_ID);
    } catch (err) {
      closeDb();
      await rm(live, { force: true });
      await rename(retired, live);
      getDb();
      throw new RestoreError('restore_failed', `恢复后复核失败，已回滚到原库：${String(err)}`);
    }

    await rm(retired, { force: true });
    logger.warn({ from: name, safetyBackup }, '备份恢复完成');
    return { from: name, schemaVersion: verify.schemaVersion ?? 0, safetyBackup };
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}
