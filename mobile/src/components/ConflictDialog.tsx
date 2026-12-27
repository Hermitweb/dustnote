/**
 * 冲突裁决弹窗（架构改进 #3 的 mobile 端 UI）
 *
 * 订阅 useConflictStore.pendingConflicts；有未裁决冲突时弹出（一次展示一条，
 * 裁决后自动推进到下一条）。每个冲突字段展示「我的版本 / 服务器版本」diff，
 * 提供四种选择：保留我的 / 保留服务器 / 合并 / 忽略。
 */

import React, { useState } from 'react';
import { Modal, View, ScrollView, TouchableOpacity } from 'react-native';
import { createSheet } from '../lib/typography';
import { Text } from './Text';
import { useTranslation } from 'react-i18next';
import { useColors } from '../theme';
import { useConflictStore, type PendingConflict } from '../state/conflict-store';

const FIELD_LABEL_KEY: Record<string, string> = {
  title: 'conflict.field_title',
  content: 'conflict.field_content',
  tags: 'conflict.field_tags',
  isPinned: 'conflict.field_isPinned',
  isFavorite: 'conflict.field_isFavorite',
  folderId: 'conflict.field_folderId',
  deletedAt: 'conflict.field_deletedAt',
};

type Translate = (key: string) => string;

function formatValue(field: string, value: unknown, t: Translate): string {
  if (value === null || value === undefined) return t('conflict.none_value');
  if (field === 'tags') {
    const arr = Array.isArray(value) ? (value as string[]) : [];
    const s = arr.join(t('conflict.list_separator'));
    return s.length > 120 ? `${s.slice(0, 120)}…` : s || t('conflict.none_value');
  }
  if (field === 'isPinned' || field === 'isFavorite') {
    return value ? t('conflict.value_yes') : t('conflict.value_no');
  }
  if (field === 'deletedAt') {
    return value ? t('conflict.deleted') : t('conflict.not_deleted');
  }
  const s = String(value);
  return s.length > 200 ? `${s.slice(0, 200)}…` : s || t('conflict.none_value');
}

export function ConflictDialog(): React.JSX.Element {
  const { t } = useTranslation();
  const colors = useColors();
  const pendingConflicts = useConflictStore((s) => s.pendingConflicts);
  const resolveConflictChoice = useConflictStore((s) => s.resolveConflictChoice);
  const dismissConflict = useConflictStore((s) => s.dismissConflict);
  const [resolving, setResolving] = useState<'local' | 'server' | 'merged' | null>(null);

  const current: PendingConflict | undefined = pendingConflicts[0];
  const visible = !!current;

  const onChoose = async (choice: 'local' | 'server' | 'merged'): Promise<void> => {
    if (!current) return;
    setResolving(choice);
    try {
      await resolveConflictChoice(current.noteId, choice);
    } catch {
      setResolving(null);
    }
  };

  const onDismiss = (): void => {
    if (!current) return;
    dismissConflict(current.noteId);
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onDismiss}>
      <View style={[styles.overlay, { backgroundColor: colors.scrim }]}>
        <View style={[styles.card, { backgroundColor: colors.card }]}>
          <Text style={[styles.title, { color: colors.fg }]}>{t('conflict.title')}</Text>
          <Text style={[styles.subtitle, { color: colors.muted }]}>{t('conflict.subtitle')}</Text>

          {current && (
            <ScrollView style={styles.scroll} nestedScrollEnabled>
              <Text style={[styles.noteTitle, { color: colors.fg }]}>{current.title}</Text>
              {current.conflicts.map((c, i) => (
                <View
                  key={i}
                  style={[
                    styles.conflictBox,
                    { backgroundColor: colors.bg, borderColor: colors.border },
                  ]}
                >
                  <Text style={[styles.fieldLabel, { color: colors.fg }]}>
                    {t(FIELD_LABEL_KEY[c.field] ?? c.field)}
                  </Text>
                  <Text style={[styles.sideLabel, { color: colors.muted }]}>
                    {t('conflict.my_version')}
                  </Text>
                  <Text style={[styles.sideValue, { color: colors.fg }]}>
                    {formatValue(c.field, c.localValue, t)}
                  </Text>
                  <Text style={[styles.sideLabel, { color: colors.muted }]}>
                    {t('conflict.server_version')}
                  </Text>
                  <Text style={[styles.sideValue, { color: colors.fg }]}>
                    {formatValue(c.field, c.serverValue, t)}
                  </Text>
                </View>
              ))}
            </ScrollView>
          )}

          <View style={styles.actions}>
            <TouchableOpacity
              disabled={!!resolving}
              onPress={() => void onChoose('local')}
              style={[styles.btn, { backgroundColor: colors.mint600 }]}
            >
              <Text style={[styles.btnText, { color: colors.onAccent }]}>
                {resolving === 'local' ? t('conflict.resolving') : t('conflict.use_local')}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              disabled={!!resolving}
              onPress={() => void onChoose('server')}
              style={[styles.btn, { backgroundColor: colors.border }]}
            >
              <Text style={[styles.btnText, { color: colors.fg }]}>
                {resolving === 'server' ? t('conflict.resolving') : t('conflict.use_server')}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              disabled={!!resolving}
              onPress={() => void onChoose('merged')}
              style={[styles.btn, { backgroundColor: colors.mint600 }]}
            >
              <Text style={[styles.btnText, { color: colors.onAccent }]}>
                {resolving === 'merged'
                  ? t('conflict.resolving')
                  : `${t('conflict.use_merged')} · ${t('conflict.merged_hint')}`}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              disabled={!!resolving}
              onPress={onDismiss}
              style={[styles.btn, { backgroundColor: 'transparent' }]}
            >
              <Text style={[styles.btnText, { color: colors.muted }]}>{t('conflict.dismiss')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = createSheet({
  overlay: {
    flex: 1,
    justifyContent: 'center',
    padding: 16,
  },
  card: {
    borderRadius: 12,
    padding: 16,
    maxHeight: '85%',
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 4,
  },
  subtitle: {
    fontSize: 13,
    marginBottom: 12,
  },
  scroll: {
    maxHeight: 300,
  },
  noteTitle: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 8,
  },
  conflictBox: {
    marginBottom: 12,
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 6,
  },
  sideLabel: {
    fontSize: 12,
    marginTop: 4,
  },
  sideValue: {
    fontSize: 13,
    marginBottom: 2,
  },
  actions: {
    marginTop: 12,
  },
  btn: {
    borderRadius: 8,
    paddingVertical: 11,
    alignItems: 'center',
    marginBottom: 8,
  },
  btnText: {
    fontSize: 14,
    fontWeight: '600',
  },
});
