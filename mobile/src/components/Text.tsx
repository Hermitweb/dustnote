/**
 * 带「字体档」偏好的 Text。
 *
 * 为什么需要包一层：RN 的 `Text` 不会从父 `View` 继承 font-family（CSS 那套
 * `var(--mn-font)` 在 RN 里没有对应物），所以在设置里选「Manrope」对移动端
 * 来说曾是完全无感的——这正是文档 §13.5 把字体标成 ✅、代码里却无从生效的
 * 那类缺口。这里由 `useFontFamily()` 注入 fontFamily，全端同一个档位表
 * （`@dustnote/shared/typography`）。
 *
 * 默认档（system + standard）返回**未追加任何样式**的原生 Text，渲染结果与改造前
 * 一致；选中字体档时注入 fontFamily，切密度档时同步缩放字号/行高/字距。这样
 * 内联 `style={{ fontSize: 14 }}` 也能跟着密度档走，不再只有 StyleSheet 生效。
 */
import { Text as RNText, type TextProps } from 'react-native';
import { scaleTextStyle, useDensityFactors, useFontFamily } from '../lib/typography';

export function Text(props: TextProps) {
  const family = useFontFamily();
  const factors = useDensityFactors();
  const { style, ...rest } = props;
  const scaled = scaleTextStyle(style, factors);
  if (!family) {
    if (scaled === style) return <RNText {...props} />;
    return <RNText {...rest} style={scaled} />;
  }
  return <RNText {...rest} style={[scaled, { fontFamily: family }]} />;
}

export default Text;
