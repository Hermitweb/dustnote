#!/usr/bin/env node
/**
 * check-i18n.mjs — 校验 web/src 中所有 t('...') 调用的 key 都在 i18n.ts 中定义
 *
 * 用法：node scripts/check-i18n.mjs
 * 退出码：0 = 通过，1 = 有未定义的 key
 *
 * 实现思路：
 * 1. 用正则扫描 web/src 下所有 .ts/.tsx 文件，提取 t('key.path') / t("key.path") 调用
 * 2. 解析 web/src/lib/i18n.ts，递归收集 zh-CN.translation 下所有叶子 key 的完整路径
 * 3. 对比两个集合，输出未定义的 key
 *
 * 局限性：
 * - 仅支持静态字符串 key（不支持 t(variable) 动态 key）
 * - 嵌套对象的叶子节点视为 key（如 sidebar.batch.move）
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const WEB_SRC = new URL('../web/src/', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
const I18N_FILE = join(WEB_SRC, 'lib/i18n.ts');

// ========== 1. 扫描 t('...') 调用 ==========
function walkDir(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkDir(full));
    } else if (/\.(ts|tsx)$/.test(extname(full))) {
      out.push(full);
    }
  }
  return out;
}

// 匹配 t('key') 或 t("key")，key 允许字母数字下划线和点
// 排除注释中的（简易处理：行内 // 之后的不算）
const T_CALL_RE = /\bt\(\s*['"]([a-zA-Z0-9_.]+)['"]/g;

// 正则字面量识别表：放在文件头部，因为剥注释的扫描在模块顶层就会跑到
// （早于下方 const 的初始化顺序会触发 TDZ）。
const REGEX_KEYWORDS = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'case',
  'do',
  'else',
  'yield',
  'await',
]);
const REGEX_PREFIX_CHARS = new Set([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '=',
  '!',
  '&',
  '|',
  '?',
  '+',
  '-',
  '*',
  '%',
  '~',
  '^',
  '<',
  '>',
]);

function collectUsedKeys() {
  const used = new Set();
  const files = walkDir(WEB_SRC).filter((f) => !/\.test\.(ts|tsx)$/.test(f));
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    let m;
    while ((m = T_CALL_RE.exec(src)) !== null) {
      used.add(m[1]);
    }
  }
  return used;
}

// ========== 2. 解析 i18n.ts 中定义的 key ==========
function collectDefinedKeys(which = 0) {
  /**
   * 先剥块注释：字符扫描器会把注释块当成一个"键名为空"的条目，
   * 然后一路跳到下一个逗号 —— 于是紧随其后的那条真实 key 被吃掉，
   * 表现为"中英不对称"的假报警（本次加 web 对称门禁时实测撞到）。
   * 行注释不剥：值里可能带 https:// 这种 //，剥了会把字符串尾巴一起吃掉。
   */
  const src = readFileSync(I18N_FILE, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  // resources 里有两个 translation: { ... } —— 第 0 个是 zh-CN，第 1 个是 en。
  // 用括号匹配提取对象字面量
  let translationIdx = -1;
  for (let n = 0; n <= which; n++) {
    translationIdx = src.indexOf('translation:', translationIdx + 1);
  }
  if (translationIdx < 0) {
    console.error('✗ 未找到 translation 块');
    process.exit(1);
  }
  // 从 translation: 后第一个 { 开始括号匹配
  const i = src.indexOf('{', translationIdx);

  // 逐字符扫描，遇到 key: 标识符压栈，遇到 { 进入下一层，遇到 } 弹栈
  // 用栈式解析：记录当前路径，遇到 { 压入，} 弹出
  let pos = i;
  // 先找到起始 {
  while (pos < src.length && src[pos] !== '{') pos++;
  const startBrace = pos;

  // 递归解析对象
  function parseObject(idx) {
    // idx 指向 { 的位置
    let p = idx + 1;
    const localKeys = new Set();
    while (p < src.length) {
      // 跳过空白和注释
      while (p < src.length && /\s/.test(src[p])) p++;
      // 行注释也要跳：它出现在「等 key」的位置是合法的（词典里写说明很常见），
      // 而字符扫描器只认标识符字符，遇到 `//` 会读出一个空 key 并一路吃到逗号，
      // 于是后面的真实 key 全被吃掉，表现为「中英不对称」的假报警。
      // 字符串里的 https:// 不受影响——那条分支在下面单独处理，不会走到这里。
      if (src[p] === '/' && src[p + 1] === '/') {
        while (p < src.length && src[p] !== '\n') p++;
        continue;
      }
      if (src[p] === '}') return { next: p + 1, keys: localKeys };

      // 读取 key（标识符 或 带引号字符串）
      let key = '';
      if (src[p] === "'" || src[p] === '"') {
        const q = src[p];
        p++;
        while (p < src.length && src[p] !== q) {
          key += src[p];
          p++;
        }
        p++; // 跳过结束引号
      } else {
        while (p < src.length && /[a-zA-Z0-9_]/.test(src[p])) {
          key += src[p];
          p++;
        }
      }

      // 跳过空白和冒号
      while (p < src.length && /[\s:]/.test(src[p])) p++;

      if (src[p] === '{') {
        // 嵌套对象：递归
        const child = parseObject(p);
        for (const k of child.keys) {
          localKeys.add(`${key}.${k}`);
        }
        p = child.next;
      } else {
        // 叶子值：可能是字符串、数字、布尔等
        // 必须正确跳过字符串内的 } 和 ,（如 "{{count}}" 含 }）
        localKeys.add(key);
        if (src[p] === "'" || src[p] === '"') {
          const q = src[p];
          p++; // 进入字符串
          while (p < src.length && src[p] !== q) {
            if (src[p] === '\\') p++; // 跳过转义字符
            p++;
          }
          p++; // 跳过结束引号
        } else {
          // 非字符串字面量（数字/布尔）— 跳到逗号或 }
          while (p < src.length && src[p] !== ',' && src[p] !== '}') p++;
        }
      }

      // 跳过逗号
      while (p < src.length && /[\s,]/.test(src[p])) p++;
    }
    return { next: p, keys: localKeys };
  }

  const result = parseObject(startBrace);
  return result.keys;
}

