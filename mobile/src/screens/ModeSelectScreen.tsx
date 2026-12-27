/**
 * 模式选择页（v2.0.0 单机/联机双模式）
 *
 * 首次启动时显示，让用户选择使用模式：
 * - 单机模式（standalone）：无服务器，数据存储在本地（AsyncStorage）
 *   适合个人使用，数据不离开设备，隐私优先
 * - 联机模式（online）：连接服务器解锁全部功能（跨设备同步、在线分享等）
 *   需要部署 DustNote 服务端并填写服务器地址
 *
 * 选择完成后调用 useModeStore.initialize() 标记已初始化，
 * App.tsx 会自动根据 mode 路由到对应的鉴权页面。
 *
 * 后续可在设置中切换模式（含数据迁移）。
 */

import React, { useState } from 'react';
import { View, TouchableOpacity, Alert, ScrollView, ActivityIndicator, Image } from 'react-native';
import { createSheet } from '../lib/typography';
import { Text } from '../components/Text';
import { FTextInput } from '../components/FTextInput';
import logoImage from '../assets/logo.png';
import { useTranslation } from 'react-i18next';
import { useModeStore } from '../lib/mode-store';
import { useColors } from '../theme';
import { GlassScreen } from '../components/GlassScreen';
import { getDeviceId } from '../api';
import { ApiClient, type AppMode, type ClientChannel, type ClientPlatform } from '@dustnote/shared';
import { APP_VERSION } from '../lib/version';
import { isPrivateAddress } from '../lib/net-utils';
import { errorText } from '../lib/error-text';
import { Icon } from '../components/Icon';

export function ModeSelectScreen() {
  const colors = useColors();
  const { t } = useTranslation();
  const setMode = useModeStore((s) => s.setMode);
  const setServerUrl = useModeStore((s) => s.setServerUrl);
  const initialize = useModeStore((s) => s.initialize);

  const [selected, setSelected] = useState<AppMode | null>(null);
  // 回填已保存的联机地址：从设置/切换模式再次进入时无需重填
  const [serverUrl, setServerUrlInput] = useState(useModeStore.getState().serverUrl ?? '');
  const [testing, setTesting] = useState(false);

  const onSelectStandalone = () => {
    setSelected('standalone');
    setServerUrlInput('');
  };

  const onSelectOnline = () => {
    setSelected('online');
  };

  const onTestConnection = async () => {
    const trimmed = serverUrl.trim();
    if (!trimmed) {
      Alert.alert(t('common.hint'), t('mode_select.err_empty_server'));
      return;
    }
    if (!/^https?:\/\/.+/i.test(trimmed)) {
      Alert.alert(t('common.hint'), t('mode_select.err_url_format'));
      return;
    }
    // M16/F13：明文 HTTP 且非内网地址时提示——公网明文传输意味着主密码派生
    // 凭据与全部密文可被链路窃听。内网自托管是产品场景,仅提示不阻断。
    // 阻塞等待确认:非阻塞 Alert 会被紧随的「连接成功/失败」弹窗顶掉
    if (/^http:\/\//i.test(trimmed) && !isPrivateAddress(trimmed)) {
      const proceed = await new Promise<boolean>((resolve) => {
        Alert.alert(t('common.hint'), t('mode_select.warn_plain_http'), [
          { text: t('common.cancel'), style: 'cancel', onPress: () => resolve(false) },
          { text: t('common.confirm'), onPress: () => resolve(true) },
        ]);
      });
      if (!proceed) return;
    }
    setTesting(true);
    try {
      // 独立测试客户端：直接用输入的 URL，不经过 mode-store / resolveBaseUrl。
      // 旧实现「先 setServerUrl 再走 api 单例」依赖 resolveBaseUrl 读到的 mode，
      // 但首装时 mode 尚为 standalone → 请求打到写死的 localhost:3210 假失败
      // （真机实测）。该占位地址已删除，resolveBaseUrl 现在对 standalone 直接抛错。
      const deviceId = await getDeviceId();
      const client = new ApiClient({
        baseUrl: `${trimmed.replace(/\/+$/, '')}/api/v1`,
        clientVersion: APP_VERSION,
        platform: 'android' as ClientPlatform,
        channel: 'stable' as ClientChannel,
        deviceId,
      });
      // 使用 AbortController 添加 10s 超时
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      try {
        const r = await client.request<{ initialized: boolean }>('GET', '/auth/status', undefined, {
          signal: controller.signal,
        });
        clearTimeout(timer);
        Alert.alert(
          t('mode_select.connection_ok'),
          t('mode_select.connection_ok_detail', { yesno: r.initialized ? t('common.ok') : '—' })
        );
      } catch (err) {
        clearTimeout(timer);
        // error-text-scope: classifier  // 原始文案只用于 timeout/network 关键词归桶，
        // 展示一律走 t() 桶文案或 errorText
        const msg = (err as Error).message;
        if (msg?.includes('abort') || msg?.includes('timeout') || msg?.includes('AbortError')) {
          Alert.alert(t('mode_select.connection_failed'), t('mode_select.err_timeout'));
        } else if (msg?.includes('fetch') || msg?.includes('Network') || msg?.includes('network')) {
          // RN fetch 层失败：可能为地址错误、服务器不可达，或系统级按应用联网管控被禁
          Alert.alert(t('mode_select.connection_failed'), t('mode_select.err_unreachable'));
        } else {
          Alert.alert(t('mode_select.connection_failed'), errorText(err));
        }
      }
    } finally {
      setTesting(false);
    }
  };

  const onConfirm = () => {
    if (!selected) {
      Alert.alert(t('common.hint'), t('mode_select.err_no_mode'));
      return;
    }
    if (selected === 'online' && !serverUrl.trim()) {
      Alert.alert(t('common.hint'), t('mode_select.err_no_server'));
      return;
    }
    setMode(selected);
    if (selected === 'online') {
      setServerUrl(serverUrl.trim());
    } else {
      setServerUrl(null);
    }
    initialize();
    // App.tsx 会监听 modeStore.initialized 变化，自动路由到鉴权页
  };

  const styles = makeStyles(colors);

  return (
    <GlassScreen>
      <ScrollView contentContainerStyle={styles.container}>
        <Image source={logoImage} style={styles.logo} />
        <Text style={styles.title}>{t('mode_select.welcome')}</Text>
        <Text style={styles.subtitle}>{t('mode_select.subtitle')}</Text>

        {/* 单机模式卡片 */}
        <TouchableOpacity
          style={[styles.card, selected === 'standalone' && styles.cardActive]}
          onPress={onSelectStandalone}
        >
          <Icon name="device" size={32} color={colors.muted} />
          <Text style={styles.cardTitle}>{t('mode_select.standalone_title')}</Text>
          <Text style={styles.cardDesc}>{t('mode_select.standalone_desc')}</Text>
          <Text style={styles.cardFeatures}>{t('mode_select.standalone_features')}</Text>
        </TouchableOpacity>

        {/* 联机模式卡片 */}
        <TouchableOpacity
          style={[styles.card, selected === 'online' && styles.cardActive]}
          onPress={onSelectOnline}
        >
          <Icon name="language" size={32} color={colors.muted} />
          <Text style={styles.cardTitle}>{t('mode_select.online_title')}</Text>
          <Text style={styles.cardDesc}>{t('mode_select.online_desc')}</Text>
          <Text style={styles.cardFeatures}>{t('mode_select.online_features')}</Text>
        </TouchableOpacity>

        {/* 联机模式：服务器地址输入 */}
        {selected === 'online' && (
          <View style={styles.serverSection}>
            <Text style={styles.serverLabel}>{t('mode_select.server_url')}</Text>
            <FTextInput
              style={styles.serverInput}
              placeholder={t('mode_select.server_url_placeholder')}
              value={serverUrl}
              onChangeText={setServerUrlInput}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              placeholderTextColor={colors.muted}
            />
            <TouchableOpacity
              style={[styles.testButton, testing && { opacity: 0.5 }]}
              disabled={testing}
              onPress={onTestConnection}
            >
              {testing ? (
                <ActivityIndicator size="small" color={colors.mint600} />
              ) : (
                <Text style={styles.testButtonText}>{t('mode_select.test_connection')}</Text>
              )}
            </TouchableOpacity>
          </View>
        )}

        <TouchableOpacity
          style={[styles.confirmButton, !selected && { opacity: 0.5 }]}
          disabled={!selected}
          onPress={onConfirm}
        >
          <Text style={styles.confirmButtonText}>
            {selected === 'online' ? t('mode_select.confirm') : t('mode_select.confirm_standalone')}
          </Text>
        </TouchableOpacity>
      </ScrollView>
    </GlassScreen>
  );
}

