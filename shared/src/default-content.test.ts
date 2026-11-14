/**
 * 种子内容单测：锁定「三端共用一份引导笔记」的口径。
 *
 * 此前 web / mobile / miniprogram 各自维护一份 INTRO_CONTENT 已漂移成三套
 * 不同篇幅，这里用共享常量收敛；测试防止有人再往某一层塞私有副本
 * （emoji / 平台专属交互词一律不允许）。
 */
import { describe, it, expect } from 'vitest';
import { DEFAULT_FOLDER_NAME, INTRO_NOTE_TITLE, INTRO_NOTE_CONTENT } from './default-content.js';

describe('default-content', () => {
  it('标题与文件夹名一致', () => {
    expect(DEFAULT_FOLDER_NAME).toBe('关于尘渊笔记');
    expect(INTRO_NOTE_TITLE).toBe(DEFAULT_FOLDER_NAME);
  });

  it('引导笔记含三个小节', () => {
    expect(INTRO_NOTE_CONTENT).toContain('### 核心特性');
    expect(INTRO_NOTE_CONTENT).toContain('### 快速上手');
    expect(INTRO_NOTE_CONTENT).toContain('### 隐私与安全');
  });

  it('不含 emoji（图标只走图标体系）', () => {
    expect(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(INTRO_NOTE_CONTENT)).toBe(false);
  });

  it('不含平台专属交互词（分屏/左侧栏/顶部/右下角）', () => {
    for (const word of ['分屏', '左侧', '顶部', '右下角', '首页']) {
      expect(INTRO_NOTE_CONTENT).not.toContain(word);
    }
  });
});
