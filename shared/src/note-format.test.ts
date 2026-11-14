/**
 * 笔记互换格式：导出拼接与导入解析必须互为逆运算，且兼容历史标记。
 */
import { describe, it, expect } from 'vitest';
import { NOTE_TAG_MARKER, buildNoteTagLine, splitNoteTagLine } from './note-format';

describe('note-format', () => {
  it('无标签 → 空串', () => {
    expect(buildNoteTagLine([])).toBe('');
  });

  it('拼出来的行能被自己解析回同样的标签', () => {
    const line = buildNoteTagLine(['工作', 'idea']);
    expect(line).toBe('\n\n> #tags:#工作 #idea');
    const { tags, clean } = splitNoteTagLine('正文' + line);
    expect(tags).toEqual(['工作', 'idea']);
    expect(clean).toBe('正文');
  });

  it('兼容历史中文标记「> 标签：」', () => {
    const { tags, clean } = splitNoteTagLine('正文\n\n> 标签：#a #b\n');
    expect(tags).toEqual(['a', 'b']);
    expect(clean).toBe('正文');
  });

  it('兼容历史英文标记「> Tags:」', () => {
    const { tags, clean } = splitNoteTagLine('正文\n\n> Tags:#a #b');
    expect(tags).toEqual(['a', 'b']);
    expect(clean).toBe('正文');
  });

  it('没有标签行时原样返回正文', () => {
    expect(splitNoteTagLine('只有正文')).toEqual({ tags: [], clean: '只有正文' });
  });

  it('去掉井号与空白，过滤空标签', () => {
    const { tags } = splitNoteTagLine('> #tags:#a   b #c');
    expect(tags).toEqual(['a', 'b', 'c']);
  });

  it('标记是语言无关的常量（不带中文/英文界面词）', () => {
    expect(NOTE_TAG_MARKER).toBe('#tags:');
  });
});
