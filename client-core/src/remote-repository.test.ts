/**
 * client-core RemoteRepository 契约对齐用例
 *
 * - createTag：服务端 TagSchema.color 不接受 null，无颜色时必须省略字段
 * - reorderFolders：按给定顺序逐条 PATCH /folders/:id {sortOrder}
 */
import { describe, it, expect, vi } from 'vitest';
import type { ApiClient } from '@dustnote/shared';
import { RemoteRepository } from './remote-repository.js';

function fakeApi() {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const api = {
    post: vi.fn(async (path: string, body?: unknown) => {
      calls.push({ method: 'POST', path, body });
      return { id: 'tag-1' };
    }),
    patch: vi.fn(async (path: string, body?: unknown) => {
      calls.push({ method: 'PATCH', path, body });
      return { ok: true };
    }),
    delete: vi.fn(async (path: string) => {
      calls.push({ method: 'DELETE', path });
      return { ok: true };
    }),
    get: vi.fn(async () => ({})),
  };
  return { api: api as unknown as ApiClient, calls };
}

describe('RemoteRepository 与服务端契约对齐', () => {
  it('createTag：无颜色时省略 color 字段（服务端不接受 null）', async () => {
    const { api, calls } = fakeApi();
    const repo = new RemoteRepository(() => api);
    const id = await repo.createTag('work');
    expect(id).toBe('tag-1');
    expect(calls[0]).toEqual({ method: 'POST', path: '/tags', body: { name: 'work' } });
    expect('color' in (calls[0]!.body as Record<string, unknown>)).toBe(false);
  });

  it('createTag：有颜色时带上 color', async () => {
    const { api, calls } = fakeApi();
    const repo = new RemoteRepository(() => api);
    await repo.createTag('work', '#aabbcc');
    expect(calls[0]).toEqual({
      method: 'POST',
      path: '/tags',
      body: { name: 'work', color: '#aabbcc' },
    });
  });

  it('reorderFolders：按顺序 PATCH /folders/:id {sortOrder}', async () => {
    const { api, calls } = fakeApi();
    const repo = new RemoteRepository(() => api);
    await repo.reorderFolders(['f1', 'f2', 'f3']);
    expect(calls).toEqual([
      { method: 'PATCH', path: '/folders/f1', body: { sortOrder: 0 } },
      { method: 'PATCH', path: '/folders/f2', body: { sortOrder: 1 } },
      { method: 'PATCH', path: '/folders/f3', body: { sortOrder: 2 } },
    ]);
  });
});
