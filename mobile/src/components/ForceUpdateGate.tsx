/**
 * 强制升级阻断页：覆盖整个应用，不提供「稍后」。
 */
import React from 'react';
import { Linking, Modal, TouchableOpacity, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Text } from './Text';
import { Icon } from './Icon';
import { useColors } from '../theme';
import { createSheet } from '../lib/typography';
import type { ForceUpdateInfo } from '../lib/force-update';
import { APP_VERSION } from '../lib/version';

export function ForceUpdateGate({
  info,
  onRetry,
}: {
  info: ForceUpdateInfo | null;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const colors = useColors();
  const styles = makeStyles(colors);
  if (!info) return null;

  const openUrl = () => {
    if (info.updateUrl) void Linking.openURL(info.updateUrl).catch(() => undefined);
  };

  return (
    <Modal visible transparent={false} animationType="fade" onRequestClose={() => undefined}>
      <View style={styles.container}>
        <Icon name="warning" size={56} color={colors.danger} />
        <Text style={styles.title}>{t('settings.force_title')}</Text>
        <Text style={styles.message}>
          {info.message || t('settings.update_force_detail', { message: '' })}
        </Text>
        {info.version ? (
          <Text style={styles.version}>
            {t('settings.force_version', { version: info.version })}
          </Text>
        ) : null}
        <Text style={styles.current}>{t('settings.force_current', { version: APP_VERSION })}</Text>
        <TouchableOpacity
          style={styles.primaryBtn}
          onPress={info.updateUrl ? openUrl : onRetry}
          accessibilityRole="button"
        >
          <Text style={styles.primaryText}>
            {info.updateUrl ? t('settings.update_download') : t('common.retry')}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.secondaryBtn} onPress={onRetry} accessibilityRole="button">
          <Text style={styles.secondaryText}>{t('common.retry')}</Text>
        </TouchableOpacity>
      </View>
    </Modal>
  );
}

function makeStyles(c: ReturnType<typeof useColors>) {
  return createSheet({
    container: {
      flex: 1,
      backgroundColor: c.bg,
      justifyContent: 'center',
      alignItems: 'center',
      padding: 32,
      gap: 12,
    },
    title: { fontSize: 20, fontWeight: '700', color: c.fg, textAlign: 'center' },
    message: { fontSize: 14, color: c.muted, textAlign: 'center', lineHeight: 21 },
    version: { fontSize: 13, color: c.fg },
    current: { fontSize: 12, color: c.muted },
    primaryBtn: {
      marginTop: 12,
      backgroundColor: c.mint600,
      paddingHorizontal: 32,
      paddingVertical: 12,
      borderRadius: 10,
      minWidth: 180,
      alignItems: 'center',
    },
    primaryText: { color: c.onAccent, fontSize: 15, fontWeight: '600' },
    secondaryBtn: { paddingHorizontal: 24, paddingVertical: 8 },
    secondaryText: { color: c.muted, fontSize: 14 },
  });
}
