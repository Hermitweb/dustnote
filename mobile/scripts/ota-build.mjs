#!/usr/bin/env node
/**
 * Android 热更新包：打包 → Hermes 字节码 → 签名 → meta
 *
 * 用法（都在仓库根执行）：
 *   node mobile/scripts/ota-build.mjs build [--out <dir>] [--version <semver>]
 *   node mobile/scripts/ota-build.mjs verify --bundle <file> --meta <json>
 *   node mobile/scripts/ota-build.mjs keygen --out-dir <dir>
 *
 * 产物（默认 mobile/dist/ota/）：
 *   dustnote-android.bundle        Hermes 字节码（APK 原生层直接加载）
 *   dustnote-android.bundle.json   meta：version / runtimeVersion / hash / signature
 * 两个文件一起放进服务器的 /downloads/ 目录即发布；服务端会校验 hash 与 meta 一致才下发。
 *
 * 签名：ECDSA P-256 / SHA-256（DER）。选它而不是 Ed25519，是因为 Android 13 以下
 * 的系统 JCA 没有 Ed25519，而 minSdk 是 23；P-256 全版本可用，不必为验签再引一个库。
 *
 * 私钥来源（二选一）：DUSTNOTE_OTA_PRIVATE_KEY（PEM 全文）/ DUSTNOTE_OTA_PRIVATE_KEY_FILE（路径）。
 * 公钥：mobile/android/ota-public-key.hex（DUSTNOTE_OTA_PUBLIC_KEY_HEX 可覆盖）——
 * 必须与 APK 内置的一致。构建结束用公钥自验一遍，不匹配直接失败：
 * 「签了但设备验不过」的包不能流出。
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { computeNativeFingerprint } from './ota-fingerprint.mjs';

const require = createRequire(import.meta.url);
const scriptDir = dirname(fileURLToPath(import.meta.url));
const mobileDir = resolve(scriptDir, '..');
const repoRoot = resolve(mobileDir, '..');

export const ALGORITHM = 'ecdsa-p256-sha256';
export const BUNDLE_NAME = 'dustnote-android.bundle';
export const META_NAME = `${BUNDLE_NAME}.json`;
const DEFAULT_OUT_DIR = join(mobileDir, 'dist', 'ota');
const PUBLIC_KEY_FILE = join(mobileDir, 'android', 'ota-public-key.hex');

const SEMVER_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

// ========== 密钥与签名 ==========

/** 十六进制 SPKI DER → KeyObject；只接受 P-256（与 APK 内置公钥的曲线必须一致） */
export function publicKeyFromHex(hex) {
  const clean = String(hex).trim().toLowerCase();
  if (!/^[a-f0-9]+$/.test(clean) || clean.length % 2 !== 0) {
    throw new Error('公钥不是合法的十六进制');
  }
  const key = createPublicKey({ key: Buffer.from(clean, 'hex'), format: 'der', type: 'spki' });
  const details = key.asymmetricKeyDetails ?? {};
  if (key.asymmetricKeyType !== 'ec' || details.namedCurve !== 'prime256v1') {
    throw new Error(
      `公钥必须是 EC P-256，实际：${key.asymmetricKeyType} ${details.namedCurve ?? ''}`
    );
  }
  return key;
}

/** 读取内置公钥（DUSTNOTE_OTA_PUBLIC_KEY_HEX 覆盖 > 仓库文件） */
export function loadPublicKey() {
  const fromEnv = (process.env.DUSTNOTE_OTA_PUBLIC_KEY_HEX ?? '').trim();
  if (fromEnv) return publicKeyFromHex(fromEnv);
  if (!existsSync(PUBLIC_KEY_FILE)) {
    throw new Error(`缺少 ${PUBLIC_KEY_FILE}：先用 keygen 生成密钥对，再把公钥十六进制写进去`);
  }
  return publicKeyFromHex(readFileSync(PUBLIC_KEY_FILE, 'utf8'));
}

function loadPrivateKeyPem() {
  const inline = (process.env.DUSTNOTE_OTA_PRIVATE_KEY ?? '').trim();
  if (inline) return inline;
  const file = (process.env.DUSTNOTE_OTA_PRIVATE_KEY_FILE ?? '').trim();
  if (file) {
    if (!existsSync(file))
      throw new Error(`DUSTNOTE_OTA_PRIVATE_KEY_FILE 指向的文件不存在：${file}`);
    return readFileSync(file, 'utf8').trim();
  }
  throw new Error(
    '未提供签名私钥：设置 DUSTNOTE_OTA_PRIVATE_KEY（PEM 全文）或 DUSTNOTE_OTA_PRIVATE_KEY_FILE（PEM 路径）'
  );
}

