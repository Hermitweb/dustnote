/**
 * 密码强度条（小程序唯一一份）
 *
 * 设置页 / 单机设置页 / 单机恢复页此前各写一遍同样的四档判定，
 * 档口或宽度任何一处调整都会让同一个密码在不同页面显示不同强度。
 * 这里收敛成纯函数：文案由调用方的 t() 取词，档位与条宽在同一处维护。
 */
import { MIN_PASSWORD_LENGTH, PASSWORD_TIER_THRESHOLDS } from '@dustnote/shared';

export type StrengthLevel = 'weak' | 'medium' | 'strong';

export interface Strength {
  label: string;
  level: StrengthLevel;
  width: number;
}

export function evalStrength(p: string, t: (key: string) => string): Strength {
  if (p.length < MIN_PASSWORD_LENGTH)
    return { label: t('common.strength_weak'), level: 'weak', width: 25 };
  if (p.length < PASSWORD_TIER_THRESHOLDS.medium)
    return { label: t('common.strength_medium'), level: 'medium', width: 60 };
  if (p.length >= PASSWORD_TIER_THRESHOLDS.strong)
    return { label: t('common.strength_strong'), level: 'strong', width: 100 };
  return { label: t('common.strength_good'), level: 'medium', width: 80 };
}
