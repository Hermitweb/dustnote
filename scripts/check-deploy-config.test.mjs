/**
 * 部署配置守卫的测试（pnpm test:monitoring）
 *
 * 与 check-ui-scale 同款理由：不会红的守卫等于没有守卫。这里逐条喂违例，
 * 确认「源码回落运营地址」与「发布工作流漏注入」都真的抓得住。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkDeploymentFallback,
  checkWorkflowDeployUrl,
  checkConfigComment,
} from './check-deploy-config.mjs';

test('源码回落为空：不报', () => {
  assert.deepEqual(
    checkDeploymentFallback(
      "export const DEPLOY_DEFAULT_SERVER_URL =\n  process.env.DUSTNOTE_DEPLOY_URL || '';\n"
    ),
    []
  );
});

test('源码回落了具体运营地址：要报（漏注入会把用户引到该服务器）', () => {
  const got = checkDeploymentFallback(
    "export const DEPLOY_DEFAULT_SERVER_URL =\n  process.env.DUSTNOTE_DEPLOY_URL || 'https://napi.iniess.cn';\n"
  );
  assert.equal(got.length, 1);
  assert.match(got[0], /napi\.iniess\.cn/);
});

test('赋值结构变了：报「找不到」，不静默通过', () => {
  const got = checkDeploymentFallback('export const X = 1;');
  assert.equal(got.length, 1);
  assert.match(got[0], /找不到/);
});

const WF_OK = [
  'jobs:',
  '  build-miniprogram:',
  '    runs-on: ubuntu-latest',
  '    env:',
  '      DUSTNOTE_DEPLOY_URL: https://napi.iniess.cn',
  '    steps:',
  '      - run: echo hi',
].join('\n');

test('发布工作流注入 https 引导地址：不报', () => {
  assert.deepEqual(checkWorkflowDeployUrl(WF_OK, 'release.yml', ['build-miniprogram']), []);
});

test('发布工作流漏注入引导地址：要报', () => {
  const got = checkWorkflowDeployUrl(
    WF_OK.replace('      DUSTNOTE_DEPLOY_URL: https://napi.iniess.cn\n', ''),
    'release.yml',
    ['build-miniprogram']
  );
  assert.equal(got.length, 1);
  assert.match(got[0], /DUSTNOTE_DEPLOY_URL/);
});

test('引导地址是明文 http：要报（weapp 只放行 https）', () => {
  const got = checkWorkflowDeployUrl(
    WF_OK.replace('https://napi.iniess.cn', 'http://napi.iniess.cn'),
    'release.yml',
    ['build-miniprogram']
  );
  assert.equal(got.length, 1);
  assert.match(got[0], /https/);
});

test('工作流里找不到对应 job：要报，不静默通过', () => {
  const got = checkWorkflowDeployUrl(WF_OK, 'ci.yml', ['build-miniprogram-weapp']);
  assert.equal(got.length, 1);
  assert.match(got[0], /build-miniprogram-weapp/);
});

test('配置注释与代码口径一致：留空=不预置', () => {
  assert.deepEqual(checkConfigComment('留空 = 不预置引导（走选择页手动填地址）'), []);
});

test('配置注释仍宣称「留空 = 官方实例兜底」：要报', () => {
  const got = checkConfigComment('留空 = 官方实例兜底，等于官方发布包的默认行为。');
  assert.equal(got.length, 1);
  assert.match(got[0], /官方实例兜底/);
});
