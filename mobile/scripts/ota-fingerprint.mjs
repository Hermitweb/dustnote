#!/usr/bin/env node
/**
 * Android 热更新 · 原生指纹（runtimeVersion）
 *
 * 对「会影响原生运行时」的输入算一个指纹。APK 构建时算一次写进 BuildConfig，
 * 热更新包构建时再算一次写进 meta；设备只接受两者相等的包——JS 是跟着某一版原生
 * 代码打的，原生变了还下发旧 JS，启动即崩。
 *
 * 纳入指纹的输入（刻意不含 JS 源码——JS 改动正是热更新要免装的那部分）：
 *   1. mobile/android/**（Kotlin / Manifest / gradle 配置 / 资源）
 *   2. react-native 版本（决定 Hermes 字节码版本与 RN 原生 API）
 *   3. 所有带 android/ 目录的依赖及其已安装版本（新装一个带原生代码的 npm 包 = 原生变动）
 *   4. mobile/react-native.config.js（决定哪些模块被 autolink）
 *
 * 归一化，保证同一份提交在 Windows 开发机与 Linux CI 上算出同一个值：
 *   - CRLF → LF（git autocrlf 会改工作区字节）
 *   - build.gradle 里的 versionCode / versionName 替换成占位符（发版 bump 版本号不是原生变动）
 *
 * 不计入指纹的还有：构建产物、本机路径与签名材料、app/src/test 与 androidTest（见 EXCLUDED_*）。
 *
 * 用法：node mobile/scripts/ota-fingerprint.mjs   → stdout 只输出 16 位十六进制指纹
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 排除的目录段：构建产物与 IDE 缓存，内容随本机状态变化。
 * 所有以 `.` 开头的条目（目录或文件）一律跳过：local.properties 之外的
 * .keystore-base64.txt、.mimosa/ 会话状态、.idea/ 这类只存在于某台机器上，
 * 纳入指纹会让本地与 CI 永远算不到同一个值。
 */
const EXCLUDED_DIRS = new Set(['build', '.gradle', '.cxx', '.idea', '.kotlin']);
/** 排除的文件：本机路径、签名材料、密钥（都不影响运行时行为，且不应进入任何哈希） */
const EXCLUDED_FILE_RE =
  /(^|\/)(local\.properties|keystore\.properties|ota-public-key\.hex|keystore[^/]*|[^/]*\.(keystore|jks|iml|pem|key|log))$/;

const FINGERPRINT_LENGTH = 16;

/** Buffer 里的 CRLF 归一成 LF（二进制文件里出现 0D 0A 也同样处理，仍是确定性的） */
export function normalizeLineEndings(buf) {
  let hasCrlf = false;
  for (let i = 0; i < buf.length - 1; i++) {
    if (buf[i] === 0x0d && buf[i + 1] === 0x0a) {
      hasCrlf = true;
      break;
    }
  }
  if (!hasCrlf) return buf;
  const dst = Buffer.alloc(buf.length);
  let w = 0;
  for (let k = 0; k < buf.length; k++) {
    if (buf[k] === 0x0d && buf[k + 1] === 0x0a) continue;
    dst[w++] = buf[k];
  }
  return dst.subarray(0, w);
}

/** versionCode / versionName 不是原生变动：发版只 bump 版本号时，旧 APK 应继续吃新 JS 包 */
export function normalizeGradle(text) {
  return text
    .replace(/versionCode\s+\d+/g, 'versionCode <n>')
    .replace(/versionName\s+"[^"]*"/g, 'versionName "<v>"');
}

/**
 * gradle 发行包地址只保留版本号：仓库里指向国内镜像，CI 发版时会 sed 成官方源，
 * 二者构建出的 APK 运行时等价，不该因此算成两个原生版本。
 */
export function normalizeGradleWrapper(text) {
  return text.replace(
    /distributionUrl=.*?gradle-(\d[\d.]*)-(?:all|bin)\.zip/g,
    'distributionUrl=<gradle-$1>'
  );
}

