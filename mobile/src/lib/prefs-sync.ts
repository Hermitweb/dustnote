/**
 * 偏好设置与服务端同步（对齐 server GET/PATCH /preferences）
 *
 * 移动端此前的主题 / 模式 / 字体 / 密度 / 语言 / 自动锁屏全部只写本机
 * AsyncStorage：换设备后仍是一套默认值，服务端 preferences 行也没有人消费。
 * 这里复用 web prefs-slice 的同一口径：
 * - 启动/加载数据后把服务端偏好合并应用到本机（只接纳合法值，非法忽略）；
 * - 本机设置变化时 PATCH 服务端（仅联机模式；失败静默，不阻塞本地切换）。
 */
import {
  AUTO_LOCK_OPTIONS,
  normalizeDensity,
  normalizeFont,
  type Preferences,
} from '@dustnote/shared';
import { api } from '../api';
import { useModeStore } from './mode-store';
import { THEMES, useThemeStore, type ThemeId } from '../theme';
import { useTypographyStore } from '../state/typography';
import { useLanguageStore, type AppLanguage } from './i18n';
import { useAutoLockStore } from '../state/auto-lock';

const THEME_IDS = new Set<string>(THEMES.map((t) => t.id));
const VALID_AUTO_LOCK: readonly number[] = AUTO_LOCK_OPTIONS;

/** 服务端偏好应用到本机（跨设备同步） */
export function applyServerPreferences(prefs: Partial<Preferences> | null | undefined): void {
  if (!prefs) return;
  const theme = useThemeStore.getState();
  if (prefs.theme && THEME_IDS.has(prefs.theme)) {
    theme.setThemeId(prefs.theme as ThemeId);
  }
  if (prefs.mode === 'light' || prefs.mode === 'dark' || prefs.mode === 'auto') {
    theme.setMode(prefs.mode);
  }
  const typo = useTypographyStore.getState();
  if (prefs.font) typo.setFont(normalizeFont(prefs.font));
  if (prefs.density) typo.setDensity(normalizeDensity(prefs.density));
  if (prefs.language === 'zh-CN' || prefs.language === 'en') {
    useLanguageStore.getState().setLanguage(prefs.language as AppLanguage);
  }
  if (typeof prefs.autoLock === 'number' && VALID_AUTO_LOCK.includes(prefs.autoLock)) {
    useAutoLockStore.getState().setMinutes(prefs.autoLock);
  }
}

/** 本机偏好变化 → PATCH 服务端（仅联机模式；失败静默） */
export function pushPreferences(partial: Partial<Preferences>): void {
  if (useModeStore.getState().mode !== 'online') return;
  void api.patch('/preferences', partial).catch(() => undefined);
}
