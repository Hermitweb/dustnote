/**
 * server/src/services/ota.ts 单测 —— Android 热更新包的服务端把关
 *
 * 守三件事：
 *  1. 包与 meta 必须同一次构建（hash 不一致就不下发）——别让每台设备下载完才失败；
 *  2. meta 畸形 / 缺失一律省略条目，不输出非法值；
 *  3. 开关：server_config 覆盖 > env；库不可用时降级到 env 而不是 500。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import type { Database as DatabaseType } from 'better-sqlite3';

const state = vi.hoisted(() => ({
  db: null as unknown,
  env: {
    serverVersion: '2.5.54',
    webOrigin: 'https://example.com',
    androidOtaEnabled: true,
  },
}));

vi.mock('../env.js', () => ({ config: state.env }));
vi.mock('../logger.js', () => ({
  logger: {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    debug: () => undefined,
  },
}));
vi.mock('../db.js', () => ({ getDb: () => state.db }));

const BUNDLE = Buffer.from('hermes-bytecode-placeholder');
const SIG = Buffer.alloc(71, 7).toString('base64');
const sha256 = (b: Buffer) => `sha256:${createHash('sha256').update(b).digest('hex')}`;

let tmpDir: string;
let prevDownloadsDir: string | undefined;
let db: DatabaseType;

beforeAll(() => {
  db = new Database(':memory:');
  db.exec(`CREATE TABLE server_config (
    key TEXT PRIMARY KEY, value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );`);
});

afterAll(() => db.close());

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'ota-'));
  prevDownloadsDir = process.env.DOWNLOADS_DIR;
  process.env.DOWNLOADS_DIR = tmpDir;
  db.exec('DELETE FROM server_config');
  state.db = db;
  state.env.androidOtaEnabled = true;
  vi.resetModules();
});

afterEach(() => {
  if (prevDownloadsDir === undefined) delete process.env.DOWNLOADS_DIR;
  else process.env.DOWNLOADS_DIR = prevDownloadsDir;
  rmSync(tmpDir, { recursive: true, force: true });
  vi.resetModules();
});

async function load() {
  return import('./ota.js');
}

function putFiles(opts: { bundle?: Buffer; meta?: Record<string, unknown> | string } = {}) {
  const bundle = opts.bundle ?? BUNDLE;
  writeFileSync(join(tmpDir, 'dustnote-android.bundle'), bundle);
  const meta =
    opts.meta === undefined
      ? {
          version: '2.5.55',
          runtimeVersion: '0123456789abcdef',
          hash: sha256(bundle),
          signature: SIG,
          algorithm: 'ecdsa-p256-sha256',
        }
      : opts.meta;
  writeFileSync(
    join(tmpDir, 'dustnote-android.bundle.json'),
    typeof meta === 'string' ? meta : JSON.stringify(meta)
  );
}

describe('getOtaBundle / getOtaStatus', () => {
  it('目录里没有包 → 不下发，状态里给出原因', async () => {
    const m = await load();
    expect(m.getOtaBundle()).toBeUndefined();
    const s = m.getOtaStatus();
    expect(s.bundle).toBeNull();
    expect(s.problem).toBe('bundle_missing_or_invalid');
    expect(s.enabled).toBe(true);
  });

  it('包 + meta 齐全且一致 → 输出 url/hash/size/version/runtimeVersion/signature', async () => {
    putFiles();
    const m = await load();
    const b = m.getOtaBundle()!;
    expect(b.url).toBe('https://example.com/downloads/dustnote-android.bundle');
    expect(b.hash).toBe(sha256(BUNDLE));
    expect(b.size).toBe(BUNDLE.length);
    expect(b.version).toBe('2.5.55');
    expect(b.runtimeVersion).toBe('0123456789abcdef');
    expect(b.signature).toBe(SIG);
    expect(b.algorithm).toBe('ecdsa-p256-sha256');
    expect(m.getOtaStatus()).toMatchObject({ bundle: b, problem: null });
  });

  it('只有包没有 meta → 不下发（新包配旧 meta 更糟，宁可都不发）', async () => {
    putFiles();
    const { unlinkSync } = await import('node:fs');
    unlinkSync(join(tmpDir, 'dustnote-android.bundle.json'));
    const m = await load();
    expect(m.getOtaBundle()).toBeUndefined();
  });

  it('meta 的 hash 与包文件不一致（只替换了一半）→ 拒绝下发', async () => {
    putFiles({
      meta: {
        version: '2.5.55',
        runtimeVersion: '0123456789abcdef',
        hash: `sha256:${'0'.repeat(64)}`,
        signature: SIG,
        algorithm: 'ecdsa-p256-sha256',
      },
    });
    const m = await load();
    expect(m.getOtaBundle()).toBeUndefined();
  });

  it('meta 不是 JSON / 字段非法 / 算法名不认识 → 一律省略', async () => {
    putFiles({ meta: '{not json' });
    expect((await load()).getOtaBundle()).toBeUndefined();

    writeFileSync(
      join(tmpDir, 'dustnote-android.bundle.json'),
      JSON.stringify({
        version: 'not-semver',
        runtimeVersion: '0123456789abcdef',
        hash: sha256(BUNDLE),
        signature: SIG,
        algorithm: 'ecdsa-p256-sha256',
      })
    );
    expect((await load()).getOtaBundle()).toBeUndefined();

    writeFileSync(
      join(tmpDir, 'dustnote-android.bundle.json'),
      JSON.stringify({
        version: '2.5.55',
        runtimeVersion: '0123456789abcdef',
        hash: sha256(BUNDLE),
        signature: 'c2hvcnQ=',
        algorithm: 'ecdsa-p256-sha256',
      })
    );
    expect((await load()).getOtaBundle()).toBeUndefined();

    writeFileSync(
      join(tmpDir, 'dustnote-android.bundle.json'),
      JSON.stringify({
        version: '2.5.55',
        runtimeVersion: '0123456789abcdef',
        hash: sha256(BUNDLE),
        signature: SIG,
        algorithm: 'ed25519',
      })
    );
    expect((await load()).getOtaBundle()).toBeUndefined();
  });

  it('开关关闭（db=false）→ 包存在也不下发，problem=disabled', async () => {
    putFiles();
    db.prepare(`INSERT INTO server_config (key, value) VALUES ('ota_enabled', 'false')`).run();
    const m = await load();
    expect(m.getOtaPolicy()).toEqual({ enabled: false, source: 'db' });
    expect(m.getOtaStatus()).toMatchObject({
      enabled: false,
      source: 'db',
      bundle: null,
      problem: 'disabled',
    });
  });
});

describe('开关：server_config 覆盖 > env', () => {
  it('无覆盖行 → 来源 env，值取 env', async () => {
    const m = await load();
    expect(m.getOtaPolicy()).toEqual({ enabled: true, source: 'env' });
    state.env.androidOtaEnabled = false;
    expect(m.getOtaPolicy()).toEqual({ enabled: false, source: 'env' });
  });

  it('setOtaEnabled 写 server_config 并立即生效', async () => {
    const m = await load();
    expect(m.setOtaEnabled(false)).toMatchObject({ enabled: false, source: 'db' });
    expect(
      (
        db.prepare(`SELECT value FROM server_config WHERE key = 'ota_enabled'`).get() as {
          value: string;
        }
      ).value
    ).toBe('false');
    expect(m.setOtaEnabled(true)).toMatchObject({ enabled: true, source: 'db' });
  });

  it('库不可用 → 读取降级到 env，不抛', async () => {
    state.db = {
      prepare: () => {
        throw new Error('database is locked');
      },
    };
    const m = await load();
    expect(m.getOtaPolicy()).toEqual({ enabled: true, source: 'env' });
    expect(() => m.setOtaEnabled(false)).toThrow('database is locked');
  });
});