function listFiles(dir, base = dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.') || EXCLUDED_DIRS.has(name)) continue;
    const full = join(dir, name);
    const rel = relative(base, full).split('\\').join('/');
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      listFiles(full, base, out);
    } else if (st.isFile()) {
      // 单测与仪器测试不参与运行时：改一行测试不该算成一个新的原生版本
      if (/^app\/src\/(test|androidTest)\//.test(rel)) continue;
      if (EXCLUDED_FILE_RE.test(rel) || EXCLUDED_FILE_RE.test(name)) continue;
      out.push(rel);
    }
  }
  return out;
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/** 在 pnpm hoisted（仓库根）与独立（mobile/node_modules）两种布局下定位依赖目录 */
export function resolvePackageDir(name, mobileDir) {
  const repoRoot = resolve(mobileDir, '..');
  const candidates = [
    join(mobileDir, 'node_modules', ...name.split('/')),
    join(repoRoot, 'node_modules', ...name.split('/')),
  ];
  for (const c of candidates) {
    if (existsSync(join(c, 'package.json'))) return c;
  }
  return null;
}

/**
 * @param {string} mobileDir mobile/ 目录绝对路径
 * @returns {{ fingerprint: string, inputs: Record<string, string> }}
 */
export function computeNativeFingerprint(mobileDir) {
  const inputs = {};

  // 1. android/ 目录
  const androidDir = join(mobileDir, 'android');
  for (const rel of listFiles(androidDir)) {
    const raw = readFileSync(join(androidDir, rel));
    let content = normalizeLineEndings(raw);
    if (rel === 'app/build.gradle') {
      content = Buffer.from(normalizeGradle(content.toString('utf8')), 'utf8');
    } else if (rel === 'gradle/wrapper/gradle-wrapper.properties') {
      content = Buffer.from(normalizeGradleWrapper(content.toString('utf8')), 'utf8');
    }
    inputs[`android/${rel}`] = sha256(content);
  }

  // 2. react-native 版本
  const rnDir = resolvePackageDir('react-native', mobileDir);
  if (!rnDir) throw new Error('找不到 react-native 包：请先在仓库根执行 pnpm install');
  const rnVersion = JSON.parse(readFileSync(join(rnDir, 'package.json'), 'utf8')).version;
  inputs['dep:react-native'] = rnVersion;

  // 3. 带原生代码的依赖
  const pkg = JSON.parse(readFileSync(join(mobileDir, 'package.json'), 'utf8'));
  for (const name of Object.keys(pkg.dependencies ?? {}).sort()) {
    const dir = resolvePackageDir(name, mobileDir);
    if (!dir) continue;
    if (!existsSync(join(dir, 'android'))) continue;
    const version = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version;
    inputs[`dep:${name}`] = version;
  }

  // 4. autolinking 配置
  const rnConfig = join(mobileDir, 'react-native.config.js');
  if (existsSync(rnConfig)) {
    inputs['react-native.config.js'] = sha256(normalizeLineEndings(readFileSync(rnConfig)));
  }

  const serialized = JSON.stringify(
    Object.keys(inputs)
      .sort()
      .map((k) => [k, inputs[k]])
  );
  return {
    fingerprint: sha256(Buffer.from(serialized, 'utf8')).slice(0, FINGERPRINT_LENGTH),
    inputs,
  };
}

/** 只输出指纹，供 gradle 捕获 stdout */
export function printFingerprint(mobileDir) {
  process.stdout.write(computeNativeFingerprint(mobileDir).fingerprint);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const mobileDir = resolve(fileURLToPath(import.meta.url), '..', '..');
  if (process.argv.includes('--verbose')) {
    const { fingerprint, inputs } = computeNativeFingerprint(mobileDir);
    console.log(fingerprint);
    for (const k of Object.keys(inputs).sort()) console.log(`${inputs[k]}  ${k}`);
  } else {
    printFingerprint(mobileDir);
  }
}
