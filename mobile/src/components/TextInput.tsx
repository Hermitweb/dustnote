/**
 * 带「字体档」偏好的 TextInput。与 components/Text.tsx 同一套理由：
 * 输入框也要跟随字体档，否则选中 Manrope 后正文变了、正在输入的那一行没变，
 * 看起来像"设置只改了一半"。密度档同理：内联 fontSize 也要跟着缩放。
 * 默认档（system + standard）不追加任何样式。
 */
import { TextInput as RNTextInput, type TextInputProps } from 'react-native';
import { scaleTextStyle, useDensityFactors, useFontFamily } from '../lib/typography';

export function TextInput(props: TextInputProps) {
  const family = useFontFamily();
  const factors = useDensityFactors();
  const { style, ...rest } = props;
  const scaled = scaleTextStyle(style, factors);
  if (!family) {
    if (scaled === style) return <RNTextInput {...props} />;
    return <RNTextInput {...rest} style={scaled} />;
  }
  return <RNTextInput {...rest} style={[scaled, { fontFamily: family }]} />;
}

export default TextInput;
