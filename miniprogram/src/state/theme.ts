/**
 * 主题状态：light / dark / auto
 *
 * - 持久化到 Taro storage（key: dustnote_theme）
 * - H5：document.documentElement.setAttribute('data-mode', ...)
 * - weapp：通过 <PageMeta pageStyle> 注入页面根 CSS 变量（components/ThemeVars.tsx），
 *   auto 模式读取系统主题（app.json darkmode: true 后 getSystemInfoSync().theme 可用）
 */
import { create } from 'zustand';
import Taro from '@tarojs/taro';
import {
  DENSITY_OPTIONS,
  FONT_OPTIONS,
  type DensityOption,
  type FontOption,
} from '@dustnote/shared';

export type Theme = 'light' | 'dark' | 'auto';

/**
 * 材质档：glass = 半透明叠色 + 极光层；flat = 全部回实色。
 * 与 web 的 html[data-effect] 同一语义（§2.2）—— weapp 没有 backdrop-filter，
 * 通透靠叠色近似，代价是合成开销，低配机必须能关。
 */
export type Material = 'glass' | 'flat';

/**
 * 排版偏好（与 web 的 preferences.font / density 同一语义）。
 * 小程序此前根本没有这两个设置项，服务端 preferences 里却是固定列，
 * 三端「同一个设置」在小程序里无处可改——这里补齐，并真正生效：
 * 由 rootClassOf 拼出 font-* / density-* 根类，app.scss 定义对应 CSS 变量。
 *
 * 档位表从 `@dustnote/shared/typography` 取：此前小程序自己写了一份
 * `FontOption = 'system' | 'manrope' | 'lxgw'`，与 web 各自漂移。
 */

const STORAGE_KEY = 'dustnote_theme';
const MATERIAL_KEY = 'dustnote_material';
const MOTION_KEY = 'dustnote_reduced_motion';
const FONT_KEY = 'dustnote_font';
const DENSITY_KEY = 'dustnote_density';

/*
 * 降低动效开关（A11Y-R05）。
 *
 * 为什么小程序要自己做一个开关：web / 桌面靠 @media (prefers-reduced-motion) 就够了，
 * 但 weapp 的渲染层不吃这条媒体查询（它按容器能力判定，不跟随系统无障碍设置），
 * 于是对动效敏感的用户在小程序里没有退路。这里给显式开关，落到根类 motion-flat。
 * 与 material-flat 同一套机制：纯函数拼类名 + 本地存储记住选择。
 */

function readInitialTheme(): Theme {
  try {
    const v = Taro.getStorageSync(STORAGE_KEY) as Theme | '';
    if (v === 'light' || v === 'dark' || v === 'auto') return v;
  } catch {
    /* ignore */
  }
  return 'light';
}

