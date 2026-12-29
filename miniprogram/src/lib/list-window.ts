/**
 * 列表渐进渲染窗口（小程序滚动性能）
 *
 * 列表一次性渲染全部条目时，大库（数百上千条）首屏渲染慢、滚动掉帧；
 * 改用「先渲染前 N 条、滚到底部再追加」的分页窗口。纯逻辑独立成模块，
 * 便于单测覆盖边界（空库 / 不足一页 / 已到顶 / 非法入参）。
 */

/** 每页条目数 */
export const LIST_PAGE_SIZE = 50;

/** 下一批渲染上限：在当前基础上加一页，封顶 total（空库返回 0） */
export function nextWindowLimit(current: number, total: number, page = LIST_PAGE_SIZE): number {
  const cap = Math.max(0, total);
  const cur = Math.min(Math.max(0, current), cap);
  const step = Math.max(1, page);
  return Math.min(cap, cur + step);
}

/** 尚未渲染的剩余条数（<=0 表示已全部渲染） */
export function remainingCount(total: number, limit: number): number {
  return Math.max(0, total - Math.max(0, limit));
}

/**
 * 回到列表顶部用的 scrollTop 值。
 *
 * weapp scroll-view 的 scrollTop 是「受控属性只在值变化时生效」：一直设 0 时
 * 用户手动滚下去后再设 0 不会触发滚动。这里在 0 与 0.01 之间交替，
 * 保证每次重置都产生 prop 变化（0.01px 视觉上即顶部）。
 */
export function nextTopScrollTop(prev: number): number {
  return prev === 0 ? 0.01 : 0;
}