function makeStyles(c: ReturnType<typeof useColors>) {
  return createSheet({
    container: {
      flexGrow: 1,
      padding: 24,
      backgroundColor: 'transparent',
    },
    logo: { width: 56, height: 56, alignSelf: 'center', marginTop: 32, marginBottom: 12 },
    title: {
      fontSize: 24,
      fontWeight: '700',
      textAlign: 'center',
      color: c.fg,
      marginBottom: 8,
    },
    subtitle: {
      fontSize: 14,
      color: c.muted,
      textAlign: 'center',
      marginBottom: 24,
    },
    card: {
      backgroundColor: c.card,
      borderColor: c.border,
      borderWidth: 1,
      borderRadius: 12,
      padding: 16,
      marginBottom: 12,
    },
    cardActive: {
      borderColor: c.mint600,
      borderWidth: 2,
      backgroundColor: c.mint50,
    },
    cardTitle: {
      fontSize: 18,
      fontWeight: '700',
      color: c.fg,
      marginBottom: 4,
    },
    cardDesc: {
      fontSize: 13,
      color: c.muted,
      lineHeight: 18,
      marginBottom: 8,
    },
    cardFeatures: {
      fontSize: 12,
      color: c.mint700,
      fontWeight: '500',
    },
    serverSection: {
      marginBottom: 16,
    },
    serverLabel: {
      fontSize: 13,
      fontWeight: '600',
      color: c.fg,
      marginBottom: 6,
    },
    serverInput: {
      backgroundColor: c.card,
      borderColor: c.border,
      borderWidth: 1,
      borderRadius: 8,
      padding: 12,
      fontSize: 15,
      color: c.fg,
      marginBottom: 8,
    },
    testButton: {
      padding: 10,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: c.mint600,
      alignItems: 'center',
    },
    testButtonText: {
      color: c.mint600,
      fontSize: 13,
      fontWeight: '600',
    },
    confirmButton: {
      backgroundColor: c.mint600,
      borderRadius: 8,
      padding: 16,
      alignItems: 'center',
      marginTop: 16,
    },
    confirmButtonText: {
      color: c.onAccent,
      fontSize: 16,
      fontWeight: '600',
    },
  });
}
