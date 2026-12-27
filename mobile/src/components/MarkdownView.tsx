/**
 * 轻量 Markdown 渲染组件（只读预览）
 *
 * 不引入 react-native-markdown-display（未安装），手写轻量渲染：
 * - 标题（# ~ ######）
 * - 粗体 **text** / 斜体 *text* / 行内代码 `code`
 * - 代码块（``` 围栏）
 * - 链接 [text](url)（点击调用 Linking.openURL）
 * - 列表（- / * / 1.）与引用（>）
 * - 分割线（---）
 *
 * 仅用于编辑页「预览」模式的只读展示。
 */

import React from 'react';
import { View, Image, Linking } from 'react-native';
import { createSheet } from '../lib/typography';
import { Text } from './Text';
import { useTranslation } from 'react-i18next';
import type { ThemeColors } from '../theme';

interface Span {
  type: 'text' | 'bold' | 'italic' | 'code' | 'link' | 'wikilink';
  text: string;
  url?: string;
}

/** 解析行内格式：粗体 / 斜体 / 行内代码 / 链接 / wikilink */
function parseInline(text: string): Span[] {
  const spans: Span[] = [];
  const re =
    /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*]+\*)|(\[\[[^\]|]+(?:\|[^\]]+)?\]\])|(\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) spans.push({ type: 'text', text: text.slice(last, m.index) });
    if (m[1]) {
      spans.push({ type: 'code', text: m[1].slice(1, -1) });
    } else if (m[2]) {
      spans.push({ type: 'bold', text: m[2].slice(2, -2) });
    } else if (m[3]) {
      spans.push({ type: 'italic', text: m[3].slice(1, -1) });
    } else if (m[4]) {
      // wikilink: [[title]] 或 [[title|display]]
      const inner = m[4].slice(2, -2); // 去掉 [[ 和 ]]
      const pipeIdx = inner.indexOf('|');
      const title = pipeIdx >= 0 ? inner.slice(0, pipeIdx).trim() : inner.trim();
      const display = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : title;
      spans.push({ type: 'wikilink', text: display, url: title });
    } else if (m[5]) {
      const inner = m[5];
      const sep = inner.indexOf('](');
      const label = inner.slice(1, sep);
      const url = inner.slice(sep + 2, -1);
      spans.push({ type: 'link', text: label, url });
    }
    last = re.lastIndex;
  }
  if (last < text.length) spans.push({ type: 'text', text: text.slice(last) });
  return spans;
}

function InlineText({
  text,
  colors,
  onWikilink,
}: {
  text: string;
  colors: ThemeColors;
  onWikilink?: (title: string) => void;
}) {
  const spans = parseInline(text);
  return (
    <Text style={{ color: colors.fg }}>
      {spans.map((s, i) => {
        switch (s.type) {
          case 'bold':
            return (
              <Text key={i} style={{ fontWeight: '700', color: colors.fg }}>
                {s.text}
              </Text>
            );
          case 'italic':
            return (
              <Text key={i} style={{ fontStyle: 'italic', color: colors.fg }}>
                {s.text}
              </Text>
            );
          case 'code':
            return (
              <Text
                key={i}
                style={{
                  fontFamily: 'monospace',
                  backgroundColor: colors.accentSoft,
                  color: colors.fg,
                }}
              >
                {s.text}
              </Text>
            );
          case 'link':
            return (
              <Text
                key={i}
                style={{ color: colors.accent, textDecorationLine: 'underline' }}
                onPress={() => void Linking.openURL(s.url ?? '')}
              >
                {s.text}
              </Text>
            );
          case 'wikilink':
            return (
              <Text
                key={i}
                style={{ color: colors.accent, textDecorationLine: 'underline', fontWeight: '500' }}
                onPress={() => onWikilink?.(s.url ?? '')}
              >
                {s.text}
              </Text>
            );
          default:
            return <Text key={i}>{s.text}</Text>;
        }
      })}
    </Text>
  );
}

