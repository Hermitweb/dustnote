/**
 * 小程序解锁页：输入主密码解锁
 * 接入 E2EE：调用 store.unlock 完成密码校验 + masterKey 重新派生
 */
import React, { useEffect, useState } from 'react';
import { View, Text, Image } from '@tarojs/components';
import { FInput } from '../../components/FInput';
import logoUrl from '../../assets/logo.png';
import Taro from '@tarojs/taro';
import { ThemeVars, useThemeDarkClass } from '../../components/ThemeVars';
import { useAuthStore } from '../../state/auth';
import { apiErrorCode, LEGACY_TOTP_MESSAGE } from '@dustnote/shared';
import { t, useLanguage } from '../../lib/i18n';
import { errorText } from '../../lib/error-text';
import { isBiometricEnabled, isBiometricSupported, promptBiometric } from '../../lib/biometric';

export default function Unlock() {
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [showTotp, setShowTotp] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [bioReady, setBioReady] = useState(false);
  const [bioEntering, setBioEntering] = useState(false);
  const unlock = useAuthStore((s) => s.unlock);
  const unlockWithBiometric = useAuthStore((s) => s.unlockWithBiometric);
  const lang = useLanguage();

  // 语言切换后同步原生导航栏标题
  useEffect(() => {
    Taro.setNavigationBarTitle({ title: t('app.name') });
  }, [lang]);

  // 指纹解锁入口：设备支持且用户已启用（缓存存在校验在验证通过后进行）
  useEffect(() => {
    void (async () => {
      setBioReady((await isBiometricSupported()) && isBiometricEnabled());
    })();
  }, []);

  const onBiometric = async () => {
    if (bioEntering) return;
    const ok = await promptBiometric();
    if (!ok) return;
    // 验证通过立即给反馈并跳转，恢复动作在导航后完成
    setBioEntering(true);
    const restored = await unlockWithBiometric();
    if (restored) {
      Taro.reLaunch({ url: '/pages/index/index' });
    } else {
      setBioEntering(false);
      Taro.showToast({ title: t('unlock.bio_fallback'), icon: 'none' });
    }
  };

  const onUnlock = async () => {
    if (!password) {
      Taro.showToast({ title: t('common.pwd_empty'), icon: 'none' });
      return;
    }
    setSubmitting(true);
    try {
      await unlock(password, showTotp ? totpCode : undefined);
      Taro.reLaunch({ url: '/pages/index/index' });
    } catch (err) {
      // error-text-scope: classifier  // 原始文案仅用于「两步验证码」老服务端兜底判定，展示走 errorText
      const msg = err instanceof Error ? err.message : t('common.unlock_failed');
      // 技术债清理：改用服务端错误码判定（此前硬匹配 'totp_required'/中文文案,
      // 服务端改文案即静默失效）；未知码回退文案匹配以兼容老服务端
      if (apiErrorCode(err) === 'totp_required' || msg.includes(LEGACY_TOTP_MESSAGE)) {
        setShowTotp(true);
        Taro.showToast({ title: t('unlock.err_totp'), icon: 'none' });
      } else {
        Taro.showToast({ title: errorText(err), icon: 'none' });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const darkClass = useThemeDarkClass();
  return (
    <>
      <ThemeVars />
      <View className={`hero ${darkClass}`}>
        <Image src={logoUrl} className="hero-logo" style={{ width: '64px', height: '64px' }} />
        <Text className="hero-title text-mint">{t('app.name')}</Text>
        <Text className="hero-subtitle mb-l">{t('unlock.subtitle')}</Text>

        <FInput
          className="input"
          password
          placeholder={t('common.master_password')}
          value={password}
          onInput={(e) => setPassword((e.detail as { value: string }).value)}
        />

        {showTotp && (
          <FInput
            className="input"
            placeholder={t('unlock.totp_placeholder')}
            type="number"
            maxlength={6}
            value={totpCode}
            onInput={(e) => setTotpCode((e.detail as { value: string }).value)}
          />
        )}

        <View
          className="btn btn-block"
          onClick={onUnlock}
          style={{ opacity: submitting ? 0.5 : 1 }}
        >
          {submitting ? t('common.unlocking') : t('common.unlock')}
        </View>

        {bioReady && !submitting && (
          <View
            className="btn btn-ghost btn-block mt-s"
            style={{ opacity: bioEntering ? 0.5 : 1 }}
            onClick={() => void onBiometric()}
          >
            {bioEntering ? t('common.unlocking') : t('unlock.biometric_btn')}
          </View>
        )}

        <View
          className="hint-mint mt-l"
          onClick={() => Taro.navigateTo({ url: '/pages/setup/index' })}
        >
          {t('unlock.create_hint')}
        </View>

        {/* 忘记密码：恢复码找回（对齐安卓端入口） */}
        <View
          className="hint-mint"
          onClick={() => Taro.navigateTo({ url: '/pages/online-recover/index' })}
        >
          {t('recover.forgot')}
        </View>
      </View>
    </>
  );
}
