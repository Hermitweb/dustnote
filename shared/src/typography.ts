/**
 * 排版偏好（字体 / 密度）—— 四端唯一事实源。
 *
 * 为什么单独一个文件：这三个档位在 web / 小程序 / 安卓曾各写一份。web 写的是
 * CSS 串（'1.85' / '1.08'），小程序写的是 scss 里的字面量，安卓干脆没有——
 * 于是「同一个设置」在三端给出不同档位，或者像文档 §13.5 那样宣称支持、
 * 代码里却找不到任何消费点（移动端就是这种）。
 *
 * 这里只放**与渲染无关的数值与名字**：
 *   - CSS 侧（web / 桌面 / 小程序 H5）自己拼 var(--mn-font) / line-height；
 *   - RN 侧读 FONT_FAMILY_NAMES 与 DENSITY_PRESETS 的数值去缩放样式。
 * 不放任何 CSS 串，避免 shared 里出现只有 CSS 消费者需要的格式细节。
 */

/**
 * 字体档（显示名不进代码，统一由词典 settings.font_* 取词）。
 *
 * 曾经还有第三档 `lxgw`（霞鹜文楷）：仓库里没有任何字体文件，写了也不会被加载，
 选了仍是系统字体。CJK 字体子集化后仍有 MB 级，小程序主包上限 2MB 装不下，
 所以全端一并去掉——不留一个「某些端能用、某些端不能用」的选项。
 */
export const FONT_OPTIONS = ['system', 'manrope'] as const;
export type FontOption = (typeof FONT_OPTIONS)[number];

/** 密度档：舒适 / 标准 / 紧凑 */
export const DENSITY_OPTIONS = ['comfortable', 'standard', 'compact'] as const;
export type DensityOption = (typeof DENSITY_OPTIONS)[number];

/** 默认档：与文档 §3.3、web preferences 初值一致 */
export const DEFAULT_FONT: FontOption = 'system';
export const DEFAULT_DENSITY: DensityOption = 'standard';

export interface DensityPreset {
  /** 行高倍数（无单位，CSS line-height 直接吃） */
  lineHeight: number;
  /** 字号与间距的同乘数（1 = 标准） */
  density: number;
}

/**
 * 密度同时改字号、行高与间距，三档数值与 docs/ui-optimization.md 的
 * 验收口径一致（24 → 25.92 → 21.6，行高 22.4 → 27.97 → 17.01）。
 */
export const DENSITY_PRESETS: Record<DensityOption, DensityPreset> = {
  comfortable: { lineHeight: 1.85, density: 1.08 },
  standard: { lineHeight: 1.6, density: 1 },
  compact: { lineHeight: 1.35, density: 0.9 },
};

/**
 * 原生侧（RN）真正能解析的字体族名。
 * system = null：不指定 fontFamily，交给系统——这是最诚实的默认，
 * 因为打包字体缺失时 RN 会静默回退，写一个解析不到的名字等于假装生效。
 */
export const FONT_FAMILY_NAMES: Record<FontOption, string | null> = {
  system: null,
  manrope: 'Manrope',
};

export function isFontOption(value: unknown): value is FontOption {
  return typeof value === 'string' && (FONT_OPTIONS as readonly string[]).includes(value);
}

export function isDensityOption(value: unknown): value is DensityOption {
  return typeof value === 'string' && (DENSITY_OPTIONS as readonly string[]).includes(value);
}

/**
 * 老存储 / 服务端下发都可能带旧值或非法值，统一回落到默认档。
 * 不做「猜一个最接近的」——那只会让同一个存档在不同端表现不同。
 */
export function normalizeFont(value: unknown): FontOption {
  return isFontOption(value) ? value : DEFAULT_FONT;
}

export function normalizeDensity(value: unknown): DensityOption {
  return isDensityOption(value) ? value : DEFAULT_DENSITY;
}
