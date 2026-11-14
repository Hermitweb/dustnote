import { describe, it, expect } from 'vitest';
import { passwordLevel, PASSWORD_LEVEL_LABEL_KEYS } from './password-strength';

describe('passwordLevel', () => {
  it('不足最小长度 → 0', () => {
    expect(passwordLevel('')).toBe(0);
    expect(passwordLevel('A1!b')).toBe(0);
  });

  it('6~11 位 → 1', () => {
    expect(passwordLevel('abcdef')).toBe(1);
    expect(passwordLevel('abcdefgH1')).toBe(1);
  });

  it('12~15 位但缺大写/小写/数字之一 → 2', () => {
    expect(passwordLevel('abcdefghijkl')).toBe(2);
    expect(passwordLevel('ABCDEFGHIJKL')).toBe(2);
  });

  it('12~15 位且三类齐全 → 3', () => {
    expect(passwordLevel('abcdEFGH1234')).toBe(3);
  });

  it('>= 16 位且三类齐全 → 4', () => {
    expect(passwordLevel('abcdEFGH12345678')).toBe(4);
  });

  it('文案 key 覆盖全部 5 档', () => {
    expect(Object.keys(PASSWORD_LEVEL_LABEL_KEYS)).toHaveLength(5);
  });
});