// ========== 3. 对比 ==========
const used = collectUsedKeys();
const defined = collectDefinedKeys(0);

const missing = [...used].filter((k) => !defined.has(k));

let failed = false;
if (missing.length === 0) {
  console.log(`✓ web i18n 校验通过：${used.size} 个 key 全部已定义`);
} else {
  failed = true;
  console.error(`✗ web i18n 校验失败：${missing.length} 个 key 未定义：`);
  for (const k of missing.sort()) {
    console.error(`  - ${k}`);
  }
}

// ========== 3b. 审计：web 词典中英对称 ==========
/*
 * 之前只门禁了 mobile / miniprogram 的两端对称，web 反而没人管：
 * 改文案时很容易只动 zh 或只动 en，缺的那半在运行时静默回落到 key 名字。
 * UI 阶段 2 批量剥离 i18n 内嵌 emoji 时一次要动 38 个 key × 2 语言，正是它该拦住的场景。
 */
{
  const zhKeys = collectDefinedKeys(0);
  const enKeys = collectDefinedKeys(1);
  const onlyZh = [...zhKeys].filter((k) => !enKeys.has(k));
  const onlyEn = [...enKeys].filter((k) => !zhKeys.has(k));
  if (onlyZh.length === 0 && onlyEn.length === 0) {
    console.log(`✓ web 词典中英对称：${zhKeys.size} 个 key`);
  } else {
    failed = true;
    console.error(`✗ web 词典中英不对称：仅 zh ${onlyZh.length} 个，仅 en ${onlyEn.length} 个`);
    for (const k of onlyZh.slice(0, 15)) console.error(`  - 仅 zh: ${k}`);
    for (const k of onlyEn.slice(0, 15)) console.error(`  - 仅 en: ${k}`);
  }
}

