const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const target = process.argv[2];
const isDev = process.argv[3] === '--watch';

const ALLOWED_TARGETS = ['weapp', 'swan', 'alipay', 'tt', 'jd', 'qq', 'h5'];
if (!target || !ALLOWED_TARGETS.includes(target)) {
  console.error('Usage: node scripts/build.js <target> [--watch]');
  console.error('Targets: weapp, swan, alipay, tt, jd, qq, h5');
  process.exit(1);
}

// Taro's webpack 5 build uses crypto hashes that require legacy OpenSSL
// providers on Node.js 17+ (especially Node.js 24 on Windows).
process.env.NODE_OPTIONS = (process.env.NODE_OPTIONS || '') + ' --openssl-legacy-provider';
process.env.NODE_OPTIONS = process.env.NODE_OPTIONS.trim();

const taroBin = require.resolve('@tarojs/cli/bin/taro');
const args = ['build', '--type', target];
if (isDev) {
  args.push('--watch');
}

/**
 * 构建后注入 DUSTNOTE_APPID 到产物里的 project.config.json。
 *
 * 只改写 dist/ 下的产物，源码仓库不动 —— 部署方在界面填好 AppID 后按生成的
 * 命令构建即可，不需要（也不应该）改任何源文件。非 weapp 目标没有该文件，
 * 直接跳过。
 */
async function injectAppId() {
  const appId = process.env.DUSTNOTE_APPID;
  if (!appId) return;
  const projectConfigPath = path.resolve(__dirname, '..', 'dist', 'project.config.json');
  if (!fs.existsSync(projectConfigPath)) return;

  const { applyMiniProgramAppId } = await import(
    pathToFileURL(path.resolve(__dirname, '..', '..', 'scripts', 'miniprogram-appid.mjs')).href
  );
  const raw = fs.readFileSync(projectConfigPath, 'utf8');
  const patched = applyMiniProgramAppId(JSON.parse(raw), appId);
  // 保留 Taro 输出的 2 空格缩进，末尾补换行
  fs.writeFileSync(projectConfigPath, `${JSON.stringify(patched, null, 2)}\n`);
  console.log(`DUSTNOTE_APPID 已注入构建产物：${projectConfigPath}`);
}

async function main() {
  const result = spawnSync(process.execPath, [taroBin, ...args], {
    stdio: 'inherit',
    cwd: process.cwd(),
  });

  if ((result.status ?? 1) !== 0) process.exit(result.status ?? 1);

  try {
    await injectAppId();
  } catch (err) {
    console.error(`DUSTNOTE_APPID 注入失败：${err.message}`);
    process.exit(1);
  }
  process.exit(0);
}

main();
