/**
 * 跨端功能配置/操作状态路由 + 服务测试
 *
 * 覆盖：
 *  - GET 默认文档（version=0）；PATCH 乐观锁版本递增与 updatedBy 来源
 *  - 409 version_mismatch 携带 current（客户端据此重放本地补丁）
 *  - settings null 删除开关；state null 保留；用户隔离；入参校验
 *  - 管理台（服务端修改入口）：updatedBy=admin + 广播
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { Database as DatabaseType } from 'better-sqlite3';
import express from 'express';
import supertest from 'supertest';

let testDb: DatabaseType;
const broadcastStateChanged = vi.fn();

vi.mock('../db.js', () => ({ getDb: () => testDb }));
vi.mock('../services/sync-ws.js', () => ({
  broadcastStateChanged: (...args: unknown[]) => broadcastStateChanged(...args),
}));

import { clientStateRouter } from './client-state.js';
import { adminClientStateRouter } from './admin-client-state.js';
import {
  ClientStateConflictError,
  getClientState,
  getClientStateForAdmin,
  patchClientStateForAdmin,
} from '../services/client-state.js';

beforeAll(() => {
  testDb = new Database(':memory:');
  testDb.pragma('foreign_keys = ON');
  testDb.prepare('CREATE TABLE users (id TEXT PRIMARY KEY)').run();
  testDb.prepare("INSERT INTO users (id) VALUES ('u-1')").run();
  testDb.prepare("INSERT INTO users (id) VALUES ('u-2')").run();
  testDb
    .prepare(
      `CREATE TABLE client_state (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        version INTEGER NOT NULL DEFAULT 0,
        settings_json TEXT NOT NULL DEFAULT '{}',
        state_json TEXT NOT NULL DEFAULT '{}',
        updated_by TEXT NOT NULL DEFAULT 'server',
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      )`
    )
    .run();
  testDb
    .prepare(
      `CREATE TABLE audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT,
        device_id TEXT,
        event TEXT NOT NULL,
        ip_hash TEXT,
        meta TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    )
    .run();
});

beforeEach(() => {
  testDb.prepare('DELETE FROM client_state').run();
  broadcastStateChanged.mockClear();
});

function app(userId = 'u-1') {
  const a = express();
  a.use(express.json());
  a.use((req: any, _res: any, next: any) => {
    req.user = { userId };
    next();
  });
  a.use('/api/v1', clientStateRouter);
  return a;
}

describe('GET /api/v1/client-state', () => {
  it('无记录返回 version=0 空文档（不建行）', async () => {
    const res = await supertest(app()).get('/api/v1/client-state');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      version: 0,
      updatedAt: null,
      updatedBy: 'server',
      settings: {},
      state: {},
    });
    expect(testDb.prepare('SELECT COUNT(*) AS c FROM client_state').get()).toEqual({ c: 0 });
  });

  it('用户隔离：u-2 看不到 u-1 的文档', async () => {
    await supertest(app('u-1'))
      .patch('/api/v1/client-state')
      .set('X-Client-Device-Id', 'dev-a')
      .send({ baseVersion: 0, settings: { allowScreenshot: true } });
    const res = await supertest(app('u-2')).get('/api/v1/client-state');
    expect(res.body.version).toBe(0);
    expect(res.body.settings).toEqual({});
  });
});

describe('PATCH /api/v1/client-state', () => {
  it('首次写入：version 0→1，updatedBy 取 X-Client-Device-Id，并广播 state_changed', async () => {
    const res = await supertest(app())
      .patch('/api/v1/client-state')
      .set('X-Client-Device-Id', 'dev-a')
      .send({
        baseVersion: 0,
        settings: { allowScreenshot: true, diagnosticsEnabled: false },
        state: { openNoteId: 'n1', editingNoteId: 'n1', editing: true },
      });
    expect(res.status).toBe(200);
    expect(res.body.version).toBe(1);
    expect(res.body.updatedBy).toBe('dev-a');
    expect(typeof res.body.updatedAt).toBe('string');
    expect(res.body.settings).toEqual({ allowScreenshot: true, diagnosticsEnabled: false });
    expect(res.body.state).toEqual({ openNoteId: 'n1', editingNoteId: 'n1', editing: true });
    expect(broadcastStateChanged).toHaveBeenCalledTimes(1);
    expect(broadcastStateChanged).toHaveBeenCalledWith('u-1', {
      version: 1,
      updatedAt: res.body.updatedAt,
      updatedBy: 'dev-a',
    });
  });

  it('增量合并：只改一个字段，其他字段保留；settings null 删除开关、state null 保留', async () => {
    const a = app();
    await supertest(a)
      .patch('/api/v1/client-state')
      .set('X-Client-Device-Id', 'dev-a')
      .send({
        baseVersion: 0,
        settings: { allowScreenshot: true, diagnosticsEnabled: true },
        state: { openNoteId: 'n1', editing: false },
      });
    const res = await supertest(a)
      .patch('/api/v1/client-state')
      .set('X-Client-Device-Id', 'dev-b')
      .send({
        baseVersion: 1,
        settings: { diagnosticsEnabled: null, reducedMotion: true },
        state: { openNoteId: null, editingNoteId: null },
      });
    expect(res.status).toBe(200);
    expect(res.body.version).toBe(2);
    expect(res.body.updatedBy).toBe('dev-b');
    expect(res.body.settings).toEqual({ allowScreenshot: true, reducedMotion: true });
    expect(res.body.state).toEqual({
      openNoteId: null,
      editing: false,
      editingNoteId: null,
    });
  });

  it('冲突：baseVersion 过期 → 409 version_mismatch + current 文档，不写入不广播', async () => {
    const a = app();
    await supertest(a)
      .patch('/api/v1/client-state')
      .set('X-Client-Device-Id', 'dev-a')
      .send({ baseVersion: 0, settings: { allowScreenshot: true } });
    broadcastStateChanged.mockClear();
    const res = await supertest(a)
      .patch('/api/v1/client-state')
      .set('X-Client-Device-Id', 'dev-b')
      .send({ baseVersion: 0, settings: { allowScreenshot: false } });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('version_mismatch');
    expect(res.body.current.version).toBe(1);
    expect(res.body.current.settings).toEqual({ allowScreenshot: true });
    expect(broadcastStateChanged).not.toHaveBeenCalled();
  });

  it('缺省 baseVersion 为无条件写（版本仍递增）', async () => {
    const a = app();
    await supertest(a)
      .patch('/api/v1/client-state')
      .send({ settings: { allowScreenshot: true } });
    const res = await supertest(a)
      .patch('/api/v1/client-state')
      .send({ state: { openNoteId: 'n2' } });
    expect(res.status).toBe(200);
    expect(res.body.version).toBe(2);
    expect(res.body.settings).toEqual({ allowScreenshot: true });
    expect(res.body.state).toEqual({ openNoteId: 'n2' });
  });

  it('入参校验：空补丁 / 非法类型 / 嵌套对象 → 400 invalid_body', async () => {
    const a = app();
    expect((await supertest(a).patch('/api/v1/client-state').send({ baseVersion: 0 })).status).toBe(
      400
    );
    expect(
      (
        await supertest(a)
          .patch('/api/v1/client-state')
          .send({ settings: { allowScreenshot: 'yes' } })
      ).status
    ).toBe(400);
    expect(
      (
        await supertest(a)
          .patch('/api/v1/client-state')
          .send({ state: { openNoteId: { nested: true } } })
      ).status
    ).toBe(400);
    expect(
      (
        await supertest(a)
          .patch('/api/v1/client-state')
          .send({ settings: { allowScreenshot: true }, baseVersion: -1 })
      ).status
    ).toBe(400);
  });
});

describe('管理台路由（/admin/users/:id/client-state）', () => {
  const UID = '11111111-1111-4111-8111-111111111111';

  function adminApp() {
    const a = express();
    a.use(express.json());
    a.use('/api/v1', adminClientStateRouter);
    return a;
  }

  it('非法 id → 400；不存在用户 → 404；合法用户 GET/PATCH → 200（updatedBy=admin）', async () => {
    testDb.prepare('INSERT INTO users (id) VALUES (?)').run(UID);
    try {
      const a = adminApp();
      expect((await supertest(a).get('/api/v1/admin/users/bad/client-state')).status).toBe(400);
      expect(
        (
          await supertest(a).get(
            '/api/v1/admin/users/22222222-2222-4222-8222-222222222222/client-state'
          )
        ).status
      ).toBe(404);
      expect((await supertest(a).get(`/api/v1/admin/users/${UID}/client-state`)).body.version).toBe(
        0
      );
      const patched = await supertest(a)
        .patch(`/api/v1/admin/users/${UID}/client-state`)
        .send({ settings: { allowScreenshot: true }, state: { openNoteId: 'n-x' } });
      expect(patched.status).toBe(200);
      expect(patched.body.updatedBy).toBe('admin');
      expect(patched.body.settings.allowScreenshot).toBe(true);
      const got = await supertest(a).get(`/api/v1/admin/users/${UID}/client-state`);
      expect(got.body.state.openNoteId).toBe('n-x');
    } finally {
      testDb.prepare('DELETE FROM client_state WHERE user_id = ?').run(UID);
      testDb.prepare('DELETE FROM users WHERE id = ?').run(UID);
    }
  });
});

describe('管理台（服务端修改入口）', () => {
  it('getClientStateForAdmin / patchClientStateForAdmin：updatedBy=admin 并广播', () => {
    expect(getClientStateForAdmin('missing')).toBeNull();
    const doc = patchClientStateForAdmin('u-1', {
      settings: { allowScreenshot: false },
      state: { openNoteId: 'n-admin' },
    });
    expect(doc?.version).toBe(1);
    expect(doc?.updatedBy).toBe('admin');
    expect(broadcastStateChanged).toHaveBeenCalledWith('u-1', {
      version: 1,
      updatedAt: doc?.updatedAt,
      updatedBy: 'admin',
    });
    expect(getClientStateForAdmin('u-1')?.settings.allowScreenshot).toBe(false);
    expect(getClientState('u-1').state.openNoteId).toBe('n-admin');
  });

  it('管理台带 baseVersion 冲突时抛 ClientStateConflictError', () => {
    patchClientStateForAdmin('u-1', { settings: { allowScreenshot: true } });
    expect(() =>
      patchClientStateForAdmin('u-1', { settings: { allowScreenshot: false } }, { baseVersion: 0 })
    ).toThrow(ClientStateConflictError);
  });
});
