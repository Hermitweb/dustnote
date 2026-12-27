/**
 * 移动端排版：密度缩放与字体族注入
 *
 * 这里钉住两件最容易悄悄坏掉的事：
 *  1. 默认档必须**原样返回**（同引用）——否则「没选密度档”的用户也会看到变化；
 *  2. 只缩白名单里的键——把 borderRadius / borderWidth / flex 也乘一遍，
 *     「紧凑档」就会变成「元素变形档」。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  createSheet,
  densityFactors,
  densitySheet,
  scaleTextStyle,
  scaleTypographyStyle,
} from './typography';
import { useTypographyStore } from '../state/typography';

describe('densityFactors', () => {
  it('标准档三个系数都是 1', () => {
    expect(densityFactors('standard')).toEqual({ font: 1, line: 1, space: 1 });
  });

  it('舒适 / 紧凑与 web 的档位表同口径', () => {
    expect(densityFactors('comfortable')).toEqual({
      font: 1.08,
      line: 1.85 / 1.6,
      space: 1.08,
    });
    expect(densityFactors('compact')).toEqual({
      font: 0.9,
      line: 1.35 / 1.6,
      space: 0.9,
    });
  });
});

describe('densitySheet', () => {
  const sheet = {
    title: { fontSize: 20, lineHeight: 28, fontWeight: '700' as const },
    card: { padding: 14, borderRadius: 8, borderWidth: 1 },
    row: { gap: 6, marginTop: 4 },
    composite: [{ fontSize: 12 }, { marginBottom: 8 }],
  };

  it('标准档原样返回（同引用），既有引用比较不被破坏', () => {
    expect(densitySheet(sheet, 'standard')).toBe(sheet);
  });

  it('紧凑档缩间距', () => {
    const out = densitySheet(sheet, 'compact') as typeof sheet;
    expect(out.card.padding).toBe(12.6); // 14 * 0.9
    expect(out.row.gap).toBe(5.4);
    expect(out.row.marginTop).toBe(3.6);
  });

  it('不碰圆角 / 边框 / 字重——那些不是密度该管的事', () => {
    const out = densitySheet(sheet, 'comfortable') as typeof sheet;
    expect(out.card.borderRadius).toBe(8);
    expect(out.card.borderWidth).toBe(1);
    expect(out.title.fontWeight).toBe('700');
  });

  it('样式表里嵌套数组也能缩（style={[a, b]} 的写法）', () => {
    const out = densitySheet(sheet, 'compact') as typeof sheet;
    expect(out.composite[1].marginBottom).toBe(7.2);
  });

  it('不再缩放文字属性——那由 Text / TextInput 包装层负责，避免乘两遍', () => {
    const out = densitySheet(sheet, 'compact') as typeof sheet;
    expect(out.title.fontSize).toBe(20);
    expect(out.title.lineHeight).toBe(28);
  });
});

describe('scaleTypographyStyle', () => {
  const style = {
    fontSize: 20,
    lineHeight: 28,
    letterSpacing: 1,
    color: '#000',
    padding: 12,
  };

  it('标准档原样返回', () => {
    expect(scaleTypographyStyle(style, densityFactors('standard'))).toBe(style);
  });

  it('紧凑档只缩文字，不缩间距', () => {
    const out = scaleTypographyStyle(style, densityFactors('compact')) as typeof style;
    expect(out.fontSize).toBe(18);
    expect(out.lineHeight).toBe(23.6);
    expect(out.letterSpacing).toBe(0.9);
    expect(out.padding).toBe(12);
  });

  it('嵌套数组里的文字也能缩', () => {
    const out = scaleTypographyStyle(
      [{ fontSize: 12 }, { marginBottom: 8 }],
      densityFactors('comfortable')
    ) as unknown as Array<Record<string, number>>;
    expect(out[0].fontSize).toBe(13);
    expect(out[1].marginBottom).toBe(8);
  });
});

describe('scaleTextStyle', () => {
  const style = {
    fontSize: 20,
    lineHeight: 28,
    letterSpacing: 1,
    color: '#000',
    marginTop: 12,
    paddingHorizontal: 16,
    borderRadius: 8,
  };

  it('标准档原样返回', () => {
    expect(scaleTextStyle(style, densityFactors('standard'))).toBe(style);
  });

  it('文字与间距一起缩，圆角不动', () => {
    const out = scaleTextStyle(style, densityFactors('compact')) as typeof style;
    expect(out.fontSize).toBe(18);
    expect(out.lineHeight).toBe(23.6);
    expect(out.marginTop).toBe(10.8);
    expect(out.paddingHorizontal).toBe(14.4);
    expect(out.borderRadius).toBe(8);
  });

  it('嵌套数组里的文字与间距都能缩', () => {
    const out = scaleTextStyle(
      [{ fontSize: 12 }, { marginBottom: 8 }],
      densityFactors('comfortable')
    ) as unknown as Array<Record<string, number>>;
    expect(out[0].fontSize).toBe(13);
    expect(out[1].marginBottom).toBe(8.6);
  });
});

describe('createSheet', () => {
  beforeEach(() => {
    useTypographyStore.setState({ density: 'standard', font: 'system' });
  });

  it('按 store 里的当前档缩放间距', () => {
    useTypographyStore.setState({ density: 'comfortable' });
    const out = createSheet({ title: { padding: 10, marginTop: 4 } });
    expect(out.title.padding).toBe(10.8);
    expect(out.title.marginTop).toBe(4.3);
  });

  it('模块级创建的样式表也能跟随切档（不冻结在导入时刻）', () => {
    const sheet = createSheet({ title: { padding: 10 } });
    useTypographyStore.setState({ density: 'compact' });
    expect(sheet.title.padding).toBe(9);
  });

  it('切回标准档后不再缩放', () => {
    useTypographyStore.setState({ density: 'compact' });
    expect(createSheet({ t: { padding: 10 } }).t.padding).toBe(9);
    useTypographyStore.setState({ density: 'standard' });
    expect(createSheet({ t: { padding: 10 } }).t.padding).toBe(10);
  });
});
