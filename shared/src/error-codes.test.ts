/**
 * errorReason 分流测试（补文档所称「含单测」的缺口）
 *
 * 重点钉住两条最容易回归的语义：
 * 1. 本地队列容量错误必须给出**可行动**的 queue_full 文案，而不是落到
 *    「通用错误」或把英文技术原文甩给用户；
 * 2. 无码异常里，网络层错误走 server_unreachable 桶，其余原样透传。
 */
import { describe, it, expect } from 'vitest';
import {
  errorReason,
  isOfflineQueueFullError,
  ERROR_QUEUE_FULL_KEY,
  ERROR_NETWORK_KEY,
} from './error-codes';

/** 模拟 client-core 的 OfflineQueueFullError（shared 不能反向依赖它） */
class OfflineQueueFullError extends Error {
  constructor(limit: number, current: number) {
    super(`Offline queue full: ${current} >= cap ${limit}`);
    this.name = 'OfflineQueueFullError';
  }
}

function zhTranslate(key: string, opts?: { defaultValue?: string }): string {
  return opts?.defaultValue ?? key;
}

describe('isOfflineQueueFullError', () => {
  it('按 name 鸭子类型识别（跨包无类型依赖）', () => {
    expect(isOfflineQueueFullError(new OfflineQueueFullError(500, 500))).toBe(true);
    expect(isOfflineQueueFullError(new Error('Offline queue full'))).toBe(false);
    expect(isOfflineQueueFullError(null)).toBe(false);
    expect(isOfflineQueueFullError('OfflineQueueFullError')).toBe(false);
  });
});

describe('errorReason：本地队列容量', () => {
  it('返回 errors.queue_full 桶 key', () => {
    const out = errorReason(new OfflineQueueFullError(500, 500), 'zh-CN', zhTranslate);
    expect(out).toBe(ERROR_QUEUE_FULL_KEY);
    expect(out).toBe('errors.queue_full');
  });

  it('中文/英文界面同一口径（该文案由词典提供本地化）', () => {
    expect(errorReason(new OfflineQueueFullError(500, 500), 'en', zhTranslate)).toBe(
      ERROR_QUEUE_FULL_KEY
    );
  });

  it('不会退化成通用错误或原始英文 message', () => {
    const out = errorReason(new OfflineQueueFullError(500, 500), 'zh-CN', zhTranslate);
    expect(out).not.toContain('cap 500');
    expect(out).not.toBe('errors.generic');
  });
});

describe('errorReason：既有语义不回退', () => {
  it('网络层错误 → server_unreachable', () => {
    expect(errorReason(new TypeError('Failed to fetch'), 'zh-CN', zhTranslate)).toBe(
      ERROR_NETWORK_KEY
    );
  });

  it('服务端错误码 + 中文界面 → 原样用服务端文案', () => {
    const err = { err: { code: 'folder_name_too_long', message: '文件夹名称过长' } };
    expect(errorReason(err, 'zh-CN', zhTranslate)).toBe('文件夹名称过长');
  });

  it('服务端错误码 + 英文界面 → 桶 key，服务端文案进 defaultValue', () => {
    const err = { err: { code: 'unauthorized', message: '未登录' } };
    const en = (key: string, opts?: { defaultValue?: string }) =>
      key === 'errors.auth_required' ? 'Please sign in' : (opts?.defaultValue ?? key);
    expect(errorReason(err, 'en', en)).toBe('Please sign in');
  });

  it('无码且无文案 → 通用兜底', () => {
    expect(errorReason({}, 'zh-CN', zhTranslate)).toBe('errors.generic');
  });
});
