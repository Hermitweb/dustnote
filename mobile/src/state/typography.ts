/**
 * 排版偏好（字体 / 密度）—— 移动端
 *
 * 为什么补这个 store：docs/user-guide.md §3.3 与 §13.5 都把「主题/字体/密度」
 * 标成 ✅，web 与小程序也早就各有这两个设置项，但移动端**一个都没有**——
 * `density` 在 mobile/src 里只出现在默认值和「清空数据」的重置里，没有任何
 * UI、也没有任何样式消费它。文档宣称支持、代码里无处可改，正是最该消灭的那类。
 *
 * 档位表不在本类里：`@dustnote/shared/typography` 是四端唯一事实源，
 * 存储键与小程序保持一致（dustnote_font / dustnote_density），
 * 这样同一账号在两端的选择各自独立、但语义相同。
 */
import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  DEFAULT_DENSITY,
  DEFAULT_FONT,
  normalizeDensity,
  normalizeFont,
  type DensityOption,
  type FontOption,
} from '@dustnote/shared';

const FONT_KEY = 'dustnote_font';
const DENSITY_KEY = 'dustnote_density';

interface TypographyState {
  font: FontOption;
  density: DensityOption;
  setFont: (f: FontOption) => void;
  setDensity: (d: DensityOption) => void;
}

export const useTypographyStore = create<TypographyState>((set) => ({
  font: DEFAULT_FONT,
  density: DEFAULT_DENSITY,
  setFont: (font) => {
    AsyncStorage.setItem(FONT_KEY, font).catch(() => undefined);
    set({ font });
  },
  setDensity: (density) => {
    AsyncStorage.setItem(DENSITY_KEY, density).catch(() => undefined);
    set({ density });
  },
}));

// 与 theme.ts 的初始化同一时机：读不到 / 读到旧值一律回落默认档
Promise.all([AsyncStorage.getItem(FONT_KEY), AsyncStorage.getItem(DENSITY_KEY)])
  .then(([f, d]) => {
    useTypographyStore.setState({
      font: normalizeFont(f),
      density: normalizeDensity(d),
    });
  })
  .catch(() => undefined);
