/**
 * 列表虚拟化预设的约束门禁
 *
 * 这些数字是调参决定，没有唯一正解；真正要防的是「随手改大」——
 * windowSize 被改回默认 21 就等于这次优化没做，而单看代码看不出来。
 */
import { describe, expect, it } from 'vitest';
import { COMPACT_LIST_PERF, LONG_LIST_PERF } from './list-perf';

const PRESETS = [LONG_LIST_PERF, COMPACT_LIST_PERF];

describe('list-perf 预设', () => {
  it('windowSize 小于 RN 默认 21（否则这次收窄没有发生）', () => {
    for (const preset of PRESETS) {
      expect(preset.windowSize).toBeLessThan(21);
    }
  });

  it('windowSize 不小于 3（VirtualizedList 过小会频繁出现空白）', () => {
    for (const preset of PRESETS) {
      expect(preset.windowSize).toBeGreaterThanOrEqual(3);
    }
  });

  it('小列表的窗口与批量不大于长列表', () => {
    expect(COMPACT_LIST_PERF.windowSize).toBeLessThanOrEqual(LONG_LIST_PERF.windowSize);
    expect(COMPACT_LIST_PERF.maxToRenderPerBatch).toBeLessThanOrEqual(
      LONG_LIST_PERF.maxToRenderPerBatch
    );
  });

  it('首屏渲染行数够填满一屏，且不小于每批渲染量', () => {
    for (const preset of PRESETS) {
      expect(preset.initialNumToRender).toBeGreaterThanOrEqual(8);
      expect(preset.initialNumToRender).toBeGreaterThanOrEqual(preset.maxToRenderPerBatch);
    }
  });

  it('批渲染周期是正数（0 会让滚动渲染失去节流）', () => {
    for (const preset of PRESETS) {
      expect(preset.updateCellsBatchingPeriod).toBeGreaterThan(0);
    }
  });
});