// ========== 4. 审计 ARCH-008：mobile / miniprogram 词典中英对称性 ==========
// 词典文件是「import + 单个 export 对象字面量」的 TS，提取 export 后第一个
// 对象的叶子 key 集合，比对 zh-CN 与 en 的对称性（此前两端的键漂移无门禁）。
function extractLeafKeys(filePath) {
  const raw = readFileSync(filePath, 'utf8');
  // 词典结构为「import + 注释 + const zhCN = { ... }; export default zhCN」：
  // 剥掉块注释/行注释/import 行后，取第一个「= {」对象字面量
  const src = raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/^import[^;\n]*;?\s*$/gm, '');
  const eq = src.search(/=\s*\{/);
  if (eq < 0) throw new Error('未找到导出的对象字面量');
  const start = src.indexOf('{', eq);
  const keys = new Set();

  function scan(startIdx, prefix) {
    let p = startIdx + 1;
    while (p < src.length) {
      while (p < src.length && /[\s,]/.test(src[p])) p++;
      if (src[p] === '}') return p + 1;
      if (src[p] === '/' && src[p + 1] === '/') {
        while (p < src.length && src[p] !== '\n') p++;
        continue;
      }
      let key = '';
      if (src[p] === "'" || src[p] === '"') {
        const q = src[p];
        p++;
        while (p < src.length && src[p] !== q) {
          key += src[p];
          p++;
        }
        p++;
      } else {
        while (p < src.length && /[a-zA-Z0-9_]/.test(src[p])) {
          key += src[p];
          p++;
        }
      }
      while (p < src.length && /\s/.test(src[p])) p++;
      if (src[p] !== ':') {
        // 无法识别的片段：跳到逗号/闭括号
        while (p < src.length && src[p] !== ',' && src[p] !== '}') p++;
        continue;
      }
      p++;
      while (p < src.length && /\s/.test(src[p])) p++;
      const full = prefix ? `${prefix}.${key}` : key;
      if (src[p] === '{') {
        p = scan(p, full);
      } else {
        keys.add(full);
        if (src[p] === "'" || src[p] === '"') {
          const q = src[p];
          p++;
          while (p < src.length && src[p] !== q) {
            if (src[p] === '\\') p++; // 跳过转义
            p++;
          }
          p++;
        } else {
          while (p < src.length && src[p] !== ',' && src[p] !== '}') p++;
        }
      }
      while (p < src.length && /[\s,]/.test(src[p])) p++;
    }
    return p;
  }

  scan(start, '');
  return keys;
}

const PARITY_TARGETS = [
  { name: 'mobile', zh: 'mobile/src/locales/zh-CN.ts', en: 'mobile/src/locales/en.ts' },
  {
    name: 'miniprogram',
    zh: 'miniprogram/src/locales/zh-CN.ts',
    en: 'miniprogram/src/locales/en.ts',
  },
];

for (const t of PARITY_TARGETS) {
  try {
    const zh = extractLeafKeys(t.zh);
    const en = extractLeafKeys(t.en);
    const onlyZh = [...zh].filter((k) => !en.has(k));
    const onlyEn = [...en].filter((k) => !zh.has(k));
    if (onlyZh.length === 0 && onlyEn.length === 0) {
      console.log(`✓ ${t.name} 词典中英对称：${zh.size} 个 key`);
    } else {
      failed = true;
      console.error(
        `✗ ${t.name} 词典中英不对称：zh 独有 ${onlyZh.length} 个，en 独有 ${onlyEn.length} 个`
      );
      for (const k of onlyZh.slice(0, 10)) console.error(`  - 仅 zh: ${k}`);
      for (const k of onlyEn.slice(0, 10)) console.error(`  - 仅 en: ${k}`);
    }
  } catch (err) {
    failed = true;
    console.error(`✗ ${t.name} 词典解析失败：${err.message}`);
  }
}

