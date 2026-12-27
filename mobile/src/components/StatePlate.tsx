/**
 * RN 状态版面（空 / 加载 / 错误三态的统一起版）
 *
 * 规格来源：web/src/components/StatePlate.tsx。两端同一节奏：
 *   图版 →12→ 标题 →6→ 提示 →12→ 详情 →12→ 动作
 * 两档只差体量（plate 图版 44 / card 图版 56），因此从空态切到错误屏不会重排。
 *
 * 为什么 RN 单独写一份：RN 没有 CSS，尺寸与颜色只能显式给；颜色必须来自
 * useColors()（主题引擎算出来的对比度安全的值），不能像 ErrorBoundary 那样硬写
 * '#16A34A'——那正是深色档下白字只有 1.75:1 的成因。
 */
import { ActivityIndicator, Animated, View } from 'react-native';
import { Text } from './Text';
import type { ReactNode } from 'react';
import { ILL_SIZES, type IconName, type IllName, type IllSize } from '@dustnote/shared';
import { Icon } from './Icon';
import { Illustration } from './Illustration';
import { useColors } from '../theme';
import { useFadeIn } from '../lib/motion';
import { useSpacing } from '../lib/typography';

export type StateTone = 'info' | 'guide' | 'danger';
export type StatePlateSize = 'plate' | 'card';

/** 与 web 的 TILE 同一口径（web 用类名，这里只能用数字） */
const TILE: Record<StatePlateSize, { box: number; icon: number; title: number }> = {
  plate: { box: 44, icon: 20, title: 14 },
  card: { box: 56, icon: 28, title: 18 },
};

export interface StatePlateProps {
  /** 图形槽：icon（方框里一枚）或 illust（88x64 / 120x88 画幅），两个都给时 illust 优先 */
  icon?: IconName;
  illust?: IllName;
  title: string;
  tone?: StateTone;
  size?: StatePlateSize;
  hint?: ReactNode;
  /** 错误屏的原始信息；正常态不要传 */
  detail?: ReactNode;
  actions?: ReactNode;
  /** 加载占位：图版位置换成转圈，外框尺寸不变 */
  busy?: boolean;
}

export function StatePlate({
  icon,
  illust,
  title,
  tone = 'info',
  size = 'plate',
  hint,
  detail,
  actions,
  busy = false,
}: StatePlateProps) {
  const c = useColors();
  const t = TILE[size];
  const spacing = useSpacing();
  const toneColor = tone === 'danger' ? c.danger : tone === 'guide' ? c.accentText : c.muted;
  // 淡入走原生驱动（opacity 支持），空态↔错误态切换时重放一次
  const opacity = useFadeIn(tone);
  /*
   * 插画的墨色另算：guide 不跟随强调色（那会染整张，违反规则 2），
   * 只有 danger 整张发红。与 web 的 ILL_INK 同口径。
   */
  const illInk = tone === 'danger' ? c.danger : c.muted;
  return (
    <Animated.View
      style={[
        {
          opacity,
          alignItems: 'center',
          justifyContent: 'center',
          paddingVertical: spacing(size === 'plate' ? 48 : 32),
          paddingHorizontal: spacing(24),
        },
      ]}
    >
      {/*
       * 外框尺寸由当前档位决定，且 busy / 插画 / 图标三种都要占同一个盒：
       * 插画态忙起来若缩回 44 方框，标题就会跳一下。
       */}
      <View
        style={{
          width: illust ? ILL_SIZES[size as IllSize].w : t.box,
          height: illust ? ILL_SIZES[size as IllSize].h : t.box,
          borderRadius: illust ? 0 : 8,
          borderWidth: illust ? 0 : 1,
          borderColor: c.border,
          backgroundColor: illust ? undefined : c.card,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {busy ? (
          <ActivityIndicator size="small" color={c.accent} />
        ) : illust ? (
          <Illustration name={illust} size={size as IllSize} color={illInk} />
        ) : icon ? (
          <Icon name={icon} size={t.icon} color={toneColor} />
        ) : null}
      </View>
      <Text
        style={{
          marginTop: spacing(12),
          fontSize: t.title,
          fontWeight: '500',
          color: c.fg,
          textAlign: 'center',
        }}
      >
        {title}
      </Text>
      {hint ? (
        <Text
          style={{
            marginTop: spacing(6),
            fontSize: 12,
            lineHeight: 18,
            color: c.muted,
            textAlign: 'center',
          }}
        >
          {hint}
        </Text>
      ) : null}
      {detail ? (
        <View
          style={{
            marginTop: spacing(12),
            alignSelf: 'stretch',
            padding: spacing(10),
            borderRadius: 8,
            /* 详情槽要比所在容器更亮/更暗一档才读得出是一块。
               以前写 c.bg：崩溃屏本身就是 c.bg，整块隐形。 */
            backgroundColor: c.card,
          }}
        >
          {detail}
        </View>
      ) : null}
      {actions ? (
        <View
          style={{
            marginTop: spacing(12),
            flexDirection: 'row',
            gap: spacing(8),
            flexWrap: 'wrap',
          }}
        >
          {actions}
        </View>
      ) : null}
    </Animated.View>
  );
}

export default StatePlate;
