/**
 * 偏好设置与服务端同步（对齐 server GET/PATCH /preferences）
 *
 * 小程序此前主题（亮/暗/跟随）、字体、密度、语言、自动锁屏全部只写本机
 * storage，从未 PATCH /preferences，也从不应用加载到的服务端偏好。
 *
 * 小程序没有 7 套调色板（CSS 令牌只有亮/暗两套），因此只同步它实际持有的
 * 字段：mode（亮/暗/跟随）→ 服务端 preferences.mode；font / density /
 * language / autoLock 两端同义。调色板 theme 字段属 web/mobile/desktop 特有，
 * 本端不写入（避免用默认值覆盖其他端选的主题）。
 */
import {
  AUTO_LOCK_OPTIONS,
  normalizeDensity,
  normalizeFont,
  type Preferences,
} from '@dustnote/shared';
import { getApi } from '../state/auth';
import { useModeStore } from './mode-store';
import { useThemeStore, type Theme } from '../state/theme';
import { setLanguage, type Language } from './i18n';
import { writeAutolockMinutes } from './autolock';

const VALID_AUTO_LOCK: readonly number[] = AUTO_LOCK_OPTIONS;

/** 服务端偏好应用到本机（只接纳合法值，非法忽略） */
export function applyServerPreferences(prefs: Partial<Preferences> | null | undefined): void {
  if (!prefs) return;
  const s = useThemeStore.getState();
  if (prefs.mode === 'light' || prefs.mode === 'dark' || prefs.mode === 'auto') {
    s.setTheme(prefs.mode as Theme);
  }
  if (prefs.font) s.setFont(normalizeFont(prefs.font));
  if (prefs.density) s.setDensity(normalizeDensity(prefs.density));
  if (prefs.language === 'zh-CN' || prefs.language === 'en') {
    setLanguage(prefs.language as Language);
  }
  if (typeof prefs.autoLock === 'number' && VALID_AUTO_LOCK.includes(prefs.autoLock)) {
    writeAutolockMinutes(prefs.autoLock);
  }
}

/** 本机偏好变化 → PATCH 服务端（仅联机模式；失败静默） */
export function pushPreferences(partial: Partial<Preferences>): void {
  if (useModeStore.getState().mode !== 'online') return;
  try {
    void getApi()
      .patch('/preferences', partial)
      .catch(() => undefined);
  } catch {
    /* 未配置服务器 / 未解锁：静默，本地已生效 */
  }
}
