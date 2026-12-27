#!/usr/bin/env node
/**
 * 构建包装：确保 esbuild 二进制位于系统临时目录，再执行后续命令。
 *
 * 背景：部分 Windows 实时防护会锁定「工作目录内进程」新建的文件，
 * esbuild 在 transform 时用的临时文件随后被自身删除，于是报
 * `remove <tmp>: Access is denied`，构建随机失败。把二进制复制到
 * %TEMP% 下运行可以规避（同类二进制，hash 不变）。
 *
 * 仅在没有显式设置 ESBUILD_BINARY_PATH 且平台为 win32 时生效；
 * 其他平台/已配置的环境原样透传，不影响 CI。
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);
const require = createRequire(join(ROOT, 'package.json'));

function ensureEsbuildBinary() {
  if (process.env.ESBUILD_BINARY_PATH) return;
  if (process.platform !== 'win32') return;
  try {
    const pkg = `@esbuild/${process.platform}-${process.arch}`;
    const src = require.resolve(`${pkg}/esbuild.exe`);
    const dir = join(tmpdir(), 'dustnote-esbuild');
    const dst = join(dir, 'esbuild.exe');
    if (!existsSync(dst)) {
      mkdirSync(dir, { recursive: true });
      copyFileSync(src, dst);
    }
    process.env.ESBUILD_BINARY_PATH = dst;
  } catch {
    // 解析不到平台包就保持默认，让 esbuild 自己报出原始错误。
  }
}

ensureEsbuildBinary();

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) {
  console.error('usage: node scripts/esbuild-binary.mjs <command> [args...]');
  process.exit(2);
}

// Windows 下 vite 是 .cmd shim，必须借 shell 才能起；但 Node 对
// 「shell: true + args」会告 DEP0190（参数不转义）。这里改成手工拼命令行，
// 对含空格的参数加引号，既保留 shim 解析又不触发弃用。
// POSIX 上没有 shim，且不能把整条命令行交给 spawn：shell: false 时命令名会变成
// "vite build" 而 ENOENT（CI 实测）。按参数数组原样起。
const quote = (s) => (/\s/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);
const child =
  process.platform === 'win32'
    ? spawn([cmd, ...args].map(quote).join(' '), {
        stdio: 'inherit',
        env: process.env,
        shell: true,
      })
    : spawn(cmd, args, { stdio: 'inherit', env: process.env });
child.on('error', (err) => {
  // 起不来（命令不存在 / 无执行权限）时给一句能读的说明，而不是抛未捕获的 error 事件
  console.error(`esbuild-binary: 无法启动 ${cmd}：${err.message}`);
  process.exit(127);
});
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});
