/**
 * 空闲自动锁定守卫（移动端）
 *
 * 用户指南 §7 的「空闲 N 分钟自动锁屏」在移动端此前没有实现：App.tsx 只在
 * 切后台时立即 lock()，前台放着不动永远不会锁。web 端同一规则见
 * web/src/App.tsx 的 IDLE_EVENTS + idleTimer。
 *
 * 实现要点：
 * - 用根 View 的 onStartShouldSetResponderCapture 捕获每次触摸的「开始」相位，
 *   重置计时并返回 false（不抢 responder，子组件行为不变）。RN 没有 DOM 那种
 *   全局 pointer 事件，这是不引第三方库的前提下唯一能覆盖「打字也算活动」的做法。
 * - 回前台（AppState active）时重置，避免后台期间空耗。
 * - minutes = 0（从不）不启计时；未解锁不启计时。
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { AppState, View } from 'react-native';
import { createSheet } from '../lib/typography';
import { useAuthStore } from '../state/auth';
import { useAutoLockStore } from '../state/auto-lock';

export function IdleAutoLock({ children }: { children: ReactNode }) {
  const minutes = useAutoLockStore((s) => s.minutes);
  const authState = useAuthStore((s) => s.authState);

  const authStateRef = useRef(authState);
  authStateRef.current = authState;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (authState !== 'unlocked' || minutes <= 0) {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      return;
    }
    const ms = minutes * 60_000;
    const reset = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        if (authStateRef.current === 'unlocked') useAuthStore.getState().lock();
      }, ms);
    };
    resetRef.current = reset;
    reset();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') reset();
    });
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      sub.remove();
      resetRef.current = () => undefined;
    };
  }, [authState, minutes]);

  return (
    <View
      style={styles.root}
      onStartShouldSetResponderCapture={() => {
        resetRef.current();
        return false;
      }}
    >
      {children}
    </View>
  );
}

const styles = createSheet({
  root: { flex: 1 },
});
