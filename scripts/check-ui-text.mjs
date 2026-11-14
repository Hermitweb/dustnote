#!/usr/bin/env node
/**
 * UI 文案门禁（pnpm ui:text）
 *
 * 动因：本轮「去除特殊 / 全覆盖」改造把界面文案批量收进词典，但**没有任何门禁**
 * 拦住下一处硬编码——这类缺陷不会构建失败，只会在运行时被印在界面上
 * （英文界面里冒出一句中文，或者像本轮修掉的 tray/update 那样一直显示 key 名）。
 *
 * 判定口径（为什么用 AST 而不是正则）：
 *  - 只数「会显示给用户」的节点：字符串字面量、无插值模板串、模板串的文本段、
 *    JSX 文本、JSX 属性值。注释、类型、标识符里的中文一律不算。
 *  - 正则扫原始文本会把注释里的中文、模块说明符、对象键名全算进来，
 *    误报一旦多起来，门禁输出就没人看了——那比没有门禁更糟。
 *
 * 豁免必须逐条写理由（见 ALLOWLIST）。框架原生配置项（小程序 navigationBarTitleText）
 * 是运行时被 setNavigationBarTitle 覆盖的初始值，属于框架约束，不是"界面文案"。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 只扫视图层：组件 / 页面 / 屏幕 / 应用入口 / 错误兜底 */
const VIEW_DIR_SEGMENTS = ['components', 'screens', 'pages'];
const VIEW_FILE_NAMES = new Set([
  'App.tsx',
  'main.tsx',
  'ErrorBoundary.tsx',
  'AppErrorBoundary.tsx',
]);

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

/**
 * 豁免台账：每条都要写理由。
 * file 可以是精确相对路径，也可以是正则。
 */
export const ALLOWLIST = [
  {
    file: /^miniprogram\/src\/(app\.config\.ts|pages\/[^/]+\/index\.config\.ts)$/,
    pattern: /navigationBarTitleText/,
    reason:
      'Taro 原生外壳键：页面加载后立即被 setNavigationBarTitle(t("app.name")) 覆盖，' +
      '配置文件是静态字面量，读不到运行期语言',
  },
];

function matchesFile(ruleFile, rel) {
  if (ruleFile instanceof RegExp) return ruleFile.test(rel);
  return ruleFile === rel;
}

export function isAllowed(rel, text) {
  return ALLOWLIST.find((a) => matchesFile(a.file, rel) && a.pattern.test(text));
}

export function isViewFile(rel) {
  if (/\.(test|spec)\.(ts|tsx)$/.test(rel)) return false;
  if (/[\\/]locales[\\/]/.test(rel)) return false;
  if (/[\\/]i18n\.ts$/.test(rel)) return false;
  if (/[\\/]test[\\/]/.test(rel)) return false;
  if (rel.endsWith('.d.ts')) return false;
  const norm = rel.replace(/\\/g, '/');
  const base = norm.slice(norm.lastIndexOf('/') + 1);
  if (VIEW_FILE_NAMES.has(base)) return true;
  return VIEW_DIR_SEGMENTS.some((seg) => norm.includes(`/${seg}/`));
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const fp = path.join(dir, e.name);
    if (e.isDirectory()) walk(fp, out);
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(fp);
  }
  return out;
}

/** 模块说明符（import/export/require 的路径）不是界面文案 */
function isModuleSpecifier(node) {
  const p = node.parent;
  if (!p) return false;
  if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isImportEqualsDeclaration(p)) {
    return node === p.moduleSpecifier;
  }
  if (ts.isImportTypeNode(p)) return true;
  if (ts.isCallExpression(p)) {
    const e = p.expression;
    if (ts.isIdentifier(e) && (e.text === 'require' || e.text === 'import')) {
      return p.arguments[0] === node;
    }
  }
  return false;
}

/**
 * console.* 的参数是日志，不是界面文案（读屏不念、用户也看不到）。
 * 要往上穿几层：`console.log(\`失败 ${x}\`)` 的文本段父节点是 TemplateExpression，
 不是 CallExpression。但一旦撞进**别的**调用（`console.log(foo('x'))` 里的 'x'）
 就停——那是被打印的业务值，由它自己的位置决定算不算文案。
 */
