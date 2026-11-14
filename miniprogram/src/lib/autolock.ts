/**
 * 自动锁屏偏好（小程序唯一一份）
 *
 * 存储键 `dustnote_autolock_min` 此前在 app.tsx 与设置页各写一遍，
 * 且默认值取 0（从不锁定）与用户指南 §7 的「默认 15 分钟」不一致。
 * 这里把键名、选项集合、默认值与读写收敛到一处，语义为：
 * 切后台超过 N 分钟后，回前台时锁定；0 = 从不自动锁定。
 */
import Taro from '@tarojs/taro';
import { AUTO_LOCK_OPTIONS, DEFAULT_AUTO_LOCK_MINUTES } from '@dustnote/shared';

export const AUTOLOCK_STORAGE_KEY = 'dustnote_autolock_min';

/** 选项（字符串形态，给 Taro.showActionSheet 的 itemList 用） */
export const AUTOLOCK_OPTIONS: string[] = AUTO_LOCK_OPTIONS.map(String);

export function readAutolockMinutes(): number {
  try {
    const raw = Taro.getStorageSync(AUTOLOCK_STORAGE_KEY);
    if (raw === '' || raw === undefined || raw === null) return DEFAULT_AUTO_LOCK_MINUTES;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return DEFAULT_AUTO_LOCK_MINUTES;
    return n;
  } catch {
    return DEFAULT_AUTO_LOCK_MINUTES;
  }
}

export function writeAutolockMinutes(minutes: number): void {
  try {
    Taro.setStorageSync(AUTOLOCK_STORAGE_KEY, String(minutes));
  } catch {
    /* 存储不可用时不阻塞设置流程 */
  }
}