// ========== 3c. 审计：mobile / miniprogram 用到的 key 是否真的存在 ==========
/*
 * 这一条的存在理由很具体：本轮把 RN 分享页的错误屏换成统一版面时，标题写成了
 * t('common.load_failed') —— RN 词典里没有这个 key，而门禁一片绿：
 * 上面那段只扫 web/src，两端词典此前**只查中英对称、从不查有没有用到不存在的 key**。
 * 缺 key 在运行时不是崩溃，是把 "common.load_failed" 直接印在界面上，
 * 于是这类缺陷能一路活到用户截图回来。
 */
function collectUsedKeysIn(dirRel) {
  const used = new Map(); // key -> 首个出现位置（报告用）
  const root = new URL('../' + dirRel + '/', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
  const files = walkDir(root).filter(
    (fp) => !/\.test\.(ts|tsx)$/.test(fp) && !/[\\/]locales[\\/]/.test(fp)
  );
  for (const file of files) {
    const src = stripComments(readFileSync(file, 'utf8'));
    let m;
    T_CALL_RE.lastIndex = 0;
    while ((m = T_CALL_RE.exec(src)) !== null) {
      if (!used.has(m[1])) used.set(m[1], file.replace(/^.*[\\/]src[\\/]/, 'src/'));
    }
  }
  return used;
}

for (const t of PARITY_TARGETS) {
  const defined = extractLeafKeys(t.zh);
  const used = collectUsedKeysIn(t.name + '/src');
  const miss = [...used].filter(([k]) => !defined.has(k));
  if (miss.length === 0) {
    console.log(`✓ ${t.name} i18n 校验通过：${used.size} 个用到的 key 全部已定义`);
  } else {
    failed = true;
    console.error(
      `✗ ${t.name} 用到 ${miss.length} 个词典里没有的 key（运行时会直接印出 key 名）：`
    );
    for (const [k, where] of miss.sort((a, b) => a[0].localeCompare(b[0]))) {
      console.error(`  - ${k}  (${where})`);
    }
  }
}

// ========== 5. 审计 UI 阶段 1.1：i18n 里禁止内嵌 emoji（2026-09-26 已归零，转为硬规则） ==========
/*
 * 历史上很多按钮把图标写进文案（'⚡ 分屏'、'🗑️ 删除'），于是翻译带着图标、
 * 换图标库要改词典、暗色下 emoji 固定配色抢焦点、读屏念出"电池/锁"。
 * 迁移方向见 docs/ui-icon-map.md：图标改由 components/Icon.tsx 的 LABEL_ICON 提供。
 *
 * 这里用**棘轮**而不是"一次性清零"：剩余数量写死成上限，只许调低。
 * 一次性大改会牵动三端词典与所有渲染点，风险高于收益；但绝不允许新增。
 */
/*
 * 棘轮走到底：2026-09-26 三端词典里的内嵌 emoji 已全部剥除（270 → 194 → 0），
 * 上限钉在 0 就等于硬规则 —— 图标只能来自 components/Icon.tsx（web）
 * 或各端的图标位，不许再往文案里塞。
 */
const EMOJI_LABEL_CEILING = 0;
// FE0F 不能和其它码位并进同一个字符类：它是组合用的变体选择符，
// 单独作首字符才需要计入；混在类里，「这个类匹配的是 emoji 首字符」这一读法
// 对作者和读者都是骗人的（no-misleading-character-class 报的就是它）。
// 改成交替式，覆盖面不缩小——棘轮上限钉在 0，靠的就是它不漏。
const EMOJI_LEAD = /^(?:[\u{1F000}-\u{1FAFF}\u{2190}-\u{2BFF}]|\u{FE0F})/u;
const EMOJI_FILES = [
  'web/src/lib/i18n.ts',
  'mobile/src/locales/zh-CN.ts',
  'mobile/src/locales/en.ts',
  'miniprogram/src/locales/zh-CN.ts',
  'miniprogram/src/locales/en.ts',
];
let emojiLabels = 0;
const perFile = [];
for (const f of EMOJI_FILES) {
  const lines = readFileSync(new URL('../' + f, import.meta.url), 'utf8').split('\n');
  let n = 0;
  for (const raw of lines) {
    const m = raw.match(/^\s*[a-zA-Z_][a-zA-Z0-9_]*\s*:\s*'((?:[^'\\]|\\.)*)'/);
    if (m && EMOJI_LEAD.test(m[1])) n++;
  }
  perFile.push(`${f.split('/').slice(-2).join('/')} ${n}`);
  emojiLabels += n;
}
if (emojiLabels > EMOJI_LABEL_CEILING) {
  failed = true;
  console.error(
    `✗ i18n 内嵌 emoji 标签 ${emojiLabels} 条，超过上限 ${EMOJI_LABEL_CEILING}（已归零，一条都不许再加）。\n  ` +
      perFile.join(' | ') +
      '\n  新增按钮请用 components/Icon.tsx 的 <IconText k=... />，不要往文案里塞 emoji。'
  );
} else {
  console.log(
    `✓ i18n 内嵌 emoji 标签 ${emojiLabels} 条（上限 0：硬规则，图标只能来自图标体系）：` +
      perFile.join(' | ')
  );
}