function systemTheme(): 'light' | 'dark' {
  try {
    // getAppBaseInfo 是 getSystemInfoSync 弃用后的替代（theme 字段等价）；
    // 旧基础库无此 API 时回退 getSystemInfoSync
    if (typeof Taro.getAppBaseInfo === 'function') {
      return Taro.getAppBaseInfo().theme === 'dark' ? 'dark' : 'light';
    }
    return Taro.getSystemInfoSync().theme === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function resolveEffective(theme: Theme): 'light' | 'dark' {
  if (theme === 'auto') {
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    return systemTheme();
  }
  return theme;
}

export function applyTheme(theme: Theme): void {
  try {
    Taro.setStorageSync(STORAGE_KEY, theme);
  } catch {
    /* ignore */
  }
  // 仅 H5 模式可操作 DOM；weapp 由 ThemeVars 组件注入 pageStyle
  if (process.env.TARO_ENV === 'h5' && typeof document !== 'undefined') {
    const effective = resolveEffective(theme);
    document.documentElement.setAttribute('data-mode', effective);
  }
}

export function currentEffectiveTheme(
  theme: Theme,
  systemDarkOverride?: boolean
): 'light' | 'dark' {
  if (theme === 'auto' && typeof systemDarkOverride === 'boolean') {
    return systemDarkOverride ? 'dark' : 'light';
  }
  return resolveEffective(theme);
}

export { systemTheme };

/**
 * 页面根 View 的样式类（纯函数，便于单测）
 *
 * 三件事叠在一起决定结果，每一件事单独看都"好像对"，合起来出过手动暗色+系统浅色
 * 透出白底的问题：
 *   - theme：light / dark / auto
 *   - systemDark：auto 与"手动浅色但系统是深色"时的反制依据
 *   - material：实色档必须追加 material-flat，否则设置里的开关只在部分主题下生效
 * weapp 还要 page-solid（极光层在 weapp 不渲染，需铺实底），H5 不铺（会盖掉极光）。
 */
export function rootClassOf(opts: {
  theme: Theme;
  systemDark: boolean;
  material: Material;
  reducedMotion: boolean;
  taroEnv: string;
  /** 排版偏好：传入才追加 font-* / density-* 根类（老调用方不传即保持原类名） */
  font?: FontOption;
  density?: DensityOption;
}): string {
  const parts: string[] = [];
  if (opts.theme === 'dark') parts.push('theme-dark');
  else if (opts.theme === 'light' && opts.systemDark) parts.push('theme-light');
  if (opts.taroEnv === 'weapp') parts.push('page-solid');
  if (opts.material === 'flat') parts.push('material-flat');
  if (opts.reducedMotion) parts.push('motion-flat');
  if (opts.font) parts.push(`font-${opts.font}`);
  if (opts.density) parts.push(`density-${opts.density}`);
  return parts.join(' ');
}

interface ThemeStoreState {
  theme: Theme;
  material: Material;
  font: FontOption;
  density: DensityOption;
  reducedMotion: boolean;
  systemDark: boolean;
  refreshSystemTheme: () => void;
  setTheme: (t: Theme) => void;
  setMaterial: (m: Material) => void;
  setFont: (f: FontOption) => void;
  setDensity: (d: DensityOption) => void;
  setReducedMotion: (v: boolean) => void;
}

function readInitialReducedMotion(): boolean {
  try {
    return Taro.getStorageSync(MOTION_KEY) === true;
  } catch {
    /* ignore */
  }
  return false;
}

function readInitialMaterial(): Material {
  try {
    const v = Taro.getStorageSync(MATERIAL_KEY) as Material | '';
    if (v === 'glass' || v === 'flat') return v;
  } catch {
    /* ignore */
  }
  return 'glass';
}

function readInitialFont(): FontOption {
  try {
    const v = Taro.getStorageSync(FONT_KEY);
    if (FONT_OPTIONS.includes(v as FontOption)) return v as FontOption;
  } catch {
    /* ignore */
  }
  return 'system';
}

function readInitialDensity(): DensityOption {
  try {
    const v = Taro.getStorageSync(DENSITY_KEY);
    if (DENSITY_OPTIONS.includes(v as DensityOption)) return v as DensityOption;
  } catch {
    /* ignore */
  }
  return 'standard';
}

export const useThemeStore = create<ThemeStoreState>((set) => ({
  theme: readInitialTheme(),
  material: readInitialMaterial(),
  font: readInitialFont(),
  density: readInitialDensity(),
  reducedMotion: readInitialReducedMotion(),
  systemDark: false,
  refreshSystemTheme: () => set({ systemDark: systemTheme() === 'dark' }),
  setTheme: (t) => {
    applyTheme(t);
    set({ theme: t });
  },
  setMaterial: (m) => {
    try {
      Taro.setStorageSync(MATERIAL_KEY, m);
    } catch {
      /* ignore */
    }
    set({ material: m });
  },
  setFont: (f) => {
    try {
      Taro.setStorageSync(FONT_KEY, f);
    } catch {
      /* ignore */
    }
    set({ font: f });
  },
  setDensity: (d) => {
    try {
      Taro.setStorageSync(DENSITY_KEY, d);
    } catch {
      /* ignore */
    }
    set({ density: d });
  },
  setReducedMotion: (v) => {
    try {
      Taro.setStorageSync(MOTION_KEY, v);
    } catch {
      /* ignore */
    }
    set({ reducedMotion: v });
  },
}));
