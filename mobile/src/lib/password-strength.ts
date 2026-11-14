/**
 * 密码强度分档（移动端唯一一份）
 *
 * 设置页与单机设置页此前各写一遍同样的 5 档判定，任何一档调整都会让
 * 「同一个密码在两个页面显示两种强度」。这里收敛成纯函数，文案 key
 * 一并在同一处维护，调用方用 t() 取词。
 */
import { MIN_PASSWORD_LENGTH, PASSWORD_TIER_THRESHOLDS } from '@dustnote/shared';

export type PasswordLevel = 0 | 1 | 2 | 3 | 4;

export const PASSWORD_LEVEL_LABEL_KEYS: Record<PasswordLevel, string> = {
  0: 'auth.strength_min8',
  1: 'auth.strength_weak',
  2: 'auth.strength_medium',
  3: 'auth.strength_good',
  4: 'auth.strength_strong',
};

export function passwordLevel(pw: string): PasswordLevel {
  if (pw.length < MIN_PASSWORD_LENGTH) return 0;
  if (pw.length < PASSWORD_TIER_THRESHOLDS.medium) return 1;
  if (!/[A-Z]/.test(pw) || !/[a-z]/.test(pw) || !/\d/.test(pw)) return 2;
  if (pw.length >= PASSWORD_TIER_THRESHOLDS.strong) return 4;
  return 3;
}
