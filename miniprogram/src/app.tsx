/**
 * 小程序入口
 *
 * 注册全局状态 + 启动数据 + 全局错误兜底
 */

import type { ReactNode, CSSProperties } from 'react';
import { useEffect, useState } from 'react';
import { View } from '@tarojs/components';
// 必须在任何加密操作前先注入安全随机源（微信小程序无 WebCrypto）
import './lib/crypto-polyfill';
import Taro from '@tarojs/taro';
import { useLaunch } from '@tarojs/taro';
import { AuthProvider } from './state/auth';
import { useThemeStore, applyTheme, systemTheme } from './state/theme';
import { auroraBase } from './lib/theme-chrome';
import ConflictDialog from './components/ConflictDialog';
import ForceUpdateGate from './components/ForceUpdateGate';
import { useModeStore } from './lib/mode-store';
import { useAuthStore } from './state/auth';
import { flushOfflineQueue } from './lib/offline-queue';
import { enqueueDiagEvent, flushDiagnostics } from './lib/diagnostics';
import { checkUpdateOnce, resetUpdateCache } from './lib/update-check';
import { clearForceUpdate, getForceUpdateInfo, subscribeForceUpdate } from './lib/force-update';
import { readAutolockMinutes } from './lib/autolock';
import { t } from './lib/i18n';
import './app.scss';

