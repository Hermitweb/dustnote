/**
 * RN 动效助手：时长与曲线全部来自 `@dustnote/shared` 的 MOTION，这里只补
 * 「RN 怎么驱动」这一层。
 *
 * 铁律：**高频交互触发的动画一律 `useNativeDriver: true`**。
 * JS 驱动的 Animated 每帧都要过一遍 JS 线程，滚动/连击时必然掉帧；
 * transform 与 opacity 是原生驱动支持的属性，没有理由不用。
 * 反过来，width / height / 颜色这些不支持原生驱动的属性，本模块**不提供**，
 * 从形状上避免有人误用后悄悄掉帧。
 */

import { useEffect, useRef } from 'react';
import { Animated, Easing } from 'react-native';
import { MOTION } from '@dustnote/shared';
import { useReducedMotionStore } from '../state/reduced-motion';

/** 与 shared 的 MOTION 对齐，组件直接用它而不是各自手写毫秒数 */
export const MOTION_MS = MOTION;

const CUBIC_BEZIER_RE =
  /^cubic-bezier\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)$/;

/**
 * 把 shared 的 `cubic-bezier(a, b, c, d)` 解析成 RN 的 Easing 函数。
 *
 * 为什么不是各写一套：曲线是端间漂移最隐蔽的一种——同一动作在 web 跟手、
 * 在安卓「就是感觉不对」，但谁也说不出差在哪。解析而不是重抄，曲线才只有一份。
 */
export function parseCubicBezier(ease: string): ((t: number) => number) | undefined {
  const m = CUBIC_BEZIER_RE.exec(ease);
  if (!m) return undefined;
  const [x1, y1, x2, y2] = [m[1], m[2], m[3], m[4]].map(Number);
  if ([x1, y1, x2, y2].some((n) => !Number.isFinite(n))) return undefined;
  return Easing.bezier(x1, y1, x2, y2);
}

/** 共享曲线在 RN 侧的形态；解析失败时退回 RN 自带的三次方收尾（仍然只有时长一份来源） */
export const MOTION_EASING: (t: number) => number =
  parseCubicBezier(MOTION.ease) ?? Easing.out(Easing.cubic);

/**
 * `Animated.timing` 的配置（纯数据，拆出来是为了可测——不依赖 RN 运行时）。
 * `useNativeDriver: true` 是硬编码的，不是可选参数。
 */
export function timingConfig(toValue: number, duration: number = MOTION.med) {
  return {
    toValue,
    // 降低动效开启时时长归零：RN 没有 CSS 媒体查询，显式开关由设置页控制
    duration: useReducedMotionStore.getState().enabled ? 0 : duration,
    easing: MOTION_EASING,
    useNativeDriver: true,
  };
}

/** 在原值上跑一段原生驱动的补间 */
export function animateTo(
  value: Animated.Value,
  toValue: number,
  duration: number = MOTION.med
): Animated.CompositeAnimation {
  return Animated.timing(value, timingConfig(toValue, duration));
}

/**
 * 挂载（或 dependency 变化）时播放一次 0 → 1 的淡入。
 *
 * 用在「出现即播」的容器上：斜杠菜单、空态/错误占位等。返回的 Animated.Value
 * 直接给 `opacity` / `transform` 用，动画结束或卸载时自动 stop。
 */
export function useFadeIn(dependency: unknown): Animated.Value {
  const value = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    value.setValue(0);
    const anim = animateTo(value, 1, MOTION.med);
    anim.start();
    return () => anim.stop();
  }, [dependency, value]);
  return value;
}
