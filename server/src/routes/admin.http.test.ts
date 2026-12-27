/**
 * 运维管理台 HTTP 层测试（supertest）
 *
 * 重点不是「接口能返回 200」，而是三条边界：
 *  1. 未配置 ADMIN_TOKEN 时整组 503（不能退化成谁都能进）；
 *  2. 配置不敏感值不外泄（jwtSecret / adminToken 只报是否设置）；
 *  3. 危险操作要 confirm，且每个写操作都留下 audit_log。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import Database from 'better-sqlite3';
import type { Database as DatabaseType } from 'better-sqlite3';

const { envState, mocks } = vi.hoisted(() => ({
  envState: {
    serverVersion: '2.99.0-test',
    nodeEnv: 'test',
    dbPath: ':memory:',
    backupDir: '/tmp/dustnote-admin-test-backups',
    backupRetention: 30,
    metricsEnabled: false,
    metricsToken: null as string | null,
    auditRetentionDays: 180,
    serverPublicUrl: null as string | null,
    adminToken: 'test-admin-token' as string | null,
    adminAllowRestart: false,
    jwtSecret: 'super-secret-value',
    backupEncryptionKey: null as string | null,
    jwtPrivateKey: null as string | null,
    jwtPublicKey: null as string | null,
    sentryDsn: null as string | null,
    metricsTokenValue: null as string | null,
    logLevel: 'info',
  },
  mocks: {
    activeConnections: vi.fn(() => 3),
    purgeExpiredTrash: vi.fn(() => 5),
    pruneAuditLog: vi.fn(() => 7),
    runBackup: vi.fn(async () => '/tmp/db-test.sqlite'),
    verifyBackup: vi.fn(async () => ({
      name: 'db-2026-01-01-00-00-00.sqlite',
      encrypted: false,
      sizeBytes: 1024,
      integrity: 'ok' as const,
      schemaVersion: 22,
      tables: 12,
      users: 1,
      error: null,
    })),
    restoreBackup: vi.fn(async () => ({
      from: 'db-2026-01-01-00-00-00.sqlite',
      schemaVersion: 22,
      safetyBackup: '/tmp/db-safety.sqlite',
    })),
    // 与 vi.mock 里的 RestoreError 是同一个类，instanceof 判定才成立
    RestoreError: class RestoreError extends Error {
      constructor(
        public readonly code: string,
        message: string
      ) {
        super(message);
      }
    },
    PolicyValidationError: class PolicyValidationError extends Error {
      constructor(message: string) {
        super(message);
      }
    },
    getUpdatePolicy: vi.fn(() => ({
      forceUpdateVersion: null,
      minClientVersion: '2.0.2',
      recommendedClientVersion: '2.99.0',
      eolDateForV0: null,
      sources: {
        forceUpdateVersion: 'env' as const,
        minClientVersion: 'env' as const,
        recommendedClientVersion: 'env' as const,
      },
    })),
    setUpdatePolicy: vi.fn((_patch: Record<string, unknown>) => ({
      forceUpdateVersion: '2.5.0',
      minClientVersion: '2.0.2',
      recommendedClientVersion: '2.99.0',
      eolDateForV0: null,
      sources: {
        forceUpdateVersion: 'db' as const,
        minClientVersion: 'env' as const,
        recommendedClientVersion: 'env' as const,
      },
    })),
    getOtaStatus: vi.fn(() => ({
      enabled: true,
      source: 'env' as const,
      bundle: null,
      problem: 'bundle_missing_or_invalid' as string | null,
    })),
    setOtaEnabled: vi.fn((_enabled: boolean) => ({
      enabled: false,
      source: 'db' as const,
      bundle: null,
      problem: 'disabled' as string | null,
    })),
  },
}));

let testDb: DatabaseType;
const USER_ID = 'user-admin-1';
const DEVICE_ID = 'dev-admin-1';

beforeAll(() => {
  testDb = new Database(':memory:');
  testDb.pragma('foreign_keys = ON');
  testDb.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')), kdf_version INTEGER NOT NULL DEFAULT 1
    );
    INSERT INTO users (id) VALUES ('${USER_ID}');
    CREATE TABLE devices (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL, platform TEXT NOT NULL, fingerprint TEXT NOT NULL,
      refresh_token_hash TEXT, last_active_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO devices (id, user_id, name, platform, fingerprint, refresh_token_hash)
      VALUES ('${DEVICE_ID}', '${USER_ID}', 'Pixel', 'android', 'fp', 'hash');
    CREATE TABLE notes (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ciphertext TEXT NOT NULL, nonce TEXT, key_version INTEGER NOT NULL DEFAULT 1,
      is_pinned INTEGER NOT NULL DEFAULT 0, is_favorite INTEGER NOT NULL DEFAULT 0,
      deleted_at TEXT, version INTEGER NOT NULL DEFAULT 1,
      client_updated_at TEXT NOT NULL, server_updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO notes (id, user_id, ciphertext, client_updated_at)
      VALUES ('note-1', '${USER_ID}', 'c1', '2026-01-01T00:00:00.000Z');
    CREATE TABLE shares (
      id TEXT PRIMARY KEY, note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token TEXT NOT NULL UNIQUE, ciphertext TEXT NOT NULL, wrapped_share_key TEXT NOT NULL,
      password_hash TEXT, expires_at TEXT, view_count INTEGER NOT NULL DEFAULT 0,
      revoked INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO shares (id, note_id, user_id, token, ciphertext, wrapped_share_key)
      VALUES ('share-1', 'note-1', '${USER_ID}', 'tok', 'c', 'w');
    CREATE TABLE audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, device_id TEXT, event TEXT NOT NULL,
      ip_hash TEXT, meta TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE diagnostics (
      id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, message TEXT NOT NULL,
      stack TEXT, platform TEXT NOT NULL, client_version TEXT NOT NULL,
      device_model TEXT, os_version TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE server_config (
      key TEXT PRIMARY KEY, value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
  `);
  vi.mock('../db.js', () => ({ getDb: () => testDb }));
  vi.mock('../env.js', () => ({ config: envState }));
  vi.mock('../services/sync-ws.js', () => ({ activeConnections: mocks.activeConnections }));
  vi.mock('../services/trash-cleanup.js', () => ({
    purgeExpiredTrash: mocks.purgeExpiredTrash,
    pruneAuditLog: mocks.pruneAuditLog,
  }));
  vi.mock('../scripts/backup.js', () => ({ runBackup: mocks.runBackup }));
  vi.mock('../services/backup-restore.js', () => ({
    BACKUP_NAME_RE: /^db-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.sqlite(\.enc)?$/,
    verifyBackup: mocks.verifyBackup,
    restoreBackup: mocks.restoreBackup,
    RestoreError: mocks.RestoreError,
  }));
  vi.mock('../services/server-policy.js', () => ({
    getUpdatePolicy: mocks.getUpdatePolicy,
    setUpdatePolicy: mocks.setUpdatePolicy,
    PolicyValidationError: mocks.PolicyValidationError,
  }));
  vi.mock('../services/ota.js', () => ({
    getOtaStatus: mocks.getOtaStatus,
    setOtaEnabled: mocks.setOtaEnabled,
  }));
});

afterAll(() => testDb.close());

beforeEach(() => {
  testDb.exec('DELETE FROM audit_log');
  testDb.exec('DELETE FROM diagnostics');
  testDb.exec("UPDATE devices SET refresh_token_hash = 'hash' WHERE id = '" + DEVICE_ID + "'");
  testDb.exec('UPDATE shares SET revoked = 0');
  envState.adminToken = 'test-admin-token';
  envState.jwtSecret = 'super-secret-value';
  mocks.activeConnections.mockClear();
  mocks.purgeExpiredTrash.mockClear();
  mocks.pruneAuditLog.mockClear();
  mocks.runBackup.mockClear();
  mocks.verifyBackup.mockClear();
  mocks.restoreBackup.mockClear();
  mocks.getUpdatePolicy.mockClear();
  mocks.setUpdatePolicy.mockClear();
  mocks.getOtaStatus.mockClear();
  mocks.setOtaEnabled.mockClear();
  envState.adminAllowRestart = false;
});

// 必须在 vi.mock 之后导入
import { adminRouter } from './admin.js';
import { adminAuthMiddleware } from '../middleware/admin-auth.js';

function app(): express.Express {
  const a = express();
  a.use(express.json());
  a.use('/api/v1/admin', adminAuthMiddleware);
  a.use('/api/v1', adminRouter);
  return a;
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('管理台鉴权', () => {
  it('未配置 ADMIN_TOKEN → 503（管理台不可用，而不是 401 诱导读 token）', async () => {
    envState.adminToken = null;
    const res = await request(app()).get('/api/v1/admin/overview');
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('admin_disabled');
  });

  it('错误 token → 401，并写 audit_log', async () => {
    const res = await request(app()).get('/api/v1/admin/overview').set(auth('wrong-token'));
    expect(res.status).toBe(401);
    const row = testDb
      .prepare(`SELECT event FROM audit_log WHERE event = 'admin.auth_failed'`)
      .get();
    expect(row).toBeTruthy();
  });

  it('正确 token → 通过', async () => {
    const res = await request(app()).get('/api/v1/admin/overview').set(auth('test-admin-token'));
    expect(res.status).toBe(200);
  });
});

describe('概览与配置', () => {
  it('overview 返回聚合计数与实时连接数', async () => {
    const res = await request(app()).get('/api/v1/admin/overview').set(auth('test-admin-token'));
    expect(res.body.counts.users).toBe(1);
    expect(res.body.counts.notes).toBe(1);
    expect(res.body.realtime.activeConnections).toBe(3);
  });

  it('config 敏感值只报是否设置，不返回内容', async () => {
    const res = await request(app()).get('/api/v1/admin/config').set(auth('test-admin-token'));
    expect(res.body.config.adminToken).toEqual({ set: true });
    expect(JSON.stringify(res.body)).not.toContain('super-secret-value');
    expect(JSON.stringify(res.body)).not.toContain('test-admin-token');
  });
});

describe('用户 / 设备 / 分享', () => {
  it('列用户（不含密钥材料）', async () => {
    const res = await request(app()).get('/api/v1/admin/users').set(auth('test-admin-token'));
    expect(res.body.users).toHaveLength(1);
    expect(res.body.users[0].id).toBe(USER_ID);
    expect(JSON.stringify(res.body)).not.toContain('wrapped_master_key');
  });

  it('吊销设备：清空 refresh_token_hash 并审计', async () => {
    const res = await request(app())
      .post(`/api/v1/admin/users/${USER_ID}/devices/${DEVICE_ID}/revoke`)
      .set(auth('test-admin-token'));
    expect(res.status).toBe(200);
    const row = testDb
      .prepare('SELECT refresh_token_hash FROM devices WHERE id = ?')
      .get(DEVICE_ID) as { refresh_token_hash: string | null };
    expect(row.refresh_token_hash).toBeNull();
    expect(
      testDb.prepare(`SELECT event FROM audit_log WHERE event='admin.device_revoked'`).get()
    ).toBeTruthy();
  });

  it('吊销分享', async () => {
    const res = await request(app())
      .post('/api/v1/admin/shares/share-1/revoke')
      .set(auth('test-admin-token'));
    expect(res.status).toBe(200);
    const row = testDb.prepare('SELECT revoked FROM shares WHERE id = ?').get('share-1') as {
      revoked: number;
    };
    expect(row.revoked).toBe(1);
  });

  it('删除用户必须带 confirm=delete', async () => {
    const res = await request(app())
      .delete(`/api/v1/admin/users/${USER_ID}`)
      .set(auth('test-admin-token'));
    expect(res.status).toBe(400);
    expect(testDb.prepare('SELECT id FROM users WHERE id = ?').get(USER_ID)).toBeTruthy();
  });

  it('confirm=delete → 级联删除 + 审计去标识化', async () => {
    const res = await request(app())
      .delete(`/api/v1/admin/users/${USER_ID}`)
      .set(auth('test-admin-token'))
      .send({ confirm: 'delete' });
    expect(res.status).toBe(200);
    expect(testDb.prepare('SELECT id FROM users WHERE id = ?').get(USER_ID)).toBeUndefined();
    expect(testDb.prepare('SELECT id FROM notes WHERE user_id = ?').get(USER_ID)).toBeUndefined();
    expect(
      testDb.prepare(`SELECT event FROM audit_log WHERE event='admin.user_deleted'`).get()
    ).toBeTruthy();
  });
});

describe('备份与文件名安全', () => {
  it('列出备份（目录不存在时返回空，不报错）', async () => {
    const res = await request(app()).get('/api/v1/admin/backups').set(auth('test-admin-token'));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.backups)).toBe(true);
  });

  it('路径穿越的文件名被 400 拒绝', async () => {
    const res = await request(app())
      .get('/api/v1/admin/backups/..%2F..%2Fetc%2Fpasswd')
      .set(auth('test-admin-token'));
    expect(res.status).toBe(400);
  });

  it('立即备份走 runBackup 并审计', async () => {
    const res = await request(app()).post('/api/v1/admin/backups').set(auth('test-admin-token'));
    expect(res.status).toBe(200);
    expect(mocks.runBackup).toHaveBeenCalledTimes(1);
    expect(
      testDb.prepare(`SELECT event FROM audit_log WHERE event='admin.backup_created'`).get()
    ).toBeTruthy();
  });
});

describe('备份校验与恢复', () => {
  const NAME = 'db-2026-01-01-00-00-00.sqlite';

  it('校验备份 → 返回完整性/结构清点', async () => {
    const res = await request(app())
      .post(`/api/v1/admin/backups/${NAME}/verify`)
      .set(auth('test-admin-token'));
    expect(res.status).toBe(200);
    expect(res.body.integrity).toBe('ok');
    expect(res.body.schemaVersion).toBe(22);
  });

  it('校验不存在的备份 → 404', async () => {
    mocks.verifyBackup.mockRejectedValueOnce(new mocks.RestoreError('not_found', '备份不存在'));
    const res = await request(app())
      .post(`/api/v1/admin/backups/${NAME}/verify`)
      .set(auth('test-admin-token'));
    expect(res.status).toBe(404);
  });

  it('恢复：confirm 串不匹配 → 400（防手滑覆盖生产库）', async () => {
    const res = await request(app())
      .post(`/api/v1/admin/backups/${NAME}/restore`)
      .set(auth('test-admin-token'))
      .send({ confirm: 'restore:别的文件名' });
    expect(res.status).toBe(400);
    expect(mocks.restoreBackup).not.toHaveBeenCalled();
  });

  it('恢复：confirm 正确 → 调用恢复 + 审计', async () => {
    const res = await request(app())
      .post(`/api/v1/admin/backups/${NAME}/restore`)
      .set(auth('test-admin-token'))
      .send({ confirm: `restore:${NAME}` });
    expect(res.status).toBe(200);
    expect(mocks.restoreBackup).toHaveBeenCalledWith(NAME);
    expect(
      testDb.prepare(`SELECT event FROM audit_log WHERE event='admin.backup_restored'`).get()
    ).toBeTruthy();
  });

  it('恢复被 schema 水位拒绝 → 409 schema_newer', async () => {
    mocks.restoreBackup.mockRejectedValueOnce(
      new mocks.RestoreError('schema_newer', '备份 schema 版本高于当前代码')
    );
    const res = await request(app())
      .post(`/api/v1/admin/backups/${NAME}/restore`)
      .set(auth('test-admin-token'))
      .send({ confirm: `restore:${NAME}` });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('schema_newer');
  });

  it('文件名穿越 → 400（校验/恢复都不例外）', async () => {
    const bad = '..%2F..%2Fetc%2Fpasswd';
    const a = await request(app())
      .post(`/api/v1/admin/backups/${bad}/verify`)
      .set(auth('test-admin-token'));
    const b = await request(app())
      .post(`/api/v1/admin/backups/${bad}/restore`)
      .set(auth('test-admin-token'))
      .send({ confirm: `restore:${bad}` });
    expect(a.status).toBe(400);
    expect(b.status).toBe(400);
  });
});

describe('重启入口', () => {
  it('未开启 ADMIN_ALLOW_RESTART → 503（无 supervisor 兜底时退出即停服）', async () => {
    const res = await request(app())
      .post('/api/v1/admin/server/restart')
      .set(auth('test-admin-token'))
      .send({ confirm: 'restart' });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('restart_disabled');
  });

  it('confirm 缺失 → 400', async () => {
    envState.adminAllowRestart = true;
    const res = await request(app())
      .post('/api/v1/admin/server/restart')
      .set(auth('test-admin-token'));
    expect(res.status).toBe(400);
  });

  it('开启 + confirm=restart → 200 并调度进程退出', async () => {
    envState.adminAllowRestart = true;
    vi.useFakeTimers();
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    try {
      const res = await request(app())
        .post('/api/v1/admin/server/restart')
        .set(auth('test-admin-token'))
        .send({ confirm: 'restart' });
      expect(res.status).toBe(200);
      expect(exitSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(300);
      expect(exitSpy).toHaveBeenCalledWith(0);
      expect(
        testDb.prepare(`SELECT event FROM audit_log WHERE event='admin.server_restart'`).get()
      ).toBeTruthy();
    } finally {
      exitSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe('维护与规范地址', () => {
  it('版本政策：读取返回生效值与来源', async () => {
    const res = await request(app())
      .get('/api/v1/admin/config/update-policy')
      .set(auth('test-admin-token'));
    expect(res.status).toBe(200);
    expect(res.body.minClientVersion).toBe('2.0.2');
    expect(res.body.sources.minClientVersion).toBe('env');
  });

  it('版本政策：写入 → setUpdatePolicy + 审计', async () => {
    const res = await request(app())
      .post('/api/v1/admin/config/update-policy')
      .set(auth('test-admin-token'))
      .send({ forceUpdateVersion: '2.5.0' });
    expect(res.status).toBe(200);
    expect(mocks.setUpdatePolicy).toHaveBeenCalledWith({ forceUpdateVersion: '2.5.0' });
    expect(
      testDb.prepare(`SELECT event FROM audit_log WHERE event='admin.update_policy_updated'`).get()
    ).toBeTruthy();
  });

  it('版本政策：非法版本号 → 400 invalid_version', async () => {
    mocks.setUpdatePolicy.mockImplementationOnce(() => {
      throw new mocks.PolicyValidationError('forceUpdateVersion 不是合法版本号：abc');
    });
    const res = await request(app())
      .post('/api/v1/admin/config/update-policy')
      .set(auth('test-admin-token'))
      .send({ forceUpdateVersion: 'abc' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_version');
  });

  it('版本政策：空串 = 清除覆盖（回落 env），原样透传给服务层', async () => {
    const res = await request(app())
      .post('/api/v1/admin/config/update-policy')
      .set(auth('test-admin-token'))
      .send({ forceUpdateVersion: '' });
    expect(res.status).toBe(200);
    expect(mocks.setUpdatePolicy).toHaveBeenCalledWith({ forceUpdateVersion: '' });
  });

  it('热更新：读取返回开关来源、当前包与不可用原因', async () => {
    const res = await request(app()).get('/api/v1/admin/config/ota').set(auth('test-admin-token'));
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(true);
    expect(res.body.source).toBe('env');
    expect(res.body.bundle).toBeNull();
    expect(res.body.problem).toBe('bundle_missing_or_invalid');
  });

  it('热更新：关闭开关 → setOtaEnabled(false) + 审计（回滚即停发）', async () => {
    const res = await request(app())
      .post('/api/v1/admin/config/ota')
      .set(auth('test-admin-token'))
      .send({ enabled: false });
    expect(res.status).toBe(200);
    expect(mocks.setOtaEnabled).toHaveBeenCalledWith(false);
    expect(res.body.enabled).toBe(false);
    expect(
      testDb.prepare(`SELECT meta FROM audit_log WHERE event='admin.ota_updated'`).get()
    ).toBeTruthy();
  });

  it('热更新：enabled 不是布尔值 → 400', async () => {
    const res = await request(app())
      .post('/api/v1/admin/config/ota')
      .set(auth('test-admin-token'))
      .send({ enabled: 'yes' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_input');
    expect(mocks.setOtaEnabled).not.toHaveBeenCalled();
  });

  it('立即维护：回收站 + 审计保留期 + WAL checkpoint', async () => {
    const res = await request(app())
      .post('/api/v1/admin/maintenance')
      .set(auth('test-admin-token'));
    expect(res.status).toBe(200);
    expect(mocks.purgeExpiredTrash).toHaveBeenCalledTimes(1);
    expect(mocks.pruneAuditLog).toHaveBeenCalledTimes(1);
    expect(res.body.purgedTrash).toBe(5);
    expect(res.body.prunedAudit).toBe(7);
  });

  it('规范地址写入 server_config，非法地址 400', async () => {
    const bad = await request(app())
      .post('/api/v1/admin/config/server-endpoint')
      .set(auth('test-admin-token'))
      .send({ serverUrl: 'ftp://x' });
    expect(bad.status).toBe(400);
    const ok = await request(app())
      .post('/api/v1/admin/config/server-endpoint')
      .set(auth('test-admin-token'))
      .send({ serverUrl: 'https://new.example.com/' });
    expect(ok.status).toBe(200);
    const row = testDb
      .prepare(`SELECT value FROM server_config WHERE key='canonical_server_url'`)
      .get() as { value: string };
    expect(row.value).toBe('https://new.example.com');
  });

  it('诊断清空并审计', async () => {
    testDb
      .prepare(
        `INSERT INTO diagnostics (kind, message, platform, client_version) VALUES ('error','boom','web','2.99.0')`
      )
      .run();
    const res = await request(app())
      .delete('/api/v1/admin/diagnostics')
      .set(auth('test-admin-token'));
    expect(res.body.cleared).toBe(1);
    expect(
      testDb.prepare(`SELECT event FROM audit_log WHERE event='admin.diagnostics_cleared'`).get()
    ).toBeTruthy();
  });
});