// ========== 6. 审计：词典里定义了却从未被引用的死键（棘轮，上限 0） ==========
/*
 * 上面的校验只回答「用到的键有没有定义」，从不回答反方向：**定义了但没人用**。
 * 于是被改版顶替的旧键（web 的 settings.app_mode / settings.switch_mode /
 * settings.server_url / time.* / editor.empty 等）能在词典里躺几个版本，
 * 中英各一份，翻译维护白费力，还会让「这个键还在用吗」只能靠人肉回忆。
 *
 * 判定「活着」的三种形态（缺一不可，否则必然误报）：
 *   1) t('a.b.c') 直接调用；
 *   2) 'a.b.c' 作为字符串字面量出现在源码里 —— 常量表/映射表走的是这条
 *      （shared 的 ERROR_BUCKETS、ConflictDialog 的 FIELD_LABEL_KEY、
 *      slash-commands 的 labelKey、desktop 的 updater.* / tray.*）；
 *   3) t(`a.b.${x}`) 模板拼键 —— 前缀以下全部视为活着（settings.theme_*）。
 *
 * 扫描源按端区分：web 词典同时被 desktop 消费（desktop 复用 @dustnote/web 的
 * i18n 实例），所以 desktop/shared/client-core 都要算进 web 的使用方，否则
 * updater.* / tray.* / errors.* 会被误判成死键。
 */
/**
 * 剥注释：单遍扫描并认字符串/模板串。
 *
 * 为什么不能用两条正则：源码里存在「行注释中带有块注释起始符」的写法
 * （mobile/UnlockScreen.tsx 有一行 `// 反代没转发到 /auth/` 加一个星号），
 * 「先剥块注释」的正则会从那个起始符一路吃到下一个结束符，把中间几十行真实
 * 调用整段删掉（实测吞掉 4321 字符，于是 auth.unlock_title 等被误判成死键）。
 * 反方向的难题是 URL 里的双斜杠在字符串里，靠「先剥行注释」会误伤。
 * 所以按字符走，遇到引号就整段搬过去。
 */
/**
 * 判断当前位置的 `/` 是不是正则字面量的起点。
 *
 * 没有解析器可用时的标准启发式：只有当前一个有效 token 是 `(``，``=``:` 这类
 * 符号，或 `return` / `typeof` / `case` 这类关键字时，`/` 才可能是正则；
 * 否则它是除号（`a / b`）。看 `out`（已剥注释的结果）末尾即可。
 */
function regexCanStartHere(out) {
  const m = /([A-Za-z0-9_$]+)\s*$/.exec(out);
  if (m) return REGEX_KEYWORDS.has(m[1]);
  const punct = /([^\sA-Za-z0-9_$])\s*$/.exec(out);
  return punct ? REGEX_PREFIX_CHARS.has(punct[1]) : true;
}

