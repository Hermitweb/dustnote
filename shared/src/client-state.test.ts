import { describe, it, expect } from 'vitest';
import {
  EMPTY_CLIENT_STATE,
  applyClientStatePatch,
  hasClientStatePatch,
  mergeClientStatePatches,
  normalizeClientStateDoc,
  normalizeClientStateCache,
} from './client-state.js';

describe('client-state 补丁与归一', () => {
  it('applyClientStatePatch：settings 合并、null 删除开关，state null 保留', () => {
    const base = {
      ...EMPTY_CLIENT_STATE,
      version: 3,
      settings: { allowScreenshot: false, diagnosticsEnabled: true },
      state: { openNoteId: 'n1', editing: false },
    };
    const next = applyClientStatePatch(base, {
      settings: { allowScreenshot: true, diagnosticsEnabled: null },
      state: { openNoteId: null, editingNoteId: 'n1', editing: true },
    });
    expect(next.settings).toEqual({ allowScreenshot: true });
    expect(next.state).toEqual({ openNoteId: null, editingNoteId: 'n1', editing: true });
    // version/updatedAt 不被本地乐观更新改写
    expect(next.version).toBe(3);
    expect(next.updatedAt).toBeNull();
  });

  it('applyClientStatePatch：不修改原对象', () => {
    const base = { ...EMPTY_CLIENT_STATE, settings: { allowScreenshot: false } };
    const next = applyClientStatePatch(base, { settings: { allowScreenshot: true } });
    expect(base.settings.allowScreenshot).toBe(false);
    expect(next.settings.allowScreenshot).toBe(true);
  });

  it('hasClientStatePatch：undefined 不算变更', () => {
    expect(hasClientStatePatch({})).toBe(false);
    expect(hasClientStatePatch({ settings: { allowScreenshot: undefined } })).toBe(false);
    expect(hasClientStatePatch({ state: { openNoteId: null } })).toBe(true);
  });

  it('mergeClientStatePatches：后写覆盖同字段', () => {
    const merged = mergeClientStatePatches(
      { settings: { allowScreenshot: true, diagnosticsEnabled: true }, state: { openNoteId: 'a' } },
      { settings: { allowScreenshot: false }, state: { openNoteId: 'b', editing: true } }
    );
    expect(merged.settings).toEqual({ allowScreenshot: false, diagnosticsEnabled: true });
    expect(merged.state).toEqual({ openNoteId: 'b', editing: true });
  });

  it('normalizeClientStateDoc：非法输入回落默认、过滤非法值', () => {
    expect(normalizeClientStateDoc(null).version).toBe(0);
    const doc = normalizeClientStateDoc({
      version: -1,
      updatedAt: 123,
      updatedBy: '',
      settings: { allowScreenshot: true, bad: { nested: 1 }, n: NaN },
      state: { openNoteId: 'n1', arr: [1], ok: 'x' },
    });
    expect(doc.version).toBe(0);
    expect(doc.updatedAt).toBeNull();
    expect(doc.updatedBy).toBe('server');
    expect(doc.settings).toEqual({ allowScreenshot: true });
    expect(doc.state).toEqual({ openNoteId: 'n1', ok: 'x' });
  });

  it('normalizeClientStateCache：还原 doc + pending 补丁', () => {
    const cache = normalizeClientStateCache({
      doc: { version: 2, settings: { allowScreenshot: true }, state: { openNoteId: 'n1' } },
      pending: { settings: { allowScreenshot: false }, state: { editing: true } },
    });
    expect(cache).not.toBeNull();
    expect(cache!.doc.version).toBe(2);
    expect(cache!.pending).toEqual({
      settings: { allowScreenshot: false },
      state: { editing: true },
    });
    expect(normalizeClientStateCache('bad')).toBeNull();
  });
});
