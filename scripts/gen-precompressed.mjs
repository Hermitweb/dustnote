#!/usr/bin/env node
/**
 * 构建期预压缩静态资产（配 deploy/nginx.conf 的 gzip_static on）
 *
 * 为什么构建期而不是请求时：nginx gzip_static 直接吐 .gz 文件，
 * 省掉每个静态请求的实时压缩 CPU 与首字节延迟；zstd 压缩率比 gzip 高
 * 15~25% 且解压更快，支持 br/gz 的浏览器由 nginx 按请求头挑选。
 * 未生成 .gz 的文件（如新增 public 资产）自动回落 gzip on，行为不回退。
 *
 * 用法：node scripts/gen-precompressed.mjs [distDir]
 * 默认 web/dist。跳过已在压缩状态的产物（*.gz / *.zst / 图片 / 字体——
 * woff2 本身已是压缩格式，再压无收益）。
 */
import { createGzip, createZstdCompress } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';

const SKIP_EXT = new Set([
  '.gz',
  '.zst',
  '.br',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.woff',
  '.woff2',
  // 加密产物与清单：极小或已在压缩形态
  '.map',
]);

/** gzip -9 上限与 nginx gzip 默认级别对齐压缩率（体积优先，构建期一次成本） */
const GZIP_LEVEL = 9;
/** 跳过过小的文件：压缩头开销可能超过收益，nginx gzip_min_length 同款阈值 */
const MIN_BYTES = 256;

function shouldSkip(name) {
  return SKIP_EXT.has(extname(name).toLowerCase());
}

async function walk(dir, out = []) {
  for (const name of await readdir(dir)) {
    const p = join(dir, name);
    const st = await stat(p);
    if (st.isDirectory()) await walk(p, out);
    else if (!shouldSkip(name) && st.size >= MIN_BYTES) out.push(p);
  }
  return out;
}

async function compress(src) {
  // mtime 对比：重复构建时只压新增/变化的文件
  const targets = [
    [`${src}.gz`, createGzip({ level: GZIP_LEVEL })],
    [`${src}.zst`, createZstdCompress()],
  ];
  let srcMtime;
  try {
    srcMtime = (await stat(src)).mtimeMs;
  } catch {
    return; // 构建期间被清理，跳过
  }
  for (const [dest, transform] of targets) {
    try {
      const destStat = await stat(dest);
      if (destStat.mtimeMs >= srcMtime) continue;
    } catch {
      /* 不存在 → 压 */
    }
    await pipeline(createReadStream(src), transform, createWriteStream(dest));
  }
}

const root = process.argv[2] ?? 'web/dist';
const files = await walk(root);
await Promise.all(files.map((f) => compress(f)));
console.log(`✓ 预压缩完成：${root} 共 ${files.length} 个文件（gz + zstd）`);
