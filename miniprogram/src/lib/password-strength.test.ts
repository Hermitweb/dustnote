import { describe, it, expect } from 'vitest';
import { evalStrength } from './password-strength';

const t = (key: string) => key;

describe('evalStrength', () => {
  it('不足最小长度 → weak / 25', () => {
    expect(evalStrength('', t)).toEqual({
      label: 'common.strength_weak',
      level: 'weak',
      width: 25,
    });
    expect(evalStrength('A1!b', t)).toEqual({
      label: 'common.strength_weak',
      level: 'weak',
      width: 25,
    });
  });

  it('6~11 位 → medium / 60', () => {
    expect(evalStrength('abcdef', t).level).toBe('medium');
    expect(evalStrength('abcdef', t).width).toBe(60);
  });

  it('12~15 位 → good / 80（样式仍走 medium 档）', () => {
    expect(evalStrength('abcdefghijkl', t)).toEqual({
      label: 'common.strength_good',
      level: 'medium',
      width: 80,
    });
  });

  it('>= 16 位 → strong / 100', () => {
    expect(evalStrength('abcdefghijklmnop', t)).toEqual({
      label: 'common.strength_strong',
      level: 'strong',
      width: 100,
    });
  });
});
