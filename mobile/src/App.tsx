/**
 * DustNote Mobile 主入口（v2.0.0 双模式架构）
 *
 * 启动流程：
 * 1. useModeStore.hydrate() 从 AsyncStorage 加载模式状态（已自动执行）
 * 2. useAuthStore.init() 探测当前模式下的鉴权状态
 *    - standalone：检查本地 LocalAuthBlob + lockoutState
 *    - online：调用 /auth/status + 探测 keychain 缓存
 * 3. 根据 modeStore.initialized 决定是否显示 ModeSelectScreen
 * 4. 根据 authState 路由到不同鉴权页面：
 *    - standalone: StandaloneSetupScreen / StandaloneUnlockScreen / StandaloneRecoverScreen
 *    - online: SetupScreen / UnlockScreen
 * 5. 解锁后路由到主界面（NotesListScreen 等）
 *
 * React Navigation 6 + Stack Navigator
 */

import React, { useEffect, useRef, useState } from 'react';
import { StatusBar, View, ActivityIndicator, AppState, Pressable } from 'react-native';
import { Text } from './components/Text';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useTranslation } from 'react-i18next';
import './lib/i18n'; // 副作用导入：初始化 i18next + 加载 AsyncStorage 语言偏好
import { useAuthStore } from './state/auth';
import { useModeStore } from './lib/mode-store';
import { applyScreenshotSetting } from './lib/screenshot';
import {
  checkAndApplyOta,
  debugApplyFromManifestUrl,
  getDebugOtaManifestUrl,
  markHotUpdateReady,
} from './lib/hot-update';
import { startSyncWs, stopSyncWs } from './lib/sync-ws';
import {
  startClientStateSync,
  stopClientStateSync,
  subscribeRemoteClientState,
} from './lib/client-state-sync';
import { ModeSelectScreen } from './screens/ModeSelectScreen';
import { SetupScreen } from './screens/SetupScreen';
import { UnlockScreen } from './screens/UnlockScreen';
import { StandaloneSetupScreen } from './screens/StandaloneSetupScreen';
import { StandaloneUnlockScreen } from './screens/StandaloneUnlockScreen';
import { StandaloneRecoverScreen } from './screens/StandaloneRecoverScreen';
import { NotesListScreen } from './screens/NotesListScreen';
import { NoteEditScreen } from './screens/NoteEditScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { FoldersScreen } from './screens/FoldersScreen';
import { TrashScreen } from './screens/TrashScreen';
import { SharesScreen } from './screens/SharesScreen';
import { OnlineRecoverScreen } from './screens/OnlineRecoverScreen';
import { withGlass } from './components/withGlass';
import { ErrorBoundary } from './components/ErrorBoundary';
import { IdleAutoLock } from './components/IdleAutoLock';
import { ConflictDialog } from './components/ConflictDialog';
import { useIsDark, useColors } from './theme';
import { useSpacing } from './lib/typography';
import { installGlobalErrorHandler, flushDiagnostics } from './lib/diagnostics';
import { ForceUpdateGate } from './components/ForceUpdateGate';
import { checkUpdateOnce, resetUpdateCache } from './lib/use-update-check';
import {
  clearForceUpdate,
  getForceUpdateInfo,
  reportForceUpdate,
  subscribeForceUpdate,
} from './lib/force-update';