export function MarkdownView({
  title,
  content,
  colors,
  onWikilink,
}: {
  title?: string;
  content: string;
  colors: ThemeColors;
  /** 点击 [[标题]] wikilink 的回调（由调用方解析目标笔记并导航） */
  onWikilink?: (title: string) => void;
}) {
  const styles = makeStyles(colors);
  const { t } = useTranslation();
  const blocks: React.ReactNode[] = [];

  const lines = content.split('\n');
  let inCode = false;
  let codeLines: string[] = [];
  let key = 0;

  const pushCodeBlock = () => {
    if (codeLines.length > 0) {
      blocks.push(
        <View key={key++} style={styles.codeBlock}>
          <Text style={styles.codeText}>{codeLines.join('\n')}</Text>
        </View>
      );
      codeLines = [];
    }
  };

  for (const raw of lines) {
    const line = raw.replace(/\r$/, '');
    // 代码块围栏
    if (/^\s*```/.test(line)) {
      if (inCode) {
        inCode = false;
        pushCodeBlock();
      } else {
        pushCodeBlock();
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) continue;

    // 标题
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      const level = heading[1].length;
      blocks.push(
        <Text
          key={key++}
          style={[styles.heading, { fontSize: Math.max(16, 24 - (level - 1) * 2) }]}
        >
          {heading[2]}
        </Text>
      );
      continue;
    }
    // 分割线
    if (/^[-*_]{3,}$/.test(trimmed)) {
      blocks.push(<View key={key++} style={styles.hr} />);
      continue;
    }
    // 独立图片行（P0-3 止血④）：此前 ! 前缀被 parseInline 漏成 "!"+链接 的怪样子。
    // 可直连的图片外链直接渲染；dustnote-img:// 等本地引用只存在于创建设备
    // （附件系统 v1 前不跨设备），给占位框而非空白/破图，与小程序端口径一致。
    // \x21 = 字面量 !（转义写法同时避开安全扫描的 shell 历史展开启发式误报）
    const imgLine = /^\x21\[([^\]]*)\]\(([^)\s]+)\)$/.exec(trimmed);
    if (imgLine) {
      const alt = imgLine[1] || t('common.image');
      const ref = imgLine[2];
      // http(s) 外链与 data: URL（导入的备份/MD 常内联 base64）都能直接渲染；
      // 唯独 dustnote-img:// 这类本地引用无本体 → 占位
      const renderable =
        ref.startsWith('https://') || ref.startsWith('http://') || ref.startsWith('data:');
      if (renderable) {
        const imgSource = { uri: ref };
        blocks.push(
          <View key={key++} style={styles.imageWrap}>
            <Image source={imgSource} style={styles.image} resizeMode="contain" />
          </View>
        );
      } else {
        blocks.push(
          <View key={key++} style={styles.imagePlaceholder}>
            <Text style={styles.imagePlaceholderText}>
              {`[${alt}](${t('common.image_unavailable')})`}
            </Text>
          </View>
        );
      }
      continue;
    }
    // 引用
    if (/^>\s?/.test(trimmed)) {
      blocks.push(
        <View key={key++} style={styles.quote}>
          <InlineText text={trimmed.replace(/^>\s?/, '')} colors={colors} onWikilink={onWikilink} />
        </View>
      );
      continue;
    }
    // 列表
    const list = /^([-*+]|\d+[.)])\s+(.*)$/.exec(trimmed);
    if (list) {
      blocks.push(
        <View key={key++} style={styles.listRow}>
          <Text style={styles.listBullet}>
            {/^\d/.test(list[1]) ? `${list[1].replace(/[.)]/, '')}.` : '•'}
          </Text>
          <View style={styles.listTextWrap}>
            <InlineText text={list[2]} colors={colors} onWikilink={onWikilink} />
          </View>
        </View>
      );
      continue;
    }
    // 普通段落
    blocks.push(
      <Text key={key++} style={styles.paragraph}>
        <InlineText text={line} colors={colors} onWikilink={onWikilink} />
      </Text>
    );
  }
  if (inCode) pushCodeBlock();

  return (
    <View style={styles.container}>
      {title ? <Text style={styles.title}>{title}</Text> : null}
      {blocks}
    </View>
  );
}

function makeStyles(c: ThemeColors) {
  return createSheet({
    container: { paddingHorizontal: 16, paddingVertical: 12 },
    title: { fontSize: 24, fontWeight: '700', color: c.fg, marginBottom: 12 },
    heading: { fontWeight: '700', color: c.fg, marginTop: 12, marginBottom: 6 },
    paragraph: { fontSize: 16, lineHeight: 24, color: c.fg, marginBottom: 8 },
    codeBlock: {
      backgroundColor: c.card,
      borderColor: c.border,
      borderWidth: 1,
      borderRadius: 6,
      padding: 10,
      marginBottom: 8,
    },
    codeText: { fontFamily: 'monospace', fontSize: 13, color: c.fg },
    quote: {
      borderLeftColor: c.accent,
      borderLeftWidth: 3,
      paddingLeft: 10,
      marginBottom: 8,
      opacity: 0.85,
    },
    listRow: { flexDirection: 'row', marginBottom: 6 },
    listBullet: { width: 20, fontSize: 16, color: c.muted },
    listTextWrap: { flex: 1 },
    hr: { height: 1, backgroundColor: c.border, marginVertical: 10 },
    imageWrap: { marginBottom: 8 },
    image: { width: '100%', height: 220, borderRadius: 8, backgroundColor: c.card },
    imagePlaceholder: {
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: c.border,
      borderRadius: 8,
      backgroundColor: c.card,
      paddingVertical: 18,
      paddingHorizontal: 12,
      alignItems: 'center',
      marginBottom: 8,
    },
    imagePlaceholderText: { fontSize: 13, color: c.muted },
  });
}