/** 对包字节签名，返回 DER 编码的 base64（Android 侧用 SHA256withECDSA 验） */
export function signBundle(bytes, privateKeyPem) {
  const key = createPrivateKey(privateKeyPem);
  const details = key.asymmetricKeyDetails ?? {};
  if (key.asymmetricKeyType !== 'ec' || details.namedCurve !== 'prime256v1') {
    throw new Error(
      `私钥必须是 EC P-256，实际：${key.asymmetricKeyType} ${details.namedCurve ?? ''}`
    );
  }
  return sign('sha256', bytes, { key, dsaEncoding: 'der' }).toString('base64');
}

export function verifyBundle(bytes, signatureBase64, publicKey) {
  try {
    return verify('sha256', bytes, publicKey, Buffer.from(signatureBase64, 'base64'));
  } catch {
    return false;
  }
}

/** 生成 P-256 密钥对。privateKeyPkcs8Pem / publicKeySpkiDerHex */
export function generateKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    privateKeyPkcs8Pem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeySpkiDerHex: publicKey.export({ type: 'spki', format: 'der' }).toString('hex'),
  };
}

// ========== meta ==========

/**
 * meta 的唯一校验口径（与服务端 services/ota.ts、shared 的清单 schema 保持一致）。
 * 返回规范化后的 meta；不合法直接抛。
 */
export function validateMeta(input) {
  const meta = input ?? {};
  const fail = (why) => {
    throw new Error(`meta 非法：${why}`);
  };
  if (typeof meta.version !== 'string' || !SEMVER_RE.test(meta.version))
    fail('version 必须是 semver');
  if (typeof meta.runtimeVersion !== 'string' || !/^[a-f0-9]{8,64}$/.test(meta.runtimeVersion)) {
    fail('runtimeVersion 必须是 8~64 位小写十六进制');
  }
  if (typeof meta.hash !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(meta.hash))
    fail('hash 必须是 sha256:<64 位十六进制>');
  if (
    typeof meta.signature !== 'string' ||
    meta.signature.length === 0 ||
    meta.signature.length > 1024
  ) {
    fail('signature 缺失或过长');
  }
  const sigBytes = Buffer.from(meta.signature, 'base64');
  if (
    sigBytes.length < 70 ||
    sigBytes.length > 144 ||
    sigBytes.toString('base64') !== meta.signature
  ) {
    fail('signature 不是合法的 ECDSA DER 签名');
  }
  if (meta.algorithm !== ALGORITHM) fail(`algorithm 必须是 ${ALGORITHM}`);
  // 可选：JS 包引用的 drawable 资源名（来自 APK，不在包内）。只做形状校验，供展示与排障。
  let assets;
  if (meta.assets !== undefined) {
    if (!Array.isArray(meta.assets) || meta.assets.length > 500)
      fail('assets 必须是不超过 500 项的数组');
    for (const a of meta.assets) {
      if (typeof a !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(a))
        fail(`assets 含非法资源名：${String(a)}`);
    }
    assets = [...new Set(meta.assets)].sort();
  }
  return {
    format: 1,
    platform: 'android',
    version: meta.version,
    runtimeVersion: meta.runtimeVersion,
    hash: meta.hash,
    signature: meta.signature,
    algorithm: ALGORITHM,
    ...(assets ? { assets } : {}),
    builtAt: typeof meta.builtAt === 'string' ? meta.builtAt : new Date().toISOString(),
  };
}

// ========== 构建链路 ==========

function resolveFromRn(relPath) {
  const rnPkg = require.resolve('react-native/package.json', { paths: [mobileDir, repoRoot] });
  return join(dirname(rnPkg), relPath);
}

function hermescPath() {
  const bin =
    process.platform === 'win32'
      ? ['win64-bin', 'hermesc.exe']
      : process.platform === 'darwin'
        ? ['osx-bin', 'hermesc']
        : ['linux64-bin', 'hermesc'];
  const p = resolveFromRn(join('sdks', 'hermesc', ...bin));
  if (!existsSync(p)) throw new Error(`找不到 Hermes 编译器：${p}（react-native 包不完整？）`);
  return p;
}

