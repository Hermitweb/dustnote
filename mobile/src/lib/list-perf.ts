/**
 * FlatList 虚拟化参数（移动端唯一出处）
 *
 * 为什么要有这一层：8 个列表页各自裸写 `<FlatList>`，性能参数要么全吃默认值、
 * 要么各页随手填。RN 默认 `windowSize=21`（前后各约 10 屏的行都保留在内存里），
 * 对笔记这种长列表偏浪费；`maxToRenderPerBatch=10` 则让单帧内一次性挂载过多行，
 * 快速滚动时容易掉帧。
 *
 * 刻意**不**做的两件事：
 * - `getItemLayout`：行高可变（标题 + 摘要 + 标签），猜错高度会让滚动定位错位，
 *   比不优化更糟。
 * - `removeClippedSubviews`：Android 上存在「裁掉不显示但留下空白」的已知问题，
 *   真机无法复验，不冒这个险。
 */

/** 长列表（笔记 / 文件夹 / 回收站 / 分享）：收窄保活视口、减小单批渲染量 */
export const LONG_LIST_PERF = {
  /** 首屏渲染 12 行：约一屏半，够填满又不浪费 */
  initialNumToRender: 12,
  /** 每批最多 6 行：把 JS 线程的单帧工作量压平 */
  maxToRenderPerBatch: 6,
  /** 50ms 一批（约 20fps 的批节奏），滚动时不会长时间卡住渲染 */
  updateCellsBatchingPeriod: 50,
  /** 9 ≈ 前后各 4 屏：比默认 21 省一半以上的保活行 */
  windowSize: 9,
} as const;

/** 弹窗内的小列表（模板 / 历史版本 / 移动目标 / 斜杠菜单）：数据少，窗口更小 */
export const COMPACT_LIST_PERF = {
  initialNumToRender: 8,
  maxToRenderPerBatch: 4,
  updateCellsBatchingPeriod: 40,
  windowSize: 5,
} as const;
