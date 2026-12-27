/**
 * 移动端排版偏好：字体 / 密度。
 *
 * 档位与数值全部来自 `@dustnote/shared/typography`（四端唯一事实源），
 * 这里只负责「RN 怎么消费」：
 *   - 字体：RN 的 `Text` 不像 CSS 那样从父 View 继承 font-family，必须显式给。
 *     全端最省力的做法是包一层 `<Text>`（见 components/Text.tsx），由它注入。
 *   - 密度：RN 也没有 CSS 变量，所以样式表的间距走 `densitySheet`，文字属性
 *     走 `Text` / `TextInput` 包装层的 `scaleTypographyStyle`。两条路分工明确，
 *     内联样式也不会漏掉。
 *
 * 关键安全性质：**默认档（standard / system）下 factor 全是 1，`densitySheet`
 * 原样返回、`Text` 包装不追加任何样式**——也就是说不选这两档时，渲染结果与改造前
 * 逐像素一致。密度只在用户主动切档后才生效，不会出现「刚上线就全站变样」。
 */
import { useMemo } from 'react';
import { StyleSheet } from 'react-native';
import type { ImageStyle, TextStyle, ViewStyle } from 'react-native';
import { DENSITY_PRESETS, FONT_FAMILY_NAMES, type DensityOption } from '@dustnote/shared';
import { useTypographyStore } from '../state/typography';

/** 文字类属性：乘密度档的字号/行高系数 */
const TYPOGRAPHY_KEYS = new Set(['fontSize', 'lineHeight', 'letterSpacing']);
/** 间距类属性：乘密度档的间距系数 */
const SPACING_KEYS = new Set([
  'gap',
  'rowGap',
  'columnGap',
  'padding',
  'paddingHorizontal',
  'paddingVertical',
  'paddingTop',
  'paddingBottom',
  'paddingLeft',
  'paddingRight',
  'margin',
  'marginHorizontal',
  'marginVertical',
  'marginTop',
  'marginBottom',
  'marginLeft',
  'marginRight',
]);
const TEXT_KEYS = new Set([...TYPOGRAPHY_KEYS, ...SPACING_KEYS]);

export interface DensityFactors {
  /** 字号系数（web 的 --mn-density） */
  font: number;
  /** 行高系数：web 用的是绝对行高比（1.85 / 1.6 / 1.35），
   *  而 RN 的 lineHeight 是绝对值，按「相对标准档的倍率」折算 */
  line: number;
  /** 间距系数 */
  space: number;
}

export function densityFactors(density: DensityOption): DensityFactors {
  const preset = DENSITY_PRESETS[density] ?? DENSITY_PRESETS.standard;
  return {
    font: preset.density,
    line: preset.lineHeight / DENSITY_PRESETS.standard.lineHeight,
    space: preset.density,
  };
}

const round = (n: number) => Math.round(n * 10) / 10;