/**
 * Hermes 字节码文件头：offset 0 是 magic 0xC61FBC03C103191F（即 0x1F1903C103BC1FC6 的小端字节序），
 * 随后 4 字节是字节码版本（uint32 LE），再 20 字节是版本哈希。
 */
const HERMES_MAGIC = Buffer.from('c61fbc03c103191f', 'hex');

export function isHermesBytecode(buf) {
  // 文件头共 32 字节：magic 8 + 版本 4 + 版本哈希 20
  return Buffer.isBuffer(buf) && buf.length >= 32 && buf.subarray(0, 8).equals(HERMES_MAGIC);
}

/** 字节码版本（由 APK 的 hermes-android 决定；写进 meta 便于排障） */
export function hermesBytecodeVersion(buf) {
  return isHermesBytecode(buf) ? buf.readUInt32LE(8) : null;
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    shell: false,
    ...opts,
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.error) throw new Error(`无法执行 ${cmd}：${r.error.message}`);
  // hermesc 的「变量未声明」warning 会把整行压缩后的源码（上 MB）连同代码框一起打出来；
  // 成功时只报条数（正式 APK 构建同样有这些 warning），失败时只透出 error 行。
  const errLines = (r.stderr ?? '').split('\n');
  const short = (l) => l.length > 0 && l.length <= 400;
  const warnings = errLines.filter((l) => /warning:/.test(l.slice(0, 200))).length;
  if (warnings > 0) {
    process.stderr.write(
      `  ${cmd.split(/[\\/]/).pop()}: ${warnings} 条 warning（未声明的全局变量等，正式 APK 构建同样存在）\n`
    );
  }
  if (r.status !== 0) {
    for (const line of errLines.filter(short).slice(-12)) process.stderr.write(`${line}\n`);
    const lastError = errLines.filter((l) => /error:/.test(l.slice(0, 200)) && short(l)).pop();
    throw new Error(
      `${cmd} ${args[0]} 失败（exit ${r.status}）${lastError ? `：${lastError.trim().slice(0, 200)}` : ''}`
    );
  }
}

function listFilesRec(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) listFilesRec(full, out);
    else out.push(full);
  }
  return out;
}