// ── 加密引擎接入（v2.5.21 起多次迭代）──────────────────────────────
// react-native-quick-crypto 此前仅在 package.json 中声明，JS 侧从未调用
// install()，RN 无 WebCrypto → shared deriveKey 的 hasWebCryptoSubtle()
// 推测失败，一直走 @noble/hashes 纯 JS 回退（PBKDF2 310k 迭代分钟级）——
// 这就是「解锁要几分钟」的真根因。v2.5.23 进一步改为**直连原生绑定**：
// Node 风格 quickCrypto.pbkdf2 不经 globalThis.crypto（install() 是否
// 接管全局取决于其它 polyfill 加载顺序，subtle「存在」≠ 原生——真机
// 曾出现诊断「原生」但派生仍分钟级）。注册结果写入 __QCRYPTO_STATUS。
{
  const status: Record<string, unknown> = {};
  try {
    const qc = require('react-native-quick-crypto');
    status.requireOk = true;
    try {
      qc.install();
      status.installOk = !!(globalThis.crypto as { subtle?: unknown } | undefined)?.subtle;
      if (!status.installOk) {
        status.installError = 'install() did not throw but crypto.subtle is still missing';
      }
      // 原生 PBKDF2 直连：deriveKey 最优先走这里（见 shared setPbkdf2NativeImpl）
      if (typeof qc.pbkdf2 === 'function') {
        const { setPbkdf2NativeImpl } = require('@dustnote/shared') as {
          setPbkdf2NativeImpl: (
            fn: (
              password: string | Uint8Array,
              salt: Uint8Array,
              iterations: number,
              dkLen: number
            ) => Promise<Uint8Array>
          ) => void;
        };
        setPbkdf2NativeImpl(
          (password, salt, iterations, dkLen) =>
            new Promise<Uint8Array>((resolve, reject) => {
              qc.pbkdf2(
                password,
                salt,
                iterations,
                dkLen,
                'sha256',
                (err: Error | null, key: Uint8Array) => {
                  if (err) reject(err);
                  else resolve(key instanceof Uint8Array ? key : new Uint8Array(key));
                }
              );
            })
        );
        status.nativePbkdf2 = true;
      } else {
        status.nativePbkdf2 = false;
        status.installError = status.installError ?? 'qc.pbkdf2 is not a function';
      }
    } catch (e) {
      status.installOk = false;
      status.installError = String((e as Error)?.message ?? e);
    }
  } catch (e) {
    status.requireOk = false;
    status.installOk = false;
    status.requireError = String((e as Error)?.message ?? e);
  }
  (globalThis as { __QCRYPTO_STATUS?: Record<string, unknown> }).__QCRYPTO_STATUS = status;
}

// 全局 JS 错误兜底：ErrorBoundary 只覆盖渲染错误，不覆盖异步回调错误。
// 2026-09-25 起接入诊断队列（OBS-R03）：入本地队列（去重+截断），联机模式回传
// 自建服务器 /diagnostics/reports——接收端是用户本人的服务器，不接第三方。
installGlobalErrorHandler();

