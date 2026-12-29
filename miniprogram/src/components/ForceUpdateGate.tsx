/**
 * 小程序强制升级阻断页：覆盖整个应用，不提供「稍后」。
 */
import React from 'react';
import { View, Text } from '@tarojs/components';
import Taro from '@tarojs/taro';
import { t } from '../lib/i18n';
import { APP_VERSION } from '../state/auth';
import type { ForceUpdateInfo } from '../lib/force-update';

export default function ForceUpdateGate({
  info,
  onRetry,
}: {
  info: ForceUpdateInfo;
  onRetry: () => void;
}) {
  const copyUrl = () => {
    if (!info.updateUrl) return;
    Taro.setClipboardData({ data: info.updateUrl }).catch(() => undefined);
  };
  return (
    <View
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 9999,
        background: 'var(--bg)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '48rpx',
        textAlign: 'center',
        gap: '24rpx',
      }}
    >
      <Text style={{ fontSize: '40rpx', fontWeight: 700, color: 'var(--fg)' }}>
        {t('settings.force_title')}
      </Text>
      <Text style={{ fontSize: '28rpx', color: 'var(--fg-muted)', lineHeight: 1.6 }}>
        {info.message || t('settings.force_default')}
      </Text>
      {info.version ? (
        <Text style={{ fontSize: '26rpx', color: 'var(--fg)' }}>
          {t('settings.force_version', { version: info.version })}
        </Text>
      ) : null}
      <Text style={{ fontSize: '24rpx', color: 'var(--fg-faint)' }}>
        {t('settings.force_current', { version: APP_VERSION })}
      </Text>
      {info.updateUrl ? (
        <View className="btn" style={{ marginTop: '24rpx', minWidth: '320rpx' }} onClick={copyUrl}>
          <Text>{t('settings.force_copy_url')}</Text>
        </View>
      ) : null}
      <View className="btn btn-ghost" style={{ minWidth: '240rpx' }} onClick={onRetry}>
        <Text>{t('common.retry')}</Text>
      </View>
    </View>
  );
}
