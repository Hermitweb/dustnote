/**
 * 密码强度评估
 *
 * 轻量启发式：长度 + 字符种类 + 常见弱密码黑名单。
 * 不做熵估计（zxcvbn 太重），适合在输入时实时反馈。
 *
 * 评分 0~4：
 * - 0 很弱（不足 MIN_PASSWORD_LENGTH 或 常见弱密码）
 * - 1 弱（只有一种字符种类）
 * - 2 一般（两种种类）
 * - 3 强（>= 12 字符 + 三种种类）
 * - 4 很强（>= 16 字符 + 四种种类）
 */

import { MIN_PASSWORD_LENGTH, PASSWORD_TIER_THRESHOLDS } from '@dustnote/shared';

export type PasswordStrength = 0 | 1 | 2 | 3 | 4;

const COMMON_WEAK = new Set([
  'password',
  '12345678',
  '123456789',
  '1234567890',
  'qwerty123',
  'abc12345',
  'password1',
  'iloveyou',
  'admin123',
  'letmein1',
  '11111111',
  '00000000',
  'dustnote1',
  'dustnote123',
]);

export function evalPasswordStrength(pw: string): PasswordStrength {
  if (!pw) return 0;
  if (pw.length < MIN_PASSWORD_LENGTH || COMMON_WEAK.has(pw.toLowerCase())) return 0;

  let kinds = 0;
  if (/[a-z]/.test(pw)) kinds++;
  if (/[A-Z]/.test(pw)) kinds++;
  if (/[0-9]/.test(pw)) kinds++;
  if (/[^a-zA-Z0-9]/.test(pw)) kinds++;

  if (pw.length >= PASSWORD_TIER_THRESHOLDS.strong && kinds >= 4) return 4;
  if (pw.length >= PASSWORD_TIER_THRESHOLDS.medium && kinds >= 3) return 3;
  if (kinds >= 2) return 2;
  return 1;
}

export const STRENGTH_LABELS: Record<PasswordStrength, string> = {
  0: 'password.strength_very_weak',
  1: 'password.strength_weak',
  2: 'password.strength_fair',
  3: 'password.strength_strong',
  4: 'password.strength_very_strong',
};

export const STRENGTH_COLORS: Record<PasswordStrength, string> = {
  0: 'bg-danger',
  1: 'bg-danger',
  2: 'bg-warning',
  3: 'bg-success',
  4: 'bg-success',
};
