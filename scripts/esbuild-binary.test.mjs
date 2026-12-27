/**
 * esbuild 包装脚本的测试（pnpm test:monitoring）
 *
 * 守的是跨平台差异：Windows 上 vite 是 .cmd shim、必须借 shell 起；POSIX 上不能把
 * 整条命令行交给 spawn（shell: false 时命令名会变成 "vite build" 而 ENOENT——CI 实测
 * 过一次，web 的 build 与 site 的 smoke build 同时红）。这里用无引号的
 * `node --version` 让包装脚本在两种平台都真的起一个子进程并透传输出。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WRAPPER = join(dirname(fileURLToPath(import.meta.url)), 'esbuild-binary.mjs');

test('包装脚本把命令与参数透传给子进程', () => {
  const r = spawnSync(process.execPath, [WRAPPER, process.execPath, '--version'], {
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout.trim(), /^v\d+\.\d+\.\d+/);
});

test('命令不存在时以非零退出，而不是抛未捕获的 error 事件', () => {
  const r = spawnSync(process.execPath, [WRAPPER, 'dustnote-no-such-command'], {
    encoding: 'utf8',
  });
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stderr, /Unhandled 'error' event/);
});