function isConsoleArgument(node) {
  let p = node.parent;
  while (p) {
    if (ts.isCallExpression(p)) {
      const e = p.expression;
      if (ts.isPropertyAccessExpression(e)) {
        const obj = e.expression;
        return ts.isIdentifier(obj) && obj.text === 'console';
      }
      return false;
    }
    if (ts.isStatement(p) || ts.isBlock(p)) return false;
    p = p.parent;
  }
  return false;
}

/** 类型位置（`type T = '中文'`）不是界面文案，是编译期约束 */
function isTypeContext(node) {
  const p = node.parent;
  return !!p && (ts.isLiteralTypeNode(p) || ts.isTypeNode(p));
}

/** 对象/接口的键名、枚举成员名、import/export 说明符名都不是界面文案 */
function isNamePosition(node) {
  const p = node.parent;
  if (!p) return false;
  if (
    ts.isPropertyAssignment(p) ||
    ts.isPropertySignature(p) ||
    ts.isMethodDeclaration(p) ||
    ts.isMethodSignature(p) ||
    ts.isPropertyDeclaration(p) ||
    ts.isEnumMember(p) ||
    ts.isImportSpecifier(p) ||
    ts.isExportSpecifier(p)
  ) {
    return p.name === node;
  }
  return false;
}

/**
 * 扫一个源文件，返回命中项。纯函数：给文件内容与文件名即可测。
 * @param {string} rel 相对仓库根的路径（正斜杠）
 * @param {string} src 文件内容
 */
export function scanSource(rel, src) {
  const findings = [];
  const sf = ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const visit = (node) => {
    let text = null;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      text = node.text;
    } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      text = node.text;
    } else if (ts.isJsxText(node)) {
      text = node.text;
    }
    if (text === null || !CJK_RE.test(text)) {
      ts.forEachChild(node, visit);
      return;
    }
    const isLiteral = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
    const skipped =
      isConsoleArgument(node) ||
      (isLiteral && (isModuleSpecifier(node) || isNamePosition(node) || isTypeContext(node)));
    if (!skipped) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const lineText = src.split(/\r?\n/)[line - 1] ?? '';
      const snippet = text.trim().replace(/\s+/g, ' ').slice(0, 80);
      findings.push({ file: rel, line, snippet, lineText });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return findings;
}

export function collectSources() {
  const out = [];
  for (const dir of ['web/src', 'mobile/src', 'miniprogram/src', 'desktop/src']) {
    for (const fp of walk(path.join(ROOT, dir))) {
      const rel = path.relative(ROOT, fp).replace(/\\/g, '/');
      if (!isViewFile(rel)) continue;
      out.push([rel, fs.readFileSync(fp, 'utf8')]);
    }
  }
  return out;
}

export function run() {
  const findings = [];
  const allowed = [];
  for (const [rel, src] of collectSources()) {
    for (const hit of scanSource(rel, src)) {
      const rule = isAllowed(rel, hit.lineText);
      if (rule) {
        allowed.push({ ...hit, reason: rule.reason });
        continue;
      }
      findings.push(hit);
    }
  }
  return { findings, allowed };
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const { findings, allowed } = run();
  if (allowed.length) {
    console.log(`已知豁免 ${allowed.length} 处（逐条有理由，见 scripts/check-ui-text.mjs）：`);
    for (const a of allowed) console.log(`  - ${a.file}:${a.line} ${a.snippet}  -- ${a.reason}`);
  }
  if (findings.length === 0) {
    console.log('OK：视图层没有硬编码中文文案（全部走词典 key）');
  } else {
    console.error(`UI 文案门禁发现 ${findings.length} 处硬编码：\n`);
    for (const f of findings) {
      console.error(`  ${f.file}:${f.line}  ${f.snippet}`);
    }
    console.error(
      '\n界面文案请改走词典（web: web/src/lib/i18n.ts；mobile/miniprogram: src/locales/*.ts），' +
        '不要留在源码字面量里——否则英文界面会印中文，且生产环境必须改源码才能动文案。'
    );
    process.exit(1);
  }
}
