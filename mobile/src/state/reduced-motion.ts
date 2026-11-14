/**
 * 降低动效偏好（移动端）
 *
 * web 靠 @media (prefers-reduced-motion) 自动跟随系统；小程序 weapp 渲染层
 * 不吃这条媒体查询，所以做了显式开关。移动端同样没有可靠的跨端媒体查询，
 * 此前完全没有入口——对动效敏感的用户只能忍受。这里补齐显式开关，
 * 由 lib/motion 的 timingConfig 消费（开启后时长归零，动画变为瞬时）。
 */
import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';

const STORAGE_KEY = 'dustnote_reduced_motion';

interface ReducedMotionState {
  enabled: boolean;
  setEnabled: (v: boolean) => void;
}

export const useReducedMotionStore = create<ReducedMotionState>((set) => ({
  enabled: false,
  setEnabled: (enabled) => {
    AsyncStorage.setItem(STORAGE_KEY, String(enabled)).catch(() => undefined);
    set({ enabled });
  },
}));

AsyncStorage.getItem(STORAGE_KEY)
  .then((v) => {
    if (v !== null) useReducedMotionStore.setState({ enabled: v === 'true' });
  })
  .catch(() => undefined);
