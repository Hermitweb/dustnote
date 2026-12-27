/**
 * 移动端斜杠命令菜单
 */

import React from 'react';
import { TouchableOpacity, FlatList, StyleSheet, Animated } from 'react-native';
import { createSheet } from '../lib/typography';
import { Text } from './Text';
import type { SlashCommand } from '../lib/slash-commands';
import { slashLabel } from '../lib/slash-commands';
import type { ThemeColors } from '../theme';
import { IconOrText } from './Icon';
import { COMPACT_LIST_PERF } from '../lib/list-perf';
import { useFadeIn } from '../lib/motion';

interface Props {
  commands: SlashCommand[];
  visible: boolean;
  onSelect: (cmd: SlashCommand) => void;
  colors: ThemeColors;
}

export function SlashCommandMenu({ commands, visible, onSelect, colors }: Props) {
  // 钩子必须早于早退：菜单每次出现播一次淡入 + 上浮（opacity/transform 走原生驱动）
  const opacity = useFadeIn(visible);
  const translateY = opacity.interpolate({ inputRange: [0, 1], outputRange: [8, 0] });
  if (!visible || commands.length === 0) return null;

  return (
    <Animated.View
      style={[
        styles.container,
        {
          backgroundColor: colors.card,
          borderColor: colors.border,
          opacity,
          transform: [{ translateY }],
        },
      ]}
    >
      <FlatList
        data={commands}
        keyExtractor={(item) => item.id}
        {...COMPACT_LIST_PERF}
        keyboardShouldPersistTaps="handled"
        style={{ maxHeight: 240 }}
        renderItem={({ item }) => (
          <TouchableOpacity
            style={[styles.item, { borderBottomColor: colors.border }]}
            onPress={() => onSelect(item)}
          >
            <IconOrText value={item.icon} size={18} color={colors.muted} />
            <Text style={[styles.label, { color: colors.fg }]}>{slashLabel(item)}</Text>
          </TouchableOpacity>
        )}
      />
    </Animated.View>
  );
}

const styles = createSheet({
  container: {
    position: 'absolute',
    bottom: 60,
    left: 16,
    right: 16,
    borderRadius: 12,
    borderWidth: 1,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 5,
    zIndex: 100,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  label: {
    fontSize: 14,
    fontWeight: '500',
  },
});
