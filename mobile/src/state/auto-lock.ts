/**
 * 自动锁屏偏好（移动端）
 *
 * 用户指南 §7：默认空闲 15 分钟自动锁屏，可选 5/15/30/60 或「从不」；
 * 移动端切到后台时立即锁屏（见 App.tsx）。此前移动端只有后者，
 * 设置页没有任何入口，服务端 preferences.auto_lock 也没人消费。
 *
 * 选项与默认值取自 @dustnote/shared，和 web / 小程序同一份。
 */
import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AUTO_LOCK_OPTIONS, DEFAULT_AUTO_LOCK_MINUTES } from '@dustnote/shared';

const STORAGE_KEY = 'dustnote_autolock_min';
const VALID_MINUTES = new Set<number>(AUTO_LOCK_OPTIONS);

interface AutoLockState {
  minutes: number;
  setMinutes: (m: number) => void;
}

export const useAutoLockStore = create<AutoLockState>((set) => ({
  minutes: DEFAULT_AUTO_LOCK_MINUTES,
  setMinutes: (minutes) => {
    AsyncStorage.setItem(STORAGE_KEY, String(minutes)).catch(() => undefined);
    set({ minutes });
  },
}));

// 与 theme store 同一套做法：模块加载即读，读不到/非法即回落默认
AsyncStorage.getItem(STORAGE_KEY)
  .then((raw) => {
    const n = raw === null ? Number.NaN : Number(raw);
    if (Number.isFinite(n) && n >= 0 && VALID_MINUTES.has(n)) {
      useAutoLockStore.setState({ minutes: n });
    }
  })
  .catch(() => undefined);