function scaleEntry(
  entry: unknown,
  keys: Set<string>,
  factorFor: (key: string) => number
): unknown {
  if (Array.isArray(entry)) return entry.map((e) => scaleEntry(e, keys, factorFor));
  if (!entry || typeof entry !== 'object') return entry;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entry as Record<string, unknown>)) {
    if (typeof value === 'number' && keys.has(key)) {
      out[key] = round(value * factorFor(key));
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * 只缩放文字属性。`Text` / `TextInput` 包装层用它，这样内联样式也能跟着
 * 密度档走；`StyleSheet.create` 里的字号不再由 `densitySheet` 提前乘一次，
 * 避免同一条样式被乘两遍。
 */
export function scaleTypographyStyle<T>(style: T, f: DensityFactors): T {
  if (f.font === 1 && f.line === 1) return style;
  return scaleEntry(style, TYPOGRAPHY_KEYS, (key) => (key === 'lineHeight' ? f.line : f.font)) as T;
}

/**
 * Text / TextInput 专用：文字属性与间距一起缩。
 *
 * 为什么不只用 scaleTypographyStyle：`Text` 上最常见的内联写法是
 * `style={{ marginTop: 12, fontSize: 14 }}`——只缩文字会让同一行里的
 * marginTop 永久停在标准档，密度看起来「只改了一半」。这里把两条路合并，
 * 仍然只缩白名单，圆角/边框/宽高不动。
 */
export function scaleTextStyle<T>(style: T, f: DensityFactors): T {
  if (f.font === 1 && f.line === 1 && f.space === 1) return style;
  return scaleEntry(style, TEXT_KEYS, (key) => {
    if (key === 'lineHeight') return f.line;
    return SPACING_KEYS.has(key) ? f.space : f.font;
  }) as T;
}

/**
 * 把一屏的样式表按密度档缩放。
 *
 * 只乘间距白名单里的数字键：`borderRadius` / `borderWidth` / `flex` / 宽高都不动，
 * 否则「紧凑档」会变成「元素变形档」。字号/行高由 `scaleTypographyStyle` 在
 * `Text` / `TextInput` 包装层处理，这样内联文字样式也能吃到密度档。
 * 默认档直接返回原对象（不复制），所以既有引用比较（`style === styles.x`）不会被破坏。
 */
export function densitySheet<T>(sheet: T, density: DensityOption): T {
  const f = densityFactors(density);
  if (f.space === 1) return sheet;
  const input = sheet as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input))
    out[key] = scaleEntry(value, SPACING_KEYS, () => f.space);
  return out as T;
}

/** 缩放单个样式对象（Proxy 访问属性时用；densitySheet 处理的是整张表） */
export function scaleSpacingStyle<T>(style: T, density: DensityOption): T {
  const f = densityFactors(density);
  if (f.space === 1) return style;
  return scaleEntry(style, SPACING_KEYS, () => f.space) as T;
}

/** 当前密度档（组件里订阅用） */
export function useDensity(): DensityOption {
  return useTypographyStore((s) => s.density);
}

/** 当前字体档对应的 RN fontFamily；system 返回 undefined（不追加任何样式） */
export function useFontFamily(): string | undefined {
  const font = useTypographyStore((s) => s.font);
  return FONT_FAMILY_NAMES[font] ?? undefined;
}

/** 当前密度档的缩放系数（文字包装层用） */
export function useDensityFactors(): DensityFactors {
  return densityFactors(useDensity());
}

/** 单个间距数值的缩放（内联 View / ScrollView / Pressable 用） */
export function useSpacing(): (value: number) => number {
  const density = useDensity();
  return useMemo(() => {
    const f = densityFactors(density);
    return (value: number) => (f.space === 1 ? value : round(value * f.space));
  }, [density]);
}

/** 给样式表用的 hook：返回「当前密度下的样式表」 */
export function useDensitySheet<T>(sheet: T): T {
  const density = useDensity();
  return useMemo(() => densitySheet(sheet, density), [sheet, density]);
}

/**
 * 屏幕样式表的统一入口：`StyleSheet.create` + 按当前密度档缩放。
 *
 * 从 store 直接读当前档（而不是要求调用方传参），是为了让 13 个屏幕只需把
 * `StyleSheet.create` 换成 `createSheet`，不必各自把 density 穿过 makeStyles
 * 的签名与调用点。调用方只要会跟着密度档重渲染即可——`useColors()` 已经
 * 订阅了它（见 theme.ts 的说明）。
 */
export function createSheet<S extends Record<string, ViewStyle | TextStyle | ImageStyle>>(
  obj: S
): S {
  const base = StyleSheet.create(obj);
  /*
   * 样式表也可能在模块顶层创建（SetupScreen / ConflictDialog / SlashCommandMenu）。
   * 那时 store 还没读回用户存档，直接快照会把样式永久钉在 standard。这里返回
   * Proxy，访问属性时才按当前档缩放，模块级与渲染期创建都能跟随切档。
   */
  return new Proxy(base, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (value && typeof value === 'object') {
        return scaleSpacingStyle(value, useTypographyStore.getState().density);
      }
      return value;
    },
  }) as S;
}
