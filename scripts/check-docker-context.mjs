#!/usr/bin/env node
/**
 * Docker 构建上下文守卫（v2.5.46 服务器升级事故固化）
 *
 * 事故模型：web/src/index.css `@import '../../shared/styles/tokens.css'`，而
 * Dockerfile 的 COPY 是白名单语义（只拷 shared/src 等）。CI 全源树构建与本地
 * vite build 都看不见这个缺口，fix 分支上 docker job 又被跳过（main-only），
 * 缺口一路活到服务器 upgrade.sh 现场构建才炸——"测试全绿但部署必挂"最坏类。
 *
 * 本脚本静态扫描前端源码的跨包相对引用（CSS @import / JS require / 字符串路径），
 * 归一为「顶层包/次级目录」，断言 Dockerfile 构建段的 COPY 白名单覆盖之。
 * 新增跨包资源目录而忘补 COPY 时立即 FAIL。
 *
 * 用法：node scripts/check-docker-context.mjs
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// ── 1) 收集源码里的相对跨包引用（不经过 shell，避免转义地狱）──────────
const SCAN_DIRS = ['web/src', 'miniprogram/src', 'desktop/src', 'shared/src', 'client-core/src'];
// 包根的构建配置常 require 跨包资源（v2.5.46 二次升级实锤：
// web/tailwind.config.js require('../shared/tailwind-colors.mjs')），
// 与源码同等扫描——单列非递归收集，避免与 SCAN_DIRS 重叠遍历
const SCAN_ROOT_FILES = [
  'web/tailwind.config.js',
  'web/postcss.config.js',
  'web/vite.config.ts',
  'desktop/tailwind.config.js',
  'desktop/vite.config.ts',
  'miniprogram/config/index.js',
];
const EXT = /\.(css|scss|ts|tsx|js|mjs)$/;
/** 测试文件不是 Docker 构建输入（`*.test.*` / `*.spec.*`） */
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]s$/;

function* walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    const p = join(dir, name);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) yield* walk(p);
    else if (EXT.test(name)) yield p;
  }
}

/**
 * 扫描跨包相对引用。抽成导出纯函数是为了让自测能拿夹具根验证「什么算跨包」
 * 与「什么不该算」（见 check-docker-context.test.mjs）。
 *
 * **测试文件除外**：`*.test.*` / `*.spec.*` 不参与 Docker 构建，引用仓库里任何
 * 位置的源码都不会影响镜像（client-core 的 clipper-parity.test.ts 就 import 了
 * extensions 的加密模块来交叉验证）。把它们算进来会让与构建无关的测试-import
 * 逼着 Dockerfile 加无用的 COPY。
 */
