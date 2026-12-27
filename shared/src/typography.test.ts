/**
 * shared/typography.ts 单测 —— 四端共用的字体 / 密度档位表
 *
 * 重点不是「数字对不对」，而是**非法值必须回落**：老存储、服务端下发、
 小程序的旧档位名都可能带进来，回落不一致就会出现「同一个存档在不同端
 表现不同」。
 */
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_DENSITY,
  DEFAULT_FONT,
  DENSITY_OPTIONS,
  DENSITY_PRESETS,
  FONT_FAMILY_NAMES,
  FONT_OPTIONS,
  isDensityOption,
  isFontOption,
  normalizeDensity,
  normalizeFont,
} from './typography.js';

describe('档位表', () => {
  it('字体只有 system / manrope（lxgw 已从全端移除）', () => {
    expect([...FONT_OPTIONS]).toEqual(['system', 'manrope']);
  });

  it('密度三档与 web 的验收口径一致', () => {
    expect(DENSITY_PRESETS.comfortable).toEqual({ lineHeight: 1.85, density: 1.08 });
    expect(DENSITY_PRESETS.standard).toEqual({ lineHeight: 1.6, density: 1 });
    expect(DENSITY_PRESETS.compact).toEqual({ lineHeight: 1.35, density: 0.9 });
  });

  it('每个档位都在选项表里，避免「能存不能选」', () => {
    expect([...DENSITY_OPTIONS].sort()).toEqual(Object.keys(DENSITY_PRESETS).sort());
  });

  it('system 不指定字体族，其余给出 RN 能解析的族名', () => {
    expect(FONT_FAMILY_NAMES.system).toBeNull();
    expect(FONT_FAMILY_NAMES.manrope).toBe('Manrope');
  });
});

describe('回落', () => {
  it('非法字体值一律回默认档', () => {
    expect(DEFAULT_FONT).toBe('system');
    for (const v of ['lxgw', '', null, undefined, 7, {}]) {
      expect(normalizeFont(v)).toBe('system');
    }
    expect(normalizeFont('manrope')).toBe('manrope');
  });

  it('非法密度值一律回默认档', () => {
    expect(DEFAULT_DENSITY).toBe('standard');
    for (const v of ['loose', '', null, undefined, 1, {}]) {
      expect(normalizeDensity(v)).toBe('standard');
    }
    expect(normalizeDensity('compact')).toBe('compact');
  });

  it('类型守卫与 normalize 同口径', () => {
    expect(isFontOption('lxgw')).toBe(false);
    expect(isDensityOption('standard')).toBe(true);
  });
});
