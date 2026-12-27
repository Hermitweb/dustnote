/**
 * 首次创建主密码
 */

import React, { useState } from 'react';
import { View, TouchableOpacity, Alert, ScrollView, Image } from 'react-native';
import { createSheet } from '../lib/typography';
import { Text } from '../components/Text';
import { TextInput } from '../components/TextInput';
import Clipboard from '@react-native-clipboard/clipboard';
import logoImage from '../assets/logo.png';
import { useTranslation } from 'react-i18next';
import { errorText } from '../lib/error-text';
import { passwordLevel, PASSWORD_LEVEL_LABEL_KEYS } from '../lib/password-strength';
import { MIN_PASSWORD_LENGTH } from '@dustnote/shared';
import { useAuthStore } from '../state/auth';
import { useColors } from '../theme';
import { Icon } from '../components/Icon';

export function SetupScreen() {
  const colors = useColors();
  const styles = makeStyles(colors);
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const setup = useAuthStore((s) => s.setup);
  const confirmSetupComplete = useAuthStore((s) => s.confirmSetupComplete);

  const level = passwordLevel(password);
  const strength = { level, text: t(PASSWORD_LEVEL_LABEL_KEYS[level]) };

  const onSubmit = async () => {
    if (password.length < MIN_PASSWORD_LENGTH) {
      Alert.alert(t('common.error'), t('auth.too_weak'));
      return;
    }
    if (password !== confirm) {
      Alert.alert(t('common.error'), t('auth.mismatch'));
      return;
    }
    setSubmitting(true);
    try {
      const code = await setup(password);
      setRecoveryCode(code);
    } catch (err) {
      Alert.alert(t('auth.setup_failed'), errorText(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (recoveryCode) {
    return (
      <View style={styles.container}>
        <Icon name="key" size={40} color={colors.accent} />
        <Text style={styles.title}>{t('auth.recovery_save_title')}</Text>
        <Text style={styles.subtitle}>{t('auth.recovery_save_subtitle_online')}</Text>
        <View style={styles.codeBox}>
          <Text style={styles.codeText}>{recoveryCode}</Text>
        </View>
        <TouchableOpacity
          style={[
            styles.button,
            { backgroundColor: 'transparent', borderWidth: 1, borderColor: colors.border },
          ]}
          onPress={() => {
            // FLAG_SECURE 全局禁截屏（security.md §3.6），截图保存不可行——
            // 提供复制到剪贴板作为替代保存方式
            Clipboard.setString(recoveryCode);
            Alert.alert(t('common.copied'), t('auth.code_copied_detail'));
          }}
        >
          <Text style={[styles.buttonText, { color: colors.mint600 }]}>
            {t('auth.copy_code_btn')}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.button}
          onPress={() => {
            // setup 未设 authState='unlocked'，此处由用户确认后手动触发
            confirmSetupComplete();
          }}
        >
          <Text style={styles.buttonText}>{t('auth.recovery_save_btn')}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Image source={logoImage} style={styles.logo} />
      <Text style={styles.title}>{t('auth.online_setup_title')}</Text>
      <Text style={styles.subtitle}>{t('auth.online_setup_subtitle')}</Text>

      <TextInput
        style={styles.input}
        placeholder={t('auth.password_placeholder')}
        secureTextEntry
        value={password}
        onChangeText={setPassword}
      />
      <TextInput
        style={styles.input}
        placeholder={t('auth.confirm_password_placeholder')}
        secureTextEntry
        value={confirm}
        onChangeText={setConfirm}
      />

      <View style={styles.strengthBar}>
        {[0, 1, 2, 3, 4].map((i) => (
          <View
            key={i}
            style={[
              styles.strengthCell,
              { backgroundColor: i < strength.level ? colors.mint600 : colors.border },
            ]}
          />
        ))}
        <Text style={styles.strengthText}>{strength.text}</Text>
      </View>

      <TouchableOpacity
        style={[styles.button, submitting && { opacity: 0.5 }]}
        disabled={submitting}
        onPress={onSubmit}
      >
        <Text style={styles.buttonText}>
          {submitting ? t('auth.creating') : t('auth.next_btn')}
        </Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

function makeStyles(c: ReturnType<typeof useColors>) {
  return createSheet({
    container: {
      flexGrow: 1,
      padding: 24,
      justifyContent: 'center',
      backgroundColor: 'transparent',
    },
    logo: { width: 64, height: 64, alignSelf: 'center', marginBottom: 16 },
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
      lineHeight: 20,
    },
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
    strengthBar: { flexDirection: 'row', alignItems: 'center', marginBottom: 24 },
    strengthCell: { width: 36, height: 4, borderRadius: 2, marginRight: 4 },
    strengthText: { fontSize: 12, color: c.muted, marginLeft: 8 },
    button: { backgroundColor: c.mint600, borderRadius: 8, padding: 16, alignItems: 'center' },
    buttonText: { color: c.onAccent, fontSize: 16, fontWeight: '600' },
    codeBox: {
      backgroundColor: c.mint50,
      borderRadius: 8,
      padding: 24,
      marginVertical: 24,
      alignItems: 'center',
    },
    codeText: { fontSize: 32, fontWeight: '700', color: c.mint700, letterSpacing: 8 },
  });
}
