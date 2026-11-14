import { describe, it, expect, beforeEach } from 'vitest';
import { AUTOLOCK_OPTIONS, readAutolockMinutes, writeAutolockMinutes } from './autolock';
import { resetStorage } from '../../test/mocks/taro';

describe('autolock 偏好', () => {
  beforeEach(() => resetStorage());

  it('未设置 → 默认 15 分钟（用户指南 §7）', () => {
    expect(readAutolockMinutes()).toBe(15);
  });

  it('写读往返', () => {
    writeAutolockMinutes(0);
    expect(readAutolockMinutes()).toBe(0);
    writeAutolockMinutes(60);
    expect(readAutolockMinutes()).toBe(60);
  });

  it('非法值 → 回落默认', () => {
    writeAutolockMinutes(-3);
    expect(readAutolockMinutes()).toBe(15);
  });

  it('选项集合与文档 §7 一致（0=从不 + 5/15/30/60）', () => {
    expect(AUTOLOCK_OPTIONS).toEqual(['0', '5', '15', '30', '60']);
  });
});