function App({ children }: { children?: ReactNode }) {
  const theme = useThemeStore((s) => s.theme);
  const authState = useAuthStore((s) => s.authState);
  const mode = useModeStore((s) => s.mode);
  const [forceUpdate, setForceUpdate] = useState(getForceUpdateInfo());
  useEffect(() => subscribeForceUpdate(() => setForceUpdate(getForceUpdateInfo())), []);
  useEffect(() => {
    if (authState === 'unlocked' && mode === 'online') {
      void checkUpdateOnce();
    }
  }, [authState, mode]);
  const retryForceUpdate = () => {
    resetUpdateCache();
    clearForceUpdate();
    void checkUpdateOnce(true);
  };

  // 液态玻璃极光背景：改用内联样式渲染（Taro 的 `page` 令牌与 ::before 简写在 H5
  // 会被 postcss 丢弃，内联不受影响）。页面根 .taro_page 已在 app.scss 设透明。
  const isDark = theme === 'dark' || (theme === 'auto' && systemTheme() === 'dark');
  const glassLayer: CSSProperties = {
    position: 'fixed',
    top: '-20%',
    left: '-20%',
    right: '-20%',
    bottom: '-20%',
    zIndex: 0,
    pointerEvents: 'none',
    backgroundColor: auroraBase(isDark ? 'dark' : 'light'),
    backgroundImage: isDark
      ? 'radial-gradient(120% 80% at 10% -12%, rgba(56,189,248,0.78), transparent 60%),' +
        'radial-gradient(110% 70% at 112% 6%, rgba(99,102,241,0.7), transparent 55%),' +
        'radial-gradient(90% 70% at 50% 116%, rgba(37,99,235,0.78), transparent 60%),' +
        'radial-gradient(70% 60% at 84% 78%, rgba(34,211,238,0.58), transparent 62%)'
      : 'radial-gradient(120% 80% at 10% -12%, rgba(56,189,248,0.5), transparent 60%),' +
        'radial-gradient(110% 70% at 112% 6%, rgba(59,130,246,0.45), transparent 55%),' +
        'radial-gradient(90% 70% at 50% 116%, rgba(99,102,241,0.42), transparent 60%),' +
        'radial-gradient(70% 60% at 84% 78%, rgba(34,211,238,0.4), transparent 62%)',
  };

  // 启动：注册全局错误兜底 + 应用主题
  useLaunch(() => {
    // 全局 JS 错误兜底：防止未捕获异常导致白屏
    Taro.onError((err) => {
      console.error('[DustNote] 全局错误:', err);
      const e = err as { message?: string; stack?: string } | undefined;
      // error-text-scope: payload —— 诊断上报载荷
      enqueueDiagEvent('error', e?.message ?? String(err ?? ''), e?.stack);
      Taro.showToast({ title: t('app.error_toast'), icon: 'none', duration: 2000 });
    });

    // 未处理的 Promise rejection 兜底
    Taro.onUnhandledRejection((res) => {
      // 用户主动取消 ActionSheet/Modal 在部分基础库以 reject 形式抛出，属正常交互
      const reason = res?.reason;
      const errMsg = typeof reason === 'string' ? reason : (reason as { errMsg?: string })?.errMsg;
      if (errMsg && /cancel/.test(errMsg)) return;
      console.error('[DustNote] 未捕获的异步错误:', reason ?? res);
      const e = reason as { message?: string; stack?: string } | undefined;
      // error-text-scope: payload —— 诊断上报载荷
      enqueueDiagEvent('rejection', e?.message ?? String(reason ?? res ?? ''), e?.stack);
    });

    // 页面不存在兜底（路由配置错误或分包加载失败时触发）
    Taro.onPageNotFound(() => {
      Taro.reLaunch({ url: '/pages/mode-select/index' });
    });

    // 微信隐私授权（审计 LIFE-012）：__usePrivacyCheck__: true 后，任何隐私接口
    // （chooseMessageFile / openDocument 等）在用户未同意《用户隐私保护指引》时
    // 会挂起并触发本事件。这里弹官方授权弹窗：同意按钮用
    // open-type="agreePrivacyAuthorization"（基础库校验必须真实点击），
    // 「查看指引」可打开微信托管的隐私协议原文。仅 weapp 环境注册。
    if (process.env.TARO_ENV === 'weapp' && typeof Taro.onNeedPrivacyAuthorization === 'function') {
      Taro.onNeedPrivacyAuthorization((resolve) => {
        // 曝光上报：告知平台弹窗已展示（官方建议在弹窗渲染后调用）
        resolve({ event: 'exposureAuthorization' });
        Taro.showModal({
          title: t('app.privacy_title'),
          content: t('app.privacy_content'),
          confirmText: t('app.privacy_agree'),
          cancelText: t('app.privacy_reject'),
          success: (res) => {
            if (res.confirm) {
              // agree 需带真实被点击的同意按钮 id；showModal 的确认按钮由
              // 基础库代为校验（等价于 agreePrivacyAuthorization），无自定义
              // 按钮场景传 event 即可
              resolve({ event: 'agree' });
            } else {
              resolve({ event: 'disagree' });
            }
          },
          fail: () => resolve({ event: 'disagree' }),
        });
      });
    }

    applyTheme(theme);

    // 自动锁屏：切后台超过设定分钟数后，回前台时锁定（0 = 关闭）
    let hiddenAt = 0;
    Taro.onAppHide?.(() => {
      hiddenAt = Date.now();
    });
    Taro.onAppShow?.(() => {
      // 回前台补投诊断队列
      const { mode: m } = useModeStore.getState();
      if (m === 'online') void flushDiagnostics();
      if (!hiddenAt) return;
      const min = readAutolockMinutes();
      const { initialized } = useModeStore.getState();
      const { authState, lock } = useAuthStore.getState();
      if (
        min > 0 &&
        initialized &&
        authState === 'unlocked' &&
        Date.now() - hiddenAt >= min * 60_000
      ) {
        try {
          lock();
          Taro.showToast({ title: t('app.auto_locked'), icon: 'none' });
        } catch {
          /* 忽略 */
        }
      }
      hiddenAt = 0;
    });

    // 启动时重放离线队列（联机且已解锁时才有意义；编辑页只入队不主动
    // flush 的残留——冷启动补一轮，避免离线改动滞留到下次保存才同步）
    setTimeout(() => {
      const { mode } = useModeStore.getState();
      const { authState } = useAuthStore.getState();
      if (mode === 'online' && authState === 'unlocked') {
        void flushOfflineQueue().catch(() => undefined);
        void flushDiagnostics();
        void checkUpdateOnce();
      }
    }, 3000);

    // 微信小程序更新检测
    // 当微信客户端检测到新版本的小程序时，提示用户重启
    // H5 端 getUpdateManager 虽存在但返回的对象缺 onCheckForUpdate 等方法，
    // 需同时探测方法本身（仅 weapp 有完整实现）
    if (process.env.TARO_ENV === 'weapp' && typeof Taro.getUpdateManager === 'function') {
      const updateManager = Taro.getUpdateManager();
      updateManager.onCheckForUpdate((res) => {
        if (res.hasUpdate) {
          console.log('[DustNote] 小程序有新版本可用');
        }
      });
      updateManager.onUpdateReady(() => {
        Taro.showModal({
          title: t('settings.update_ready_title'),
          content: t('app.update_ready_content'),
          success: (modalRes) => {
            if (modalRes.confirm) {
              updateManager.applyUpdate();
            }
          },
        });
      });
      updateManager.onUpdateFailed(() => {
        Taro.showToast({ title: t('settings.update_failed'), icon: 'none' });
      });
    }
  });

  return (
    <AuthProvider>
      <View className="glass-aurora" style={glassLayer} />
      <View style={{ position: 'relative', zIndex: 1 }}>
        {children}
        <ConflictDialog />
        {forceUpdate ? <ForceUpdateGate info={forceUpdate} onRetry={retryForceUpdate} /> : null}
      </View>
    </AuthProvider>
  );
}

export default App;