export function buildOtaBundle({ outDir = DEFAULT_OUT_DIR, version } = {}) {
  const pkgVersion = JSON.parse(readFileSync(join(mobileDir, 'package.json'), 'utf8')).version;
  const finalVersion = (version ?? pkgVersion).trim();
  if (!SEMVER_RE.test(finalVersion)) throw new Error(`version 不是 semver：${finalVersion}`);

  const tmp = mkdtempSync(join(tmpdir(), 'dustnote-ota-'));
  try {
    const jsBundle = join(tmp, 'index.android.bundle');
    const hbcBundle = join(tmp, 'index.android.hbc');
    const assetsDir = join(tmp, 'assets');

    const cli = resolveFromRn('cli.js');
    run(
      process.execPath,
      [
        cli,
        'bundle',
        '--platform',
        'android',
        '--dev',
        'false',
        '--entry-file',
        join(mobileDir, 'index.js'),
        '--bundle-output',
        jsBundle,
        '--assets-dest',
        assetsDir,
        '--reset-cache',
      ],
      { cwd: mobileDir }
    );

    // 加载器只替换 JS 包，图片资源在运行时仍从 APK 的 drawable 目录取（按资源名引用）。
    // 所以：已有资源照常可用；JS 里新增的图片在旧 APK 上不存在——RN 只会渲染不出，
    // 不会崩。把资源清单记进 meta，管理台和排障时能一眼看出包依赖了哪些 drawable。
    // 同一张图在各密度目录（drawable-mdpi/hdpi/…）各一份，资源名相同，去重后再记
    const assets = [...new Set(listFilesRec(assetsDir).map((p) => basename(p)))].sort();
    if (assets.length > 0) {
      console.log(
        `  JS 包引用 ${assets.length} 个图片资源（来自 APK，不在热更新包内）：${assets.join(', ')}`
      );
    }

    // -emit-binary 而不是新版本 CLI 的 -w 短选项：RN 0.74 自带的 hermesc 还是
    // LLVM 风格的旧命令行，不认 -w；-emit-binary 在新旧两代 CLI 上都可用。
    run(hermescPath(), ['-O', '-emit-binary', '-out', hbcBundle, jsBundle]);

    const hbc = readFileSync(hbcBundle);
    if (!isHermesBytecode(hbc))
      throw new Error('hermesc 产物不是 Hermes 字节码（文件头 magic 不符）');

    const hash = `sha256:${createHash('sha256').update(hbc).digest('hex')}`;
    const signature = signBundle(hbc, loadPrivateKeyPem());
    const publicKey = loadPublicKey();
    if (!verifyBundle(hbc, signature, publicKey)) {
      throw new Error(
        '签名自验失败：签名私钥与内置公钥（mobile/android/ota-public-key.hex）不是一对'
      );
    }

    const meta = validateMeta({
      version: finalVersion,
      runtimeVersion: computeNativeFingerprint(mobileDir).fingerprint,
      hash,
      signature,
      algorithm: ALGORITHM,
      assets,
      builtAt: new Date().toISOString(),
    });

    mkdirSync(outDir, { recursive: true });
    copyFileSync(hbcBundle, join(outDir, BUNDLE_NAME));
    writeFileSync(join(outDir, META_NAME), `${JSON.stringify(meta, null, 2)}\n`);
    return {
      outDir,
      bundle: join(outDir, BUNDLE_NAME),
      meta: join(outDir, META_NAME),
      metaJson: meta,
      bytes: hbc.length,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function verifyOtaBundle(bundlePath, metaPath, publicKey = loadPublicKey()) {
  const meta = validateMeta(JSON.parse(readFileSync(metaPath, 'utf8')));
  const bytes = readFileSync(bundlePath);
  const hash = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  if (hash !== meta.hash)
    throw new Error(`hash 不匹配：meta=${meta.hash.slice(0, 23)}… 文件=${hash.slice(0, 23)}…`);
  if (!isHermesBytecode(bytes)) throw new Error('不是 Hermes 字节码');
  if (!verifyBundle(bytes, meta.signature, publicKey))
    throw new Error('签名校验失败：不是内置公钥对应的私钥签的');
  return meta;
}

function keygen(outDir) {
  if (!outDir) throw new Error('keygen 需要 --out-dir <目录>（放在仓库之外的稳妥位置）');
  mkdirSync(outDir, { recursive: true });
  const priv = join(outDir, 'android-ota-private-key.pem');
  const pub = join(outDir, 'android-ota-public-key.hex');
  if (existsSync(priv) || existsSync(pub))
    throw new Error(`${outDir} 下已有密钥文件，拒绝覆盖（换一个目录）`);
  const kp = generateKeyPair();
  writeFileSync(priv, kp.privateKeyPkcs8Pem, { mode: 0o600 });
  writeFileSync(pub, `${kp.publicKeySpkiDerHex}\n`);
  console.log(`私钥（务必备份，勿入库）：${priv}`);
  console.log(`公钥（写入 mobile/android/ota-public-key.hex）：${kp.publicKeySpkiDerHex}`);
}

// ========== CLI ==========
function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const isMain =
  Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const [command] = process.argv.slice(2);
  if (command === 'build') {
    const r = buildOtaBundle({
      outDir: arg('--out') ? resolve(arg('--out')) : undefined,
      version: arg('--version'),
    });
    console.log(
      `✓ 热更新包 v${r.metaJson.version}  runtime ${r.metaJson.runtimeVersion}  ${(r.bytes / 1024).toFixed(0)} KB`
    );
    console.log(`  ${r.bundle}`);
    console.log(`  ${r.meta}`);
  } else if (command === 'verify') {
    if (!arg('--bundle') || !arg('--meta'))
      throw new Error('verify 需要 --bundle <file> --meta <json>');
    const meta = verifyOtaBundle(resolve(arg('--bundle')), resolve(arg('--meta')));
    console.log(`✓ 校验通过 v${meta.version}  runtime ${meta.runtimeVersion}`);
  } else if (command === 'keygen') {
    keygen(arg('--out-dir') ? resolve(arg('--out-dir')) : undefined);
  } else {
    console.error('用法：ota-build.mjs <build|verify|keygen> [...参数]');
    process.exit(1);
  }
}