export function collectCrossPackageRefs(root) {
  const refs = new Set();
  // 引用者 → 由 '../' 链回退解析到仓库根的相对路径。
  // **跨包判定**：解析后路径的顶层目录 ≠ 引用文件自身的顶层目录才算跨
  // （../../state/theme 从 pages/index 解出来仍在 miniprogram 内——同包噪音必须滤掉）
  const scanFile = (file) => {
    if (TEST_FILE.test(file)) return;
    const ownTop = relative(root, file).replace(/\\/g, '/').split('/')[0];
    const src = readFileSync(file, 'utf8');
    // 覆盖 @import '...' 与 require("...") 两族写法（v2.5.46 二次升级实锤：
    // tailwind.config.js 的 require('../shared/tailwind-colors.mjs') 属括号式，
    // 第一版正则只抓了引号式，被放走）
    for (const m of src.matchAll(
      /[(,'"\s]\s*['"`]((?:\.\.\/){1,6}[\w.@-]+(?:\/[\w.@*-]+)*)['"`]/g
    )) {
      const resolvedRel = relative(root, resolve(dirname(file), m[1])).replace(/\\/g, '/');
      if (resolvedRel.startsWith('..')) continue; // 引用出仓库（外部相对），不管
      const refTop = resolvedRel.split('/')[0];
      if (refTop === ownTop) continue; // 同包内目录跳转，Dockerfile 的 COPY <pkg>/src 天然覆盖
      refs.add(resolvedRel);
    }
  };
  for (const scanDir of SCAN_DIRS) {
    for (const file of walk(resolve(root, scanDir))) scanFile(file);
  }
  for (const rel of SCAN_ROOT_FILES) {
    const abs = join(root, rel);
    try {
      if (statSync(abs).isFile()) scanFile(abs);
    } catch {
      /* 配置文件名随脚手架变化，缺失即跳过 */
    }
  }
  return refs;
}

/**
 * 构建脚本里 `node ../<相对路径>` 引用的仓库内文件（按包解析成仓库根相对路径）。
 *
 * 为什么单列：COPY 白名单漏的是「脚本调用的文件」而不是「源码 import 的文件」时，
 * 同样只在镜像构建阶段才炸（v2.5.55：web 的 build 改成
 * `node ../scripts/esbuild-binary.mjs vite build`，Dockerfile 没 COPY scripts/，
 * CI 全源树与本地构建都绿，GHCR 镜像构建 ENOENT）。
 */
export function collectBuildScriptRefs(buildScripts, root = ROOT) {
  const refs = new Set();
  for (const [pkg, cmd] of Object.entries(buildScripts ?? {})) {
    for (const m of String(cmd ?? '').matchAll(/node\s+["']?((?:\.\.\/)+[\w./@-]+)["']?/g)) {
      const rel = relative(root, resolve(root, pkg, m[1])).replace(/\\/g, '/');
      if (!rel.startsWith('..')) refs.add(rel);
    }
  }
  return refs;
}

/** 哪些引用没有被 COPY 白名单覆盖（目录级祖先覆盖与 <pkg>/src 规则同 main） */
export function uncoveredRefs(refs, copySources) {
  const covered = (ref) => copySources.some((c) => ref === c || ref.startsWith(c + '/'));
  return [...refs].filter((ref) => {
    if (covered(ref)) return false;
    const segs = ref.split('/');
    return !(segs[1] === 'src' && copySources.includes(`${segs[0]}/src`));
  });
}

// ── 2) Dockerfile COPY 白名单（构建段，跳过 --from 多阶段拷贝）────────
function collectCopySources(dockerfile) {
  const copySources = [];
  for (const m of dockerfile.matchAll(/^COPY\s+(?!--from)([^\n]+)$/gm)) {
    const parts = m[1].trim().split(/\s+/);
    const srcs = parts.length >= 2 ? parts.slice(0, -1) : parts; // 末参是目标
    for (const s of srcs) {
      if (s.startsWith('$') || s === '.') continue;
      copySources.push(s.replace(/\/+$/, ''));
    }
  }
  return copySources;
}

/** 镜像构建段会执行 build 的 workspace 包（与 Dockerfile 的 pnpm --filter 对齐） */
const BUILD_SCRIPT_PKGS = ['shared', 'client-core', 'server', 'web'];

function readBuildScripts(root) {
  const out = {};
  for (const pkg of BUILD_SCRIPT_PKGS) {
    try {
      const json = JSON.parse(readFileSync(join(root, pkg, 'package.json'), 'utf8'));
      out[pkg] = json.scripts?.build ?? '';
    } catch {
      /* 包缺失或清单损坏：交给各自的构建去报 */
    }
  }
  return out;
}

function main() {
  const refs = collectCrossPackageRefs(ROOT);
  const dockerfile = readFileSync(join(ROOT, 'Dockerfile'), 'utf8');
  const copySources = collectCopySources(dockerfile);

  // 引用路径（如 shared/styles/tokens.css）被覆盖 = 某 COPY 源是它的祖先目录或自身
  const covered = (ref) => copySources.some((c) => ref === c || ref.startsWith(c + '/'));

  // 只校验「跨包目录级」资源引用（package.json/tsconfig 等安装清单在别处 COPY，
  // 深度 ≤2 段的路径如 shared/src/x.ts 已被 COPY shared/src 覆盖——全部按结果判定）
  const failures = [];
  for (const ref of refs) {
    // 不论深度——单文件跨包引用（shared/tailwind-colors.mjs）与目录级
    // （shared/styles/tokens.css）同等校验；深度 <3 放行会让文件级缺口溜走
    // （v2.5.46 二次升级实锤：tailwind.config.js require 单文件被放走）
    if (covered(ref)) continue;
    // 深层源码引用：其 <pkg>/src 顶层若已 COPY 则覆盖
    if (ref.split('/')[1] === 'src' && copySources.includes(`${ref.split('/')[0]}/src`)) continue;
    failures.push(ref);
  }

  // 构建脚本（package.json 的 build）经 node 调用的仓库内文件，同样必须在白名单里
  const buildRefs = collectBuildScriptRefs(readBuildScripts(ROOT));
  const buildFailures = uncoveredRefs(buildRefs, copySources);

  if (failures.length || buildFailures.length) {
    if (failures.length) {
      console.error('[FAIL] 以下跨包资源引用未被 Dockerfile COPY 白名单覆盖：');
      for (const f of failures) console.error('  -', f);
    }
    if (buildFailures.length) {
      console.error('[FAIL] 以下「构建脚本调用的文件」未被 Dockerfile COPY 白名单覆盖：');
      for (const f of buildFailures) console.error('  -', f);
    }
    console.error('修复：构建段补 COPY <源目录> <目标目录>，或将引用改为构建期生成。');
    process.exit(1);
  }
  console.log(
    `✓ docker-context: ${refs.size} 条跨包引用 + ${buildRefs.size} 条构建脚本引用全部被 COPY 白名单覆盖`
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main();
