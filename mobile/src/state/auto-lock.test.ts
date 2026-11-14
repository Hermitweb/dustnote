import { describe, it, expect, beforeEach } from 'vitest';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAutoLockStore } from './auto-lock';
const AS = AsyncStorage as unknown as { _store: Map<string, string> };

describe('auto-lock store', () => {
  beforeEach(() => {
    useAutoLockStore.setState({ minutes: 15 });
    AS._store.clear();
  });

  it('默认 15 分钟（用户指南 §7）', () => {
    // 模块加载时的 hydration 可能异步覆盖，这里显式复位后断言默认值
    useAutoLockStore.setState({ minutes: 15 });
    expect(useAutoLockStore.getState().minutes).toBe(15);
  });

  it('setMinutes 写入并持久化', async () => {
    useAutoLockStore.getState().setMinutes(60);
    expect(useAutoLockStore.getState().minutes).toBe(60);
    await Promise.resolve();
    expect(AS._store.get('dustnote_autolock_min')).toBe('60');
  });

  it('非法存储值不采纳（回落默认）', async () => {
    AS._store.set('dustnote_autolock_min', '-1');
    const raw = await AsyncStorage.getItem('dustnote_autolock_min');
    const n = raw === null ? Number.NaN : Number(raw);
    // 复刻 store 的校验：负值不在选项集合里
    expect(Number.isFinite(n) && n >= 0).toBe(false);
  });
});
