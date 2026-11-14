/**
 * UI 文案门禁自身的测试（跑法：pnpm test:monitoring，已进 CI）
 *
 * 与 check-ui-scale.test.mjs 同一动机：门禁自己坏了就不会红，
 * 而不红的检查等于没有检查。这里逐条喂违例与干净样本。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanSource, isViewFile, isAllowed, ALLOWLIST } from './check-ui-text.mjs';

test('抓得住：JSX 文本 / 字符串字面量 / 模板串文本段 / JSX 属性值', () => {
  const cases = [
    ['<Text>加载失败</Text>', '加载失败'],
    ["<a onClick={() => go('详情')}>x</a>", '详情'],
    ['const a = `正文 > 标签：x`;', '正文 > 标签：x'],
    ['<input placeholder="请输入密码" />', '请输入密码'],
    ['<div>{"嵌套 " + name}</div>', '嵌套'],
  ];
  for (const [src, want] of cases) {
    const got = scanSource('web/src/X.tsx', src);
    assert.ok(got.length >= 1, '应当抓到：' + src);
    assert.ok(
      got.some((f) => f.snippet.includes(want)),
      src + ' 应包含 ' + want + '，实际 ' + JSON.stringify(got)
    );
  }
});

test('不误报：注释 / 模块说明符 / 对象键名 / console 参数 / 类型', () => {
  const clean = [
    '// 这是中文注释，不该算界面文案',
    '/* 块注释里的中文也不该算 */',
    "import x from './中文路径';",
    "export * from 'pkg/中文';",
    "const m = { '中文键': 1 };",
    'interface I { 中文属性: string }',
    "console.warn('加载失败', err);",
    "console.error('导出诊断失败', e);",
    "type T = '中文联合成员';",
  ].join('\n');
  assert.deepEqual(scanSource('web/src/Ok.tsx', clean), []);
});

test('对象键名是标识符位置不算，但键值算', () => {
  const got = scanSource('web/src/X.tsx', "const m = { key: '中文值' };");
  assert.equal(got.length, 1);
  assert.match(got[0].snippet, /中文值/);
});

test('console 的实参不算，但 console 里的模板串文本段同样不算', () => {
  assert.deepEqual(scanSource('web/src/X.tsx', 'console.log(`失败 ${x}`);'), []);
});

test('视图层判定：只扫组件/页面/屏幕/入口，测试与词典不扫', () => {
  const yes = [
    'web/src/components/A.tsx',
    'web/src/App.tsx',
    'web/src/main.tsx',
    'web/src/components/AppErrorBoundary.tsx',
    'mobile/src/screens/SettingsScreen.tsx',
    'mobile/src/components/ErrorBoundary.tsx',
    'miniprogram/src/pages/index/index.tsx',
    'desktop/src/main.tsx',
  ];
  const no = [
    'web/src/lib/i18n.ts',
    'web/src/lib/slices/data-slice.ts',
    'web/src/components/A.test.tsx',
    'web/src/locales/zh-CN.ts',
    'mobile/src/lib/i18n.ts',
  ];
  for (const f of yes) assert.equal(isViewFile(f), true, f);
  for (const f of no) assert.equal(isViewFile(f), false, f);
});

test('豁免按整行判定，且只对点名文件生效', () => {
  const rel = 'miniprogram/src/pages/unlock/index.config.ts';
  const line = "  navigationBarTitleText: '解锁',";
  assert.ok(isAllowed(rel, line), 'Taro 原生外壳键应豁免');
  // 同样的中文写在别的文件里不许豁免
  assert.equal(isAllowed('miniprogram/src/pages/unlock/index.tsx', line), undefined);
  // 同一文件里的其它中文不许被这条豁免顺手放行
  assert.equal(isAllowed(rel, "  title: '两回事',"), undefined);
  // 豁免台账每条都要有理由
  for (const a of ALLOWLIST) {
    assert.ok(a.file && a.pattern && a.reason, '豁免项字段不全：' + JSON.stringify(a));
    assert.ok(a.reason.length >= 8, '理由不能是占位：' + a.reason);
  }
});

test('豁免不会把整文件放行：同文件其它位置仍报', () => {
  const src = [
    'export default {',
    "  navigationBarTitleText: '解锁',",
    "  navigationBarTextStyle: '@navTxtStyle',",
    '};',
    "const tip = '其它中文';",
  ].join('\n');
  const rel = 'miniprogram/src/pages/unlock/index.config.ts';
  const got = scanSource(rel, src).filter((f) => isAllowed(rel, f.lineText) === undefined);
  assert.equal(got.length, 1, '只应剩 tip 那一行，实际 ' + JSON.stringify(got));
  assert.match(got[0].snippet, /其它中文/);
});
