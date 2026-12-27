/**
 * react-native 桩：只保留被测模块触达的表面（Alert/AppState/Platform）。
 * AppState._fire 供测试模拟前后台切换。
 */

/** Animated 配置体（与真库同名字段，够断言 useNativeDriver / duration 用） */
export interface TimingConfig {
  toValue: number;
  duration?: number;
  easing?: (t: number) => number;
  useNativeDriver?: boolean;
}

/** Animated.Value 的最小形状：本仓库只用到 setValue */
export class AnimatedValue {
  private value: number;
  constructor(initial = 0) {
    this.value = initial;
  }
  setValue(next: number): void {
    this.value = next;
  }
  getValue(): number {
    return this.value;
  }
}

export const Animated = {
  Value: AnimatedValue,
  timing: (_value: unknown, config: TimingConfig) => ({
    config,
    start: (_callback?: (result: { finished: boolean }) => void) => undefined,
    stop: () => undefined,
  }),
};

export const Easing = {
  // 曲线形状本身不是测试对象（真值来自 shared 的 MOTION.ease），这里只要可调用
  bezier:
    () =>
    (t: number): number =>
      t,
  cubic: (t: number): number => t * t * t,
  out:
    (fn: (t: number) => number) =>
    (t: number): number =>
      1 - fn(1 - t),
};

export const Alert = {
  alert: (..._args: unknown[]) => undefined,
};

type Listener = (state: string) => void;
const listeners = new Set<Listener>();
export const AppState = {
  currentState: 'active' as string,
  addEventListener(_type: string, cb: Listener) {
    listeners.add(cb);
    return { remove: () => listeners.delete(cb) };
  },
  _fire(state: string) {
    AppState.currentState = state;
    for (const l of listeners) l(state);
  },
};

export const Platform = {
  OS: 'android' as const,
  Version: 34,
  constants: {
    Brand: 'TestBrand',
    Model: 'TestModel',
    Release: '14',
    apiLevel: 34,
  },
};

/** 原生模块表：用例按需注入（如 NativeModules.DustNoteHotUpdate），默认什么都不装 */
export const NativeModules: Record<string, unknown> = {};

export default {
  Alert,
  AppState,
  Animated,
  Easing,
  NativeModules,
  Platform,
};
