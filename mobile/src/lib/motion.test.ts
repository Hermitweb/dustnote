/**
 * 动效助手测试
 *
 * 锁两件 60/120fps 的前提：
 * 1. 时长只来自 shared 的 MOTION，各端不重抄毫秒数；
 * 2. 所有 animation config 一律 useNativeDriver: true（JS 驱动必然掉帧）。
 */
import { describe, expect, it } from 'vitest';
import { MOTION } from '@dustnote/shared';
import { MOTION_EASING, MOTION_MS, parseCubicBezier, timingConfig } from './motion';
import { useReducedMotionStore } from '../state/reduced-motion';

describe('motion', () => {
  it('时长与 shared 的 MOTION 完全一致（同一份来源）', () => {
    expect(MOTION_MS).toBe(MOTION);
    expect(timingConfig(1).duration).toBe(MOTION.med);
    expect(timingConfig(1, MOTION.slow).duration).toBe(MOTION.slow);
  });

  it('所有动画都走原生驱动', () => {
    expect(timingConfig(0).useNativeDriver).toBe(true);
    expect(timingConfig(1, 0).useNativeDriver).toBe(true);
  });

  it('降低动效开启 → 时长归零（动画变为瞬时，仍走原生驱动）', () => {
    useReducedMotionStore.setState({ enabled: true });
    expect(timingConfig(1).duration).toBe(0);
    expect(timingConfig(1).useNativeDriver).toBe(true);
    useReducedMotionStore.setState({ enabled: false });
    expect(timingConfig(1).duration).toBe(MOTION.med);
  });

  it('曲线由 shared 的 cubic-bezier 解析而来，不是另抄一份', () => {
    const fn = parseCubicBezier(MOTION.ease);
    expect(fn).toBeTypeOf('function');
    expect(MOTION_EASING).toBeTypeOf('function');
    // 归一化曲线：起点 0、终点 1
    expect(MOTION_EASING(0)).toBeCloseTo(0, 5);
    expect(MOTION_EASING(1)).toBeCloseTo(1, 5);
    // 与「当场解析 shared 曲线」的结果逐点一致（说明没有第二份曲线）
    for (const t of [0.25, 0.5, 0.75]) {
      expect(MOTION_EASING(t)).toBeCloseTo(fn!(t), 5);
    }
  });

  it('解析不了的曲线返回 undefined，由调用方决定回退', () => {
    expect(parseCubicBezier('ease-in-out')).toBeUndefined();
    expect(parseCubicBezier('cubic-bezier(1,2)')).toBeUndefined();
    expect(parseCubicBezier('cubic-bezier(a,b,c,d)')).toBeUndefined();
  });
});
