/**
 * 列表渐进窗口逻辑（TEST-004 同族：只测纯函数）
 */
import { describe, it, expect } from 'vitest';
import { LIST_PAGE_SIZE, nextWindowLimit, remainingCount, nextTopScrollTop } from './list-window';

describe('list-window 渐进渲染', () => {
  it('默认每页 50 条，从 50 加到 100', () => {
    expect(LIST_PAGE_SIZE).toBe(50);
    expect(nextWindowLimit(50, 120)).toBe(100);
    expect(nextWindowLimit(100, 120)).toBe(120);
  });

  it('不足一页时封顶到 total', () => {
    expect(nextWindowLimit(50, 12)).toBe(12);
    expect(nextWindowLimit(0, 12, 50)).toBe(12);
  });

  it('空库返回 0，不会渲染出负数或越界', () => {
    expect(nextWindowLimit(50, 0)).toBe(0);
    expect(nextWindowLimit(0, 0)).toBe(0);
    expect(nextWindowLimit(-10, 5)).toBe(5);
  });

  it('非法 page 回退为至少 1 条', () => {
    expect(nextWindowLimit(0, 10, 0)).toBe(1);
    expect(nextWindowLimit(0, 10, -5)).toBe(1);
  });

  it('remainingCount：已全部渲染时返回 0', () => {
    expect(remainingCount(120, 50)).toBe(70);
    expect(remainingCount(120, 120)).toBe(0);
    expect(remainingCount(12, 50)).toBe(0);
    expect(remainingCount(10, 0)).toBe(10);
  });

  it('nextTopScrollTop 在 0 / 0.01 间交替（保证 scrollTop prop 每次变化）', () => {
    expect(nextTopScrollTop(0)).toBe(0.01);
    expect(nextTopScrollTop(0.01)).toBe(0);
    expect(nextTopScrollTop(1)).toBe(0);
  });
});
