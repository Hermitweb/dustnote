#!/usr/bin/env node
/**
 * 部署配置守卫（pnpm deploy:check）
 *
 * 起因：小程序发布包的「部署引导地址」此前在源码里写死了一个运营实例域名
 * （miniprogram/src/lib/deployment.ts 的回落值）。自托管构建只要漏注入
 * DUSTNOTE_DEPLOY_URL，产物就会把新用户引导到**别人的服务器**——不是功能失效，
 * 是数据流向错误的目标，且源码审查很难发现（注释还写着「官方发布包行为不变」，
 * 看起来像有意设计）。
 *
 * 它做三件事（任一失败 exit 1）：
 *  1. 源码里的回落必须是空：没有注入 = 不预置引导，走手动填地址；
 *  2. 官方发布/CI 工作流必须显式注入引导地址，且是 https；
 *  3. 构建配置注释不得再宣称「留空 = 官方实例兜底」这类与代码不符的话。
 *
 * 为什么值得单独一份：env:check 管的是「部署清单 vs 代码读取」，
 * 这条管的是「发布配置不许抄进源码」，两者漏出来的故障不同。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { load } from 'js-yaml';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const JSON_OUT = process.argv.includes('--json');

/** 纯函数：源码回落必须是空。测试直接打这里。 */
export function checkDeploymentFallback(deploymentTs) {
  const problems = [];
  const m = /DEPLOY_DEFAULT_SERVER_URL\s*=\s*([^;]+);/.exec(deploymentTs);
  if (!m) {
    problems.push(
      'deployment.ts 里找不到 DEPLOY_DEFAULT_SERVER_URL 赋值：结构变了，请同步这条守卫'
    );
    return problems;
  }
  const expr = m[1].trim();
  const fallback = /\|\|\s*'([^']*)'/.exec(expr);
  const fallbackValue = fallback ? fallback[1] : null;
  if (fallbackValue) {
    problems.push(
      `源码回落了一个具体地址 '${fallbackValue}'：自托管构建漏注入时会把用户引到该服务器。` +
        "请改成空回落（|| ''），官方地址由 release/ci 工作流注入。"
    );
  }
  return problems;
}

/** 纯函数：一份 workflow 里指定 job 必须注入 https 引导地址。 */
export function checkWorkflowDeployUrl(text, label, jobNames) {
  const problems = [];
  let doc;
  try {
    doc = load(text);
  } catch (e) {
    return [`${label} YAML 解析失败：${e.message.split('\n')[0]}`];
  }
  const jobs = (doc && doc.jobs) || {};
  for (const name of jobNames) {
    const job = jobs[name];
    if (!job) {
      problems.push(`${label} 找不到 job ${name}：发布包构建入口变了，请同步这条守卫`);
      continue;
    }
    const url = job.env && job.env.DUSTNOTE_DEPLOY_URL;
    if (!url) {
      problems.push(`${label} 的 ${name} 没有注入 DUSTNOTE_DEPLOY_URL：官方包会失去引导`);
      continue;
    }
    if (!/^https:\/\//.test(String(url))) {
      problems.push(`${label} 的 ${name} 引导地址必须是 https（weapp 只放行 https）：${url}`);
    }
  }
  return problems;
}

/** 纯函数：注释里的口径必须与代码一致（留空=不预置，而不是官方兜底）。 */
export function checkConfigComment(configTs) {
  const problems = [];
  if (/留空\s*=\s*官方实例兜底/.test(configTs)) {
    problems.push(
      'miniprogram/config/index.ts 仍写着「留空 = 官方实例兜底」：与代码不符（留空=不预置引导）'
    );
  }
  return problems;
}

export function checkAll(root = ROOT) {
  const read = (rel) => readFileSync(join(root, rel), 'utf8');
  const deploymentTs = read('miniprogram/src/lib/deployment.ts');
  const configTs = read('miniprogram/config/index.ts');
  const releaseYml = read('.github/workflows/release.yml');
  const ciYml = read('.github/workflows/ci.yml');
  const problems = [
    ...checkDeploymentFallback(deploymentTs),
    ...checkConfigComment(configTs),
    ...checkWorkflowDeployUrl(releaseYml, 'release.yml', ['build-miniprogram']),
    ...checkWorkflowDeployUrl(ciYml, 'ci.yml', ['build-miniprogram-weapp']),
  ];
  return { problems };
}

function main() {
  const { problems } = checkAll();
  if (JSON_OUT) {
    console.log(JSON.stringify({ problems }, null, 2));
    if (problems.length) process.exitCode = 1;
    return;
  }
  if (problems.length) {
    console.error('');
    console.error('[FAIL] 部署配置检查失败：' + problems.length + ' 处');
    for (const p of problems) console.error('  - ' + p);
    console.error('');
    console.error('发布配置不该抄进源码：漏注入的后果是把用户引到别人的服务器。');
    process.exitCode = 1;
    return;
  }
  console.log('OK：引导地址只在发布配置里，源码回落为空，官方构建显式注入 https');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main();
