import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidMiniProgramAppId, applyMiniProgramAppId } from './miniprogram-appid.mjs';

test('isValidMiniProgramAppId: 空值合法，形状校验收紧', () => {
  assert.equal(isValidMiniProgramAppId(''), true);
  assert.equal(isValidMiniProgramAppId('   '), true);
  assert.equal(isValidMiniProgramAppId('wx29cbaab430c2a098'), true);
  assert.equal(isValidMiniProgramAppId('wx29CBAAB430C2A098'), false, '大写不合法');
  assert.equal(isValidMiniProgramAppId('29cbaab430c2a098'), false, '缺 wx 前缀');
  assert.equal(isValidMiniProgramAppId('wx29cbaab430c2a09'), false, '位数不足');
  assert.equal(isValidMiniProgramAppId('wx29cbaab430c2a098z'), false, '超长');
});

test('applyMiniProgramAppId: 未填时原样返回（同一引用）', () => {
  const cfg = { appid: 'wx29cbaab430c2a098', projectname: 'dustnote' };
  assert.equal(applyMiniProgramAppId(cfg, ''), cfg);
  assert.equal(applyMiniProgramAppId(cfg, '  '), cfg);
  assert.equal(applyMiniProgramAppId(cfg, undefined), cfg);
});

test('applyMiniProgramAppId: 合法值写入且不改动入参', () => {
  const cfg = { appid: 'wx0000000000000000', projectname: 'dustnote' };
  const out = applyMiniProgramAppId(cfg, ' wx29cbaab430c2a098 ');
  assert.equal(out.appid, 'wx29cbaab430c2a098');
  assert.equal(out.projectname, 'dustnote');
  assert.equal(cfg.appid, 'wx0000000000000000', '入参未被就地修改');
});

test('applyMiniProgramAppId: 非法值抛错，避免产出坏包', () => {
  assert.throws(() => applyMiniProgramAppId({}, 'nope'), /格式非法/);
  assert.throws(() => applyMiniProgramAppId({}, 'wx29CBAAB430C2A098'), /格式非法/);
});
