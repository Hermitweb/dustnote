/**
 * 解锁页
 *
 * 支持两种解锁方式：
 * - 主密码解锁：调用 /auth/unlock，派生 masterKey
 * - 生物识别解锁：通过 simplePrompt 验证指纹 / 面容后，从 keychain 读取缓存的
 *   masterKey 直接进入已解锁状态
 */

import React, { useState } from 'react';
import { View, TouchableOpacity, Alert, Image } from 'react-native';
import { createSheet } from '../lib/typography';
import { Text } from '../components/Text';
import { FTextInput } from '../components/FTextInput';
import logoImage from '../assets/logo.png';
import { useTranslation } from 'react-i18next';
import { errorText } from '../lib/error-text';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../App';
import ReactNativeBiometrics from 'react-native-biometrics';
import { useAuthStore } from '../state/auth';
import { apiErrorCode, LEGACY_TOTP_MESSAGE } from '@dustnote/shared';
import { useColors } from '../theme';
import { GlassScreen } from '../components/GlassScreen';
import { GlassSurface } from '../components/GlassSurface';

const rnb = new ReactNativeBiometrics();

export function UnlockScreen() {
  const colors = useColors();
  const { t } = useTranslation();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // 指纹通过后立即切「解锁中…」态（对齐 mp 44b4a88）：消除验证通过后
  // 无反馈的停留观感，同时防重复点击
  const [bioBusy, setBioBusy] = useState(false);
  const [showTotp, setShowTotp] = useState(false);
  const unlock = useAuthStore((s) => s.unlock);
  const unlockWithBiometric = useAuthStore((s) => s.unlockWithBiometric);
  const hasBiometricCache = useAuthStore((s) => s.hasBiometricCache);

  const onUnlock = async () => {
    // 空密码不提交，避免浪费服务端失败计数配额（连续错误会触发账号锁定）
    if (!password.trim()) {
      Alert.alert(t('common.hint'), t('auth.password_required'));
      return;
    }
    setSubmitting(true);
    try {
      await unlock(password, showTotp ? totpCode : undefined);
    } catch (err) {
      // error-text-scope: classifier  // 原始文案仅用于「两步验证码」老服务端兜底判定，
      // 展示走 errorText（见下方弹窗）
      const msg = (err as Error).message;
      // 技术债清理：改用服务端错误码判定（此前字符串硬匹配 'totp_required'
      // 或中文文案——服务端改文案即静默失效）；未知码仍回退文案匹配以兼容
      // 老服务端
      const code = apiErrorCode(err);
      // Bug 修（解锁失败提示"目标不存在或已被删除"）：
      // unlock 的 404 与 *_not_found 桶几乎全部来自——`/auth/status`（auth.ts
      // L372 未包 try）或 `/auth/unlock` 打到了 Express 兜底 404（server/src/app.ts
      // L341 `{error:'not_found'}` 无 message），错误码经 errorReason 中文分支
      // `raw || translate(bucket)` 塌到 "目标不存在或已被删除"，把「路由打错了/
      // serverUrl 指错/反代没转发」伪装成「资源不存在」。真·账号被删的合法情形
      // 走 `user_not_found` + 服务端 message，raw 非空、errorText 会带文案出来。
      const status = (err as { err?: { status?: number } })?.err?.status;
      const isNotFoundish =
        code === 'not_found' ||
        code === 'user_not_found' ||
        code === 'device_not_found' ||
        code === 'version_not_found' ||
        status === 404;
      if (code === 'totp_required' || msg.includes(LEGACY_TOTP_MESSAGE)) {
        setShowTotp(true);
        Alert.alert(t('auth.totp_required_title'), t('auth.totp_required_detail'));
      } else if (isNotFoundish) {
        // 404 或 *_not_found：几乎必然是路由/服务器配置问题（serverUrl 指错、
        // 反代没转发到 /auth/*），不是"资源不存在"。真被删的 user_not_found 服务端
        // 会带 message，raw 非空时仍走 errorText 保留服务端原文；这里统一提示服务不可达
        Alert.alert(t('auth.unlock_failed'), t('errors.server_unreachable'));
      } else {
        // 弹窗走 errorText：无码网络错误归 server_unreachable 桶，
        // 不再把 AbortError/Network request failed 英文原文直出（真机审计 2026-09-24）
        Alert.alert(t('auth.unlock_failed'), errorText(err));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const onBiometric = async () => {
    if (bioBusy) return;
    setBioBusy(true);
    try {
      const { available } = await rnb.isSensorAvailable();
      if (!available) {
        Alert.alert(t('common.hint'), t('auth.unlock_biometric_unavailable'));
        return;
      }
      // 先用 simplePrompt 让用户确认指纹 / 面容
      const { success } = await rnb.simplePrompt({
        promptMessage: t('auth.unlock_biometric_prompt'),
      });
      if (!success) return;
      // 生物识别通过：从 keychain 读取缓存的 masterKey
      const ok = await unlockWithBiometric();
      if (!ok) {
        Alert.alert(t('common.hint'), t('auth.unlock_biometric_no_cache'));
      }
    } catch (err) {
      Alert.alert(t('auth.unlock_failed'), errorText(err));
    } finally {
      setBioBusy(false);
    }
  };

  const styles = makeStyles(colors);

  return (
    <GlassScreen>
      <View style={styles.container}>
        <GlassSurface style={styles.card}>
          <Image source={logoImage} style={styles.logo} />
          <Text style={styles.title}>{t('auth.unlock_title')}</Text>
          <Text style={styles.subtitle}>{t('auth.unlock_subtitle')}</Text>

          <FTextInput
            style={styles.input}
            placeholder={t('auth.unlock_password')}
            secureTextEntry
            value={password}
            onChangeText={setPassword}
            autoFocus
            onSubmitEditing={onUnlock}
            placeholderTextColor={colors.muted}
            accessibilityLabel={t('auth.unlock_password')}
            accessibilityRole="text"
          />

          {showTotp && (
            <FTextInput
              style={styles.input}
              placeholder={t('auth.totp_code_placeholder')}
              keyboardType="number-pad"
              maxLength={6}
              value={totpCode}
              onChangeText={setTotpCode}
              onSubmitEditing={onUnlock}
              placeholderTextColor={colors.muted}
            />
          )}

          <TouchableOpacity
            style={[styles.button, submitting && { opacity: 0.5 }]}
            disabled={submitting}
            onPress={onUnlock}
          >
            <Text style={styles.buttonText}>
              {submitting ? t('auth.unlocking_short') : t('auth.unlock_btn')}
            </Text>
          </TouchableOpacity>

          {hasBiometricCache && (
            <TouchableOpacity
              style={[styles.bioButton, bioBusy && { opacity: 0.5 }]}
              disabled={bioBusy}
              onPress={onBiometric}
            >
              <Text style={styles.bioButtonText}>
                {bioBusy ? t('auth.unlocking_short') : t('auth.unlock_biometric')}
              </Text>
            </TouchableOpacity>
          )}

          {/* 忘记密码：用恢复码找回 */}
          <TouchableOpacity
            style={styles.recoverButton}
            onPress={() => navigation.navigate('OnlineRecover')}
          >
            <Text style={styles.recoverButtonText}>{t('auth.recover_forgot')}</Text>
          </TouchableOpacity>

          {/* 加密引擎诊断小字已按产品决策移除（v2.5.23 完成历史使命：
          定位到 Argon2id 账号纯 JS 182s 的根因）；__QCRYPTO_STATUS /
          __LAST_KDF 埋点保留供调试读取 */}
        </GlassSurface>
      </View>
    </GlassScreen>
  );
}

// 根据当前颜色生成样式；仅在 isDark 变化时重新创建
function makeStyles(c: ReturnType<typeof useColors>) {
  return createSheet({
    container: { flex: 1, padding: 24, justifyContent: 'center' },
    card: {
      borderRadius: 20,
      padding: 24,
      overflow: 'hidden',
      borderWidth: 1,
      borderColor: c.border,
      shadowColor: '#0F172A',
      shadowOpacity: 0.12,
      shadowRadius: 24,
      shadowOffset: { width: 0, height: 10 },
      elevation: 6,
    },
    logo: { width: 64, height: 64, alignSelf: 'center', marginBottom: 16 },
    title: {
      fontSize: 28,
      fontWeight: '700',
      textAlign: 'center',
      color: c.mint700,
      marginBottom: 8,
    },
    subtitle: { fontSize: 14, color: c.muted, textAlign: 'center', marginBottom: 24 },
    input: {
      backgroundColor: c.card,
      borderColor: c.border,
      borderWidth: 1,
      borderRadius: 8,
      padding: 14,
      fontSize: 16,
      marginBottom: 12,
      color: c.fg,
    },
    button: {
      backgroundColor: c.mint600,
      borderRadius: 8,
      padding: 16,
      alignItems: 'center',
      marginTop: 8,
    },
    buttonText: { color: c.onAccent, fontSize: 16, fontWeight: '600' },
    bioButton: { marginTop: 16, padding: 12, alignItems: 'center' },
    bioButtonText: { color: c.mint600, fontSize: 14 },
    recoverButton: { marginTop: 8, padding: 12, alignItems: 'center' },
    recoverButtonText: { color: c.muted, fontSize: 13, textDecorationLine: 'underline' },
  });
}