function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === '/' && next === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    // 正则字面量：`/^https?:\/\//` 结尾看着像行注释，实则是正则的闭合斜杠。
    // 不认它的话，`.test(...)` 那一整行会被当注释吃掉（AdminConfig 实测）。
    if (ch === '/' && regexCanStartHere(out)) {
      const start = i;
      i++;
      let closed = false;
      while (i < n) {
        const c = src[i];
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === '/') {
          i++;
          closed = true;
          while (i < n && /[a-z]/i.test(src[i])) i++;
          break;
        }
        if (c === '\n') break; // 正则不跨行：这不是正则，按普通字符处理
        i++;
      }
      if (closed) {
        out += src.slice(start, i); // 原样保留，供后续正则继续扫
        continue;
      }
      i = start;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i++;
      while (i < n) {
        if (src[i] === '\\') {
          out += src[i] + (src[i + 1] ?? '');
          i += 2;
          continue;
        }
        out += src[i];
        if (src[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function collectKeyUsage(dirRel, extraDirs = [], exclude = null) {
  const literal = new Set();
  const anywhere = new Set();
  const prefixes = [];
  const roots = [dirRel, ...extraDirs];
  for (const rel of roots) {
    const root = new URL('../' + rel + '/', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
    for (const file of walkDir(root)) {
      if (/\.test\.(ts|tsx)$/.test(file)) continue;
      // 词典文件本身就是这些键的字面量定义处，不剥掉的话「定义」会被当成「使用」
      if (exclude && exclude.test(file)) continue;
      const code = stripComments(readFileSync(file, 'utf8'));
      let m;
      T_CALL_RE.lastIndex = 0;
      while ((m = T_CALL_RE.exec(code)) !== null) literal.add(m[1]);
      // 模板拼键：t(`settings.theme_${id}`) —— 取 `${` 之前的静态前缀
      const TL_RE = /\bt\(\s*`([^`]*)`/g;
      while ((m = TL_RE.exec(code)) !== null) {
        const prefix = m[1].split('${')[0];
        if (prefix) prefixes.push(prefix);
      }
      const STR_RE = /['"]([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)['"]/g;
      while ((m = STR_RE.exec(code)) !== null) anywhere.add(m[1]);
    }
  }
  return { literal, anywhere, prefixes };
}

function deadKeys(defined, usage) {
  const live = new Set(usage.literal);
  for (const k of usage.anywhere) live.add(k);
  for (const p of usage.prefixes) {
    for (const k of defined) if (k.startsWith(p)) live.add(k);
  }
  return [...defined].filter((k) => !live.has(k)).sort();
}

const DEAD_KEY_TARGETS = [
  {
    name: 'web',
    defined: collectDefinedKeys(0),
    usage: collectKeyUsage(
      'web/src',
      ['desktop/src', 'shared/src', 'client-core/src'],
      /[\\/]lib[\\/]i18n\.ts$/
    ),
  },
  {
    name: 'mobile',
    defined: extractLeafKeys('mobile/src/locales/zh-CN.ts'),
    usage: collectKeyUsage('mobile/src', ['shared/src', 'client-core/src'], /[\\/]locales[\\/]/),
  },
  {
    name: 'miniprogram',
    defined: extractLeafKeys('miniprogram/src/locales/zh-CN.ts'),
    usage: collectKeyUsage(
      'miniprogram/src',
      ['shared/src', 'client-core/src'],
      /[\\/]locales[\\/]/
    ),
  },
];

const DEAD_KEY_CEILING = 0;
for (const t of DEAD_KEY_TARGETS) {
  const dead = deadKeys(t.defined, t.usage);
  if (dead.length > DEAD_KEY_CEILING) {
    failed = true;
    console.error(
      `✗ ${t.name} 词典有 ${dead.length} 个键定义了却从未被引用（上限 ${DEAD_KEY_CEILING}）：`
    );
    for (const k of dead) console.error(`  - ${k}`);
  } else {
    console.log(`✓ ${t.name} 词典无死键（${t.defined.size} 个键全部有引用）`);
  }
}

process.exit(failed ? 1 : 0);
