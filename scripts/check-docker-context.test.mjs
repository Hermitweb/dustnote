/**
 * check-docker-context 自测
 *
 * 两条线：
 * 1. spawn 冒烟：脚本读真实 Dockerfile，在当前仓库状态下必须 exit 0
 *    （锁住「脚本本身无语法/路径崩」这条最低线）；
 * 2. 夹具单测：直接调用导出的 collectCrossPackageRefs，验证跨包判定与
 *    「测试文件不算构建输入」的排除规则——真实仓库只会告诉你好不好，
 *    夹具才能锁定「为什么」。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
  collectCrossPackageRefs,
  collectBuildScriptRefs,
  uncoveredRefs,
} from './check-docker-context.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'check-docker-context.mjs');

test('spawn 冒烟：当前仓库状态下 exit 0', () => {
  const r = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
  assert.equal(
    r.status,
    0,
    `check-docker-context 应在当前仓库状态下 exit 0，实际=${r.status}\n${(r.stdout ?? '') + (r.stderr ?? '')}`
  );
  assert.match(r.stdout ?? '', /docker-context/);
});

/** 造一个最小夹具根：client-core/src 下同时放真实源码与测试文件 */
function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'docker-context-'));
  mkdirSync(join(dir, 'client-core', 'src'), { recursive: true });
  mkdirSync(join(dir, 'shared', 'styles'), { recursive: true });
  mkdirSync(join(dir, 'extensions', 'web-clipper'), { recursive: true });
  // 真实源码的跨包引用：应被收集
  writeFileSync(
    join(dir, 'client-core', 'src', 'real.ts'),
    "import tokens from '../../shared/styles/tokens.css';\n"
  );
  // 测试文件的跨包引用：不算 Docker 构建输入，应被忽略
  writeFileSync(
    join(dir, 'client-core', 'src', 'clipper-parity.test.ts'),
    "import crypto from '../../extensions/web-clipper/crypto.js';\n"
  );
  // 同包内 ../ 跳转：应被忽略
  writeFileSync(
    join(dir, 'client-core', 'src', 'same.ts'),
    "import other from '../src/real.ts';\n"
  );
  return dir;
}

test('夹具：真实源码跨包引用被收集，测试文件与同包跳转被忽略', () => {
  const dir = makeFixture();
  try {
    const refs = [...collectCrossPackageRefs(dir)].sort();
    assert.deepEqual(refs, ['shared/styles/tokens.css']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('夹具：只有测试文件引用跨包资源时，结果为空（不逼 Dockerfile 加 COPY）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'docker-context-'));
  try {
    mkdirSync(join(dir, 'client-core', 'src'), { recursive: true });
    mkdirSync(join(dir, 'extensions', 'web-clipper'), { recursive: true });
    writeFileSync(
      join(dir, 'client-core', 'src', 'x.test.ts'),
      "import crypto from '../../extensions/web-clipper/crypto.js';\n"
    );
    writeFileSync(join(dir, 'extensions', 'web-clipper', 'crypto.js'), 'export const x = 1;\n');
    assert.deepEqual([...collectCrossPackageRefs(dir)], []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('构建脚本里 node ../scripts/... 被解析成仓库根相对路径', () => {
  const refs = collectBuildScriptRefs(
    {
      web: 'tsc -b && node ../scripts/esbuild-binary.mjs vite build',
      server: 'tsc -p tsconfig.json',
    },
    '/repo'
  );
  assert.deepEqual([...refs], ['scripts/esbuild-binary.mjs']);
});

test('构建脚本引用的文件未被 COPY 覆盖 → 报缺口；COPY 单文件或目录都算覆盖', () => {
  const refs = new Set(['scripts/esbuild-binary.mjs']);
  assert.deepEqual(uncoveredRefs(refs, ['shared/src', 'web/src']), ['scripts/esbuild-binary.mjs']);
  assert.deepEqual(uncoveredRefs(refs, ['scripts/esbuild-binary.mjs']), []);
  assert.deepEqual(uncoveredRefs(refs, ['scripts']), []);
});