export type RootStackParamList = {
  ModeSelect: undefined;
  Setup: undefined;
  Unlock: undefined;
  StandaloneSetup: undefined;
  StandaloneUnlock: undefined;
  StandaloneRecover: undefined;
  OnlineRecover: undefined;
  NotesList: undefined;
  NoteEdit: { noteId: string; startInEdit?: boolean };
  Settings: undefined;
  Folders: undefined;
  Trash: undefined;
  Shares: undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();
/** 供跨端操作状态同步（其他端打开笔记时跳转）使用 */
export const navigationRef = createNavigationContainerRef<RootStackParamList>();

// withGlass 只在模块顶层包裹一次。若写在 JSX 里（component={withGlass(X)}），
// 每次 AppInner 渲染都会产生新的组件类型，React 会把当前屏幕整体卸载重挂，
// mount 副作用（整页数据 GET）全部重放——真机审计 2026-09-24：nginx 日志显示
// 用户停留在设置页 33 秒内 tags/preferences/notes/folders/2fa-status 各重复
// 请求 10 次，即 10 次重挂风暴；同理会打断编辑页未保存的本地状态。
const GlassSetup = withGlass(SetupScreen);
const GlassStandaloneSetup = withGlass(StandaloneSetupScreen);
const GlassStandaloneRecover = withGlass(StandaloneRecoverScreen);
const GlassOnlineRecover = withGlass(OnlineRecoverScreen);
const GlassNotesList = withGlass(NotesListScreen);
const GlassNoteEdit = withGlass(NoteEditScreen);
const GlassSettings = withGlass(SettingsScreen);
const GlassFolders = withGlass(FoldersScreen);
const GlassTrash = withGlass(TrashScreen);
const GlassShares = withGlass(SharesScreen);

export default function App() {
  return (
    <ErrorBoundary>
      <IdleAutoLock>
        <AppInner />
      </IdleAutoLock>
    </ErrorBoundary>
  );
}

function AppInner() {
  const isDark = useIsDark();
  const colors = useColors();
  const spacing = useSpacing();
  const { t } = useTranslation();
  const authState = useAuthStore((s) => s.authState);
  const initFailed = useAuthStore((s) => s.initFailed);
  const init = useAuthStore((s) => s.init);
  const lock = useAuthStore((s) => s.lock);
  const mode = useModeStore((s) => s.mode);
  const modeInitialized = useModeStore((s) => s.initialized);
  const hydrated = useModeStore((s) => s.hydrated);

  // 已解锁状态快照：AppState 监听器在闭包中读取，避免 stale closure
  const authStateRef = useRef(authState);
  authStateRef.current = authState;

  // 强制升级阻断页（update-manifest 检查 / 全局 410 拦截）
  const [forceUpdate, setForceUpdate] = useState(getForceUpdateInfo());
  useEffect(() => subscribeForceUpdate(() => setForceUpdate(getForceUpdateInfo())), []);
  const runForceUpdateCheck = () => {
    void checkUpdateOnce().then((r) => {
      if (r.status === 'force_update') {
        reportForceUpdate({
          message: r.message ?? '',
          updateUrl: r.updateUrl,
          version: r.manifest?.forceUpdateVersion ?? undefined,
        });
      }
    });
  };
  useEffect(() => {
    if (authState !== 'unlocked' || mode !== 'online') return;
    runForceUpdateCheck();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authState, mode]);
  const retryForceUpdate = () => {
    resetUpdateCache();
    clearForceUpdate();
    runForceUpdateCheck();
  };

  // 后台自动锁定：App 完全退到后台时清空内存中的 masterKey，防止内存抓取 /
  // Recent Apps 预览泄露密钥；下次回前台需重新解锁。
  // iOS 的 'inactive'（多任务滑入/控制中心/系统分享面板/权限弹窗）不再立即
  // 锁定——审计发现这些瞬态会打断正常操作（如系统分享面板触发 inactive
  // 把已解锁用户踢回解锁页）；仅 'background' 锁定
  useEffect(() => {
    void applyScreenshotSetting();
  }, []);

  // 热更新（Android OTA）：根组件挂载 = 当前加载的 JS 包能把应用跑起来，先向原生
  // 报到把待转正的包转正（否则连续几次启动后会被当成坏包回滚），再查一次清单。
  // 只在启动时查：更新提示会引导重启，不能在编辑笔记的中途弹出来。
  useEffect(() => {
    markHotUpdateReady();
    const debugManifestUrl = getDebugOtaManifestUrl();
    if (debugManifestUrl) {
      // 仅 debug 包：adb 启动参数指定的清单地址，走与正式路径相同的编排（模拟器验证用）
      void debugApplyFromManifestUrl(debugManifestUrl).then((r) =>
        console.log('[hot-update:debug]', r)
      );
    } else {
      void checkAndApplyOta();
    }
  }, []);

  // 回前台时补投诊断队列（OBS-R03）：崩溃常发生在上一会话退出时，
  // 本次启动/回前台再尝试回传。flushDiagnostics 内部单飞 + 全 catch，
  // 失败静默保留到下次。
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextAppState) => {
      if (nextAppState === 'active') {
        void flushDiagnostics();
      }
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextAppState) => {
      // Android 通常直接 inactive -> background；仅 'background' 表示完全退到后台
      if (nextAppState === 'background') {
        if (authStateRef.current === 'unlocked') {
          lock();
        }
      }
    });
    return () => subscription.remove();
  }, [lock]);

  // 实时同步（WS /api/v1/sync/ws）：联机且已解锁时保持连接，锁定/切单机即断开。
  // 与 web/miniprogram 同一契约：断开重连、重放离线队列、广播变更通知页面刷新。
  // 跨端配置/操作状态同步（单机模式仅本地缓存与生效，联机模式上传/拉取）。
  useEffect(() => {
    if (authState === 'unlocked') {
      void startClientStateSync();
      if (mode === 'online') void startSyncWs();
      return () => {
        stopSyncWs();
        stopClientStateSync();
      };
    }
    stopSyncWs();
    stopClientStateSync();
    return undefined;
  }, [authState, mode]);

  // 远端操作状态：其他端（或服务端管理台）打开/关闭笔记时同步本端导航
  useEffect(() => {
    if (authState !== 'unlocked') return undefined;
    return subscribeRemoteClientState((doc) => {
      if (!navigationRef.isReady()) return;
      const route = navigationRef.getCurrentRoute();
      const openId = typeof doc.state.openNoteId === 'string' ? doc.state.openNoteId : null;
      const editing = doc.state.editing === true;
      const currentNoteId =
        route?.name === 'NoteEdit'
          ? (route.params as { noteId?: string } | undefined)?.noteId
          : undefined;
      if (
        openId &&
        currentNoteId !== openId &&
        (route?.name === 'NotesList' || route?.name === 'NoteEdit')
      ) {
        navigationRef.navigate('NoteEdit', { noteId: openId, startInEdit: editing });
      } else if (!openId && route?.name === 'NoteEdit') {
        navigationRef.goBack();
      }
    });
  }, [authState]);

  // 模式状态加载完成后初始化鉴权（mode 变化时也重新探测）
  useEffect(() => {
    if (hydrated && modeInitialized) {
      let cancelled = false;
      // 5s 超时兜底：init() 若永不返回，强制切到 needs_unlock 让用户看到解锁界面
      const timeout = setTimeout(() => {
        if (!cancelled && useAuthStore.getState().authState === 'unknown') {
          useAuthStore.setState({ authState: 'needs_unlock' });
        }
      }, 5000);
      // 启动后回传上次会话积压的诊断（若有）；与 init 并行，互不阻塞
      void flushDiagnostics();
      void init().finally(() => {
        cancelled = true;
        clearTimeout(timeout);
      });
      return () => {
        cancelled = true;
        clearTimeout(timeout);
      };
    }
  }, [hydrated, modeInitialized, mode, init]);

  // 错误页状态下回到前台自动重探一次（真机审计：网络恢复后 app 不自愈，
  // 只能杀进程重来）。手动「重试」按钮走同一 init()。
  useEffect(() => {
    if (!initFailed) return;
    const subscription = AppState.addEventListener('change', (nextAppState) => {
      if (nextAppState === 'active') {
        void useAuthStore.getState().init();
      }
    });
    return () => subscription.remove();
  }, [initFailed]);

  const bgColor = colors.bg;
  const cardColor = colors.card;
  const fgColor = colors.fg;
  const borderColor = colors.border;

  // 1. 模式状态未加载完成：显示加载页
  if (!hydrated) {
    return (
      <SafeAreaProvider>
        <View
          style={{
            flex: 1,
            backgroundColor: bgColor,
            justifyContent: 'center',
            alignItems: 'center',
          }}
        >
          <ActivityIndicator size="large" color={colors.mint600} />
          <Text style={{ marginTop: 12, color: fgColor, fontSize: 14 }}>{t('app.loading')}</Text>
        </View>
      </SafeAreaProvider>
    );
  }

  // 2. 首次启动未选择模式：显示模式选择页
  if (!modeInitialized) {
    return (
      <SafeAreaProvider>
        <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={bgColor} />
        <NavigationContainer
          theme={{
            dark: isDark,
            colors: {
              primary: colors.mint600,
              background: bgColor,
              card: cardColor,
              text: fgColor,
              border: borderColor,
              notification: colors.mint500,
            },
          }}
        >
          <Stack.Navigator
            screenOptions={{
              headerStyle: { backgroundColor: cardColor },
              headerTitleStyle: { color: fgColor, fontWeight: '700' },
              headerTintColor: colors.mint600,
            }}
          >
            <Stack.Screen
              name="ModeSelect"
              component={ModeSelectScreen}
              options={{ title: t('app.mode_select_title'), headerBackVisible: false }}
            />
          </Stack.Navigator>
        </NavigationContainer>
      </SafeAreaProvider>
    );
  }

  // 3. 已选模式但鉴权状态未知：探测失败 → 错误页 + 重试；探测中 → 加载页
  if (authState === 'unknown') {
    if (initFailed) {
      return (
        <SafeAreaProvider>
          <View
            style={{
              flex: 1,
              backgroundColor: bgColor,
              justifyContent: 'center',
              alignItems: 'center',
              paddingHorizontal: spacing(32),
            }}
          >
            <Text style={{ color: fgColor, fontSize: 18, fontWeight: '700', textAlign: 'center' }}>
              {t('app.auth_check_failed')}
            </Text>
            <Text
              style={{
                marginTop: 10,
                color: colors.muted,
                fontSize: 14,
                textAlign: 'center',
                lineHeight: 21,
              }}
            >
              {t('app.auth_check_failed_hint')}
            </Text>
            <Pressable
              onPress={() => {
                void init();
              }}
              accessibilityRole="button"
              accessibilityLabel={t('common.retry')}
              // 按下去必须有反馈：此前这个按钮是静态样式，点下去界面毫无变化
              // （web 侧同一类问题在 §3.4 里被记为「hover 196 处 / active 4 处」）
              style={({ pressed }) => [
                {
                  marginTop: spacing(24),
                  paddingHorizontal: spacing(32),
                  paddingVertical: spacing(12),
                  borderRadius: 10,
                  backgroundColor: colors.accent,
                },
                pressed ? { opacity: 0.88, transform: [{ translateY: 1 }] } : null,
              ]}
            >
              <Text style={{ color: colors.onAccent, fontSize: 15, fontWeight: '600' }}>
                {t('common.retry')}
              </Text>
            </Pressable>
          </View>
        </SafeAreaProvider>
      );
    }
    return (
      <SafeAreaProvider>
        <View
          style={{
            flex: 1,
            backgroundColor: bgColor,
            justifyContent: 'center',
            alignItems: 'center',
          }}
        >
          <ActivityIndicator size="large" color={colors.mint600} />
          <Text style={{ marginTop: 12, color: fgColor, fontSize: 14 }}>
            {t('app.checking_auth')}
          </Text>
        </View>
      </SafeAreaProvider>
    );
  }

  // 4. 已解锁：显示主界面
  if (authState === 'unlocked') {
    return (
      <SafeAreaProvider>
        <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={bgColor} />
        <NavigationContainer
          ref={navigationRef}
          theme={{
            dark: isDark,
            colors: {
              primary: colors.mint600,
              background: bgColor,
              card: cardColor,
              text: fgColor,
              border: borderColor,
              notification: colors.mint500,
            },
          }}
        >
          <Stack.Navigator
            screenOptions={{
              headerStyle: { backgroundColor: cardColor },
              headerTitleStyle: { color: fgColor, fontWeight: '700' },
              headerTintColor: colors.mint600,
            }}
          >
            <Stack.Screen
              name="NotesList"
              component={GlassNotesList}
              options={{ title: t('app.name') }}
            />
            <Stack.Screen
              name="NoteEdit"
              component={GlassNoteEdit}
              options={{ title: t('app.editor_title') }}
            />
            <Stack.Screen
              name="Settings"
              component={GlassSettings}
              options={{ title: t('app.settings_title') }}
            />
            <Stack.Screen
              name="Folders"
              component={GlassFolders}
              options={{ title: t('app.folders_title') }}
            />
            <Stack.Screen
              name="Trash"
              component={GlassTrash}
              options={{ title: t('app.trash_title') }}
            />
            <Stack.Screen
              name="Shares"
              component={GlassShares}
              options={{ title: t('app.shares_title') }}
            />
          </Stack.Navigator>
        </NavigationContainer>
        {/* 同步冲突裁决（pendingConflicts 非空时弹出） */}
        <ConflictDialog />
        <ForceUpdateGate info={forceUpdate} onRetry={retryForceUpdate} />
      </SafeAreaProvider>
    );
  }

  // 5. 未解锁：根据模式显示对应鉴权流程
  return (
    <SafeAreaProvider>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={bgColor} />
      <NavigationContainer
        theme={{
          dark: isDark,
          colors: {
            primary: colors.mint600,
            background: bgColor,
            card: cardColor,
            text: fgColor,
            border: borderColor,
            notification: colors.mint500,
          },
        }}
      >
        <Stack.Navigator
          screenOptions={{
            headerStyle: { backgroundColor: cardColor },
            headerTitleStyle: { color: fgColor, fontWeight: '700' },
            headerTintColor: colors.mint600,
          }}
        >
          {mode === 'standalone' ? (
            <>
              {authState === 'uninitialized' && (
                <Stack.Screen
                  name="StandaloneSetup"
                  component={GlassStandaloneSetup}
                  options={{ title: t('app.setup_title'), headerBackVisible: false }}
                />
              )}
              {authState === 'needs_unlock' && (
                <>
                  <Stack.Screen
                    name="StandaloneUnlock"
                    component={StandaloneUnlockScreen}
                    options={{ title: t('app.name'), headerBackVisible: false }}
                  />
                  <Stack.Screen
                    name="StandaloneRecover"
                    component={GlassStandaloneRecover}
                    options={{ title: t('app.recover_title') }}
                  />
                </>
              )}
            </>
          ) : (
            <>
              {authState === 'uninitialized' && (
                <Stack.Screen
                  name="Setup"
                  component={GlassSetup}
                  options={{ title: t('app.setup_title'), headerBackVisible: false }}
                />
              )}
              {authState === 'needs_unlock' && (
                <Stack.Screen
                  name="Unlock"
                  component={UnlockScreen}
                  options={{ title: t('app.name'), headerBackVisible: false }}
                />
              )}
              <Stack.Screen
                name="OnlineRecover"
                component={GlassOnlineRecover}
                options={{ title: t('app.recover_title') }}
              />
            </>
          )}
        </Stack.Navigator>
      </NavigationContainer>
    </SafeAreaProvider>
  );
}
