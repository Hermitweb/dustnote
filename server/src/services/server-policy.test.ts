/**
 * 版本政策（server_config 覆盖 env）单测
 *
 * 用真实 SQLite 内存库跑 SQL（ON CONFLICT 语义不能靠 mock 断言），
 * env 用可改的 mock 对象，验证「db 优先、清空回落 env」这条运维契约。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const { envState, getDbMock } = vi.hoisted(() => ({
  envState: {
    logLevel: 'silent',
    forceUpdateVersion: null as string | null,
    minClientVersion: '2.0.0',
    recommendedClientVersion: '2.5.0',
    serverVersion: '2.99.0',
    eolDateForV0: '2027-01-01',
  },
  getDbMock: vi.fn(),
}));

vi.mock('../env.js', () => ({ config: envState }));
vi.mock('../db.js', () => ({ getDb: getDbMock }));

import { getDb } from '../db.js';
import {
  PolicyValidationError,
  SEMVER_RE,
  getUpdatePolicy,
  setUpdatePolicy,
} from './server-policy.js';

let db: Database.Database;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(
    `CREATE TABLE server_config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)`
  );
  getDbMock.mockReturnValue(db);
  envState.forceUpdateVersion = null;
  envState.minClientVersion = '2.0.0';
  envState.recommendedClientVersion = '2.5.0';
});

describe('getUpdatePolicy', () => {
  it('无覆盖 → 全部来自 env', () => {
    const p = getUpdatePolicy();
    expect(p.forceUpdateVersion).toBeNull();
    expect(p.minClientVersion).toBe('2.0.0');
    expect(p.sources).toEqual({
      forceUpdateVersion: 'env',
      minClientVersion: 'env',
      recommendedClientVersion: 'env',
    });
  });

  it('db 有覆盖 → db 优先，来源标注为 db', () => {
    db.prepare(
      `INSERT INTO server_config (key, value, updated_at) VALUES ('force_update_version','2.5.0','t')`
    ).run();
    const p = getUpdatePolicy();
    expect(p.forceUpdateVersion).toBe('2.5.0');
    expect(p.sources.forceUpdateVersion).toBe('db');
    expect(p.sources.minClientVersion).toBe('env');
  });
});

describe('setUpdatePolicy', () => {
  it('写入后立即可读（运行期生效，不等重启）', () => {
    setUpdatePolicy({ forceUpdateVersion: '2.5.0', minClientVersion: '2.1.0' });
    const p = getUpdatePolicy();
    expect(p.forceUpdateVersion).toBe('2.5.0');
    expect(p.minClientVersion).toBe('2.1.0');
    expect(p.sources.recommendedClientVersion).toBe('env');
  });
  it('空串 = 清除覆盖，回落 env', () => {
    setUpdatePolicy({ forceUpdateVersion: '2.5.0' });
    setUpdatePolicy({ forceUpdateVersion: '' });
    expect(getUpdatePolicy().forceUpdateVersion).toBeNull();
    expect(db.prepare(`SELECT COUNT(*) AS c FROM server_config`).get()).toEqual({ c: 0 });
  });

  it('null 同样清除覆盖', () => {
    setUpdatePolicy({ forceUpdateVersion: '2.5.0' });
    setUpdatePolicy({ forceUpdateVersion: null });
    expect(getUpdatePolicy().forceUpdateVersion).toBeNull();
  });

  it('非法版本号 → PolicyValidationError，且不写库', () => {
    expect(() => setUpdatePolicy({ forceUpdateVersion: 'abc' })).toThrow(PolicyValidationError);
    expect(() => setUpdatePolicy({ minClientVersion: '2.0' })).toThrow(PolicyValidationError);
    expect(db.prepare(`SELECT COUNT(*) AS c FROM server_config`).get()).toEqual({ c: 0 });
  });

  it('预发布版本号合法（2.5.0-beta.1）', () => {
    expect(SEMVER_RE.test('2.5.0-beta.1')).toBe(true);
    setUpdatePolicy({ forceUpdateVersion: '2.5.0-beta.1' });
    expect(getUpdatePolicy().forceUpdateVersion).toBe('2.5.0-beta.1');
  });

  it('多字段一次性写入（事务）', () => {
    setUpdatePolicy({
      forceUpdateVersion: '2.6.0',
      minClientVersion: '2.2.0',
      recommendedClientVersion: '2.6.0',
    });
    const p = getUpdatePolicy();
    expect(p.forceUpdateVersion).toBe('2.6.0');
    expect(p.minClientVersion).toBe('2.2.0');
    expect(p.recommendedClientVersion).toBe('2.6.0');
  });

  it('部分字段失败时整批不落地（事务回滚）', () => {
    expect(() => setUpdatePolicy({ forceUpdateVersion: '2.6.0', minClientVersion: 'bad' })).toThrow(
      PolicyValidationError
    );
    expect(db.prepare(`SELECT COUNT(*) AS c FROM server_config`).get()).toEqual({ c: 0 });
  });

  it('getDb 被调用（真实读取路径）', () => {
    getUpdatePolicy();
    expect(getDb).toHaveBeenCalled();
  });
});
