/**
 * 分享选项弹窗：可选访问密码 + 有效期（1天/7天/30天/永久）
 */
import React, { useEffect, useState } from 'react';
import { Modal, ScrollView, TouchableOpacity, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Text } from './Text';
import { FTextInput } from './FTextInput';
import { Icon } from './Icon';
import { useColors } from '../theme';
import { createSheet } from '../lib/typography';
import type { CreateShareOptions } from '../lib/share';

const EXPIRY_OPTIONS: { key: string; seconds: number }[] = [
  { key: 'share.expiry_1d', seconds: 86400 },
  { key: 'share.expiry_7d', seconds: 86400 * 7 },
  { key: 'share.expiry_30d', seconds: 86400 * 30 },
  { key: 'share.expiry_never', seconds: 0 },
];

export function ShareOptionsModal({
  visible,
  busy,
  onClose,
  onConfirm,
}: {
  visible: boolean;
  busy: boolean;
  onClose: () => void;
  onConfirm: (opts: CreateShareOptions) => void;
}) {
  const { t } = useTranslation();
  const colors = useColors();
  const styles = makeStyles(colors);
  const [password, setPassword] = useState('');
  const [expiresIn, setExpiresIn] = useState(0);

  useEffect(() => {
    if (visible) {
      setPassword('');
      setExpiresIn(0);
    }
  }, [visible]);

  const trimmed = password.trim();
  const invalid = trimmed.length > 0 && (trimmed.length < 4 || trimmed.length > 64);

  const confirm = () => {
    if (invalid || busy) return;
    onConfirm({
      ...(trimmed ? { password: trimmed } : {}),
      ...(expiresIn > 0 ? { expiresIn } : {}),
    });
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <TouchableOpacity style={styles.mask} activeOpacity={1} onPress={onClose}>
        <View style={styles.card}>
          <View style={styles.header}>
            <Text style={styles.title}>{t('share.options_title')}</Text>
            <TouchableOpacity onPress={onClose}>
              <Icon name="close" size={18} color={colors.muted} />
            </TouchableOpacity>
          </View>
          <Text style={styles.label}>{t('share.password_label')}</Text>
          <FTextInput
            style={styles.input}
            value={password}
            onChangeText={setPassword}
            placeholder={t('share.password_placeholder')}
            placeholderTextColor={colors.muted}
            secureTextEntry
            autoCapitalize="none"
          />
          {invalid ? <Text style={styles.error}>{t('share.password_invalid')}</Text> : null}
          <Text style={styles.label}>{t('share.expiry_label')}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chips}>
            {EXPIRY_OPTIONS.map((o) => {
              const active = expiresIn === o.seconds;
              return (
                <TouchableOpacity
                  key={o.key}
                  style={[styles.chip, active && styles.chipActive]}
                  onPress={() => setExpiresIn(o.seconds)}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>{t(o.key)}</Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
          <View style={styles.actions}>
            <TouchableOpacity style={styles.btn} onPress={onClose} disabled={busy}>
              <Text style={styles.btnCancel}>{t('common.cancel')}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.btn, styles.btnPrimary, (invalid || busy) && { opacity: 0.5 }]}
              onPress={confirm}
              disabled={invalid || busy}
            >
              <Text style={styles.btnPrimaryText}>
                {busy ? t('share.processing') : t('share.share_btn')}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </TouchableOpacity>
    </Modal>
  );
}

function makeStyles(c: ReturnType<typeof useColors>) {
  return createSheet({
    mask: {
      flex: 1,
      backgroundColor: c.scrim,
      justifyContent: 'center',
      padding: 24,
    },
    card: { backgroundColor: c.card, borderRadius: 14, padding: 16, gap: 10 },
    header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    title: { fontSize: 16, fontWeight: '600', color: c.fg },
    label: { fontSize: 12, color: c.muted },
    input: {
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: 15,
      color: c.fg,
      backgroundColor: c.bg,
    },
    error: { fontSize: 12, color: c.danger },
    chips: { flexGrow: 0 },
    chip: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: c.border,
      marginRight: 8,
    },
    chipActive: { backgroundColor: c.mint600, borderColor: c.mint600 },
    chipText: { fontSize: 13, color: c.fg },
    chipTextActive: { color: c.onAccent },
    actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 4 },
    btn: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8 },
    btnCancel: { fontSize: 14, color: c.muted },
    btnPrimary: { backgroundColor: c.mint600 },
    btnPrimaryText: { fontSize: 14, color: c.onAccent, fontWeight: '600' },
  });
}
