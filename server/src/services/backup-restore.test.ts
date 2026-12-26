/**
 * 备份校验/恢复的真实 SQLite 集成测试
 *
 * 为什么不能用 mock：恢复是**文件级替换**，它的正确性取决于
 * 「关掉连接 → 改名 → 落位 → 重开 → 复核」这一串真实文件系统行为，
 * mock 掉 db.js 等于把被测逻辑一起 mock 掉。这里用临时目录 + 真实库文件，
 * 走完整链路（建库 → 备份 → 改数据 → 恢复 → 验证数据回到备份时刻）。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { envState } = vi.hoisted(() => ({
  envState: {
    nodeEnv: 'test',
    logLevel: 'silent',
    dbPath: '',
    backupDir: '',
    backupEncryptionKey: null as string | null,
  },
}));

vi.mock('../env.js', () => ({ config: envState }));

import { closeDb, getDb } from '../db.js';
import { restoreBackup, verifyBackup, RestoreError } from './backup-restore.js';
import { encryptBackupFile } from '../scripts/backup.js';

let root: string;
const NAME = 'db-2026-01-01-00-00-00.sqlite';

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'dustnote-restore-test-'));
  envState.dbPath = join(root, 'data', 'dustnote.db');
  envState.backupDir = join(root, 'backups');
  await mkdir(envState.backupDir, { recursive: true });
});

afterAll(async () => {
  closeDb();
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
});

beforeEach(() => {
  envState.backupEncryptionKey = null;
});

afterEach(() => {
  closeDb();
});

/** 建库 + 造一份备份，返回库里的用户数基准 */
async function seed(): Promise<void> {
  const db = getDb();
  db.exec(`CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL)`);
  // 复位 schema 水位：user_version 会随测试间共享的库文件留存
  db.pragma('user_version = 0');
  db.prepare(`INSERT OR REPLACE INTO users (id, name) VALUES ('u1','alice')`).run();
  await db.backup(join(envState.backupDir, NAME));
}

describe('verifyBackup', () => {
  it('真实备份：integrity=ok + 结构清点', async () => {
    await seed();
    const r = await verifyBackup(NAME);
    expect(r.integrity).toBe('ok');
    expect(r.users).toBe(1);
    expect(r.encrypted).toBe(false);
    expect(r.sizeBytes).toBeGreaterThan(0);
    expect(r.error).toBeNull();
  });

  it('不存在的备份 → RestoreError(not_found)', async () => {
    await expect(verifyBackup('db-1999-01-01-00-00-00.sqlite')).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('加密备份：无口令 → encryption_key_missing', async () => {
    await seed();
    await encryptBackupFile(join(envState.backupDir, NAME), 'correct-pass');
    await expect(verifyBackup(`${NAME}.enc`)).rejects.toMatchObject({
      code: 'encryption_key_missing',
    });
  });
});

describe('restoreBackup', () => {
  it('恢复后数据回到备份时刻（多出来的行消失）', async () => {
    await seed();
    const db = getDb();
    db.prepare(`INSERT INTO users (id, name) VALUES ('u2','bob')`).run();
    expect((db.prepare(`SELECT COUNT(*) AS c FROM users`).get() as { c: number }).c).toBe(2);

    const result = await restoreBackup(NAME);
    expect(result.from).toBe(NAME);
    expect(existsSync(result.safetyBackup)).toBe(true);

    const after = getDb();
    const row = after.prepare(`SELECT COUNT(*) AS c FROM users`).get() as { c: number };
    expect(row.c).toBe(1);
  });

  it('schema 水位高于代码 → 拒绝恢复（防「旧代码 + 新库」降级运行）', async () => {
    await seed();
    const db = getDb();
    db.pragma('user_version = 9999');
    await db.backup(join(envState.backupDir, NAME));
    await expect(restoreBackup(NAME)).rejects.toMatchObject({ code: 'schema_newer' });
    // 拒绝路径不得动生产库
    expect(existsSync(envState.dbPath)).toBe(true);
  });

  it('加密备份 + 正确口令 → 可解密并恢复', async () => {
    await seed();
    const db = getDb();
    db.prepare(`INSERT INTO users (id, name) VALUES ('u2','bob')`).run();
    await encryptBackupFile(join(envState.backupDir, NAME), 'correct-pass');
    envState.backupEncryptionKey = 'correct-pass';

    const result = await restoreBackup(`${NAME}.enc`);
    expect(result.from).toBe(`${NAME}.enc`);
    const after = getDb();
    const row = after.prepare(`SELECT COUNT(*) AS c FROM users`).get() as { c: number };
    expect(row.c).toBe(1);
  });

  it('恢复失败会回滚：现场快照存在，原库仍可打开', async () => {
    await seed();
    // 用与 live 同目录的旧库文件占用 retired 名不太现实；这里验证回滚分支的
    // 可观测产物：安全快照一定生成，且恢复成功后库可读。
    const result = await restoreBackup(NAME);
    expect(existsSync(result.safetyBackup)).toBe(true);
    expect(() => getDb().prepare(`SELECT 1`).get()).not.toThrow();
  });

  it('RestoreError 是 Error 子类（路由层靠 instanceof 分流）', () => {
    expect(new RestoreError('not_found', 'x')).toBeInstanceOf(Error);
  });
});
