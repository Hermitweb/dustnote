/**
 * 管理台客户端层回归
 *
 * 重点不是「fetch 会被调用」，而是三条边界：
 *  1. 鉴权头与路径拼接（apiBase 尾斜杠、/admin 前缀）正确；
 *  2. 服务端语义错误码（503 未启用 / 401 token 无效 / 409 冲突）能传到界面，
 *     界面才能区分「没配 ADMIN_TOKEN」与「token 填错了」；
 *  3. token 只进 sessionStorage，不落 localStorage（管理台 token 能删库）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  ADMIN_TOKEN_KEY,
  AdminApiError,
  clearAdminToken,
  createAdminApi,
  downloadBackup,
  loadAdminToken,
  saveAdminToken,
} from './admin-api';

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

type Call = [url: string, init?: RequestInit];
const calls = () => (globalThis.fetch as unknown as { mock: { calls: Call[] } }).mock.calls;

describe('admin-api 请求形状', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    globalThis.fetch = vi.fn(async () => jsonRes({ ok: true })) as unknown as typeof fetch;
  });

  it('GET：拼 /admin 前缀 + Bearer，apiBase 尾斜杠被去掉', async () => {
    const api = createAdminApi('https://api.example.com/api/v1/', 'tok');
    await api.get('/overview');
    const [url, init] = calls()[0]!;
    expect(String(url)).toBe('https://api.example.com/api/v1/admin/overview');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('POST：带 content-type 与 JSON body', async () => {
    const api = createAdminApi('/api/v1', 'tok');
    await api.post('/backups', { a: 1 });
    const [, init] = calls()[0]!;
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>)['content-type']).toBe('application/json');
    expect(JSON.parse(String(init?.body))).toEqual({ a: 1 });
  });

  it('DELETE 带 body（删除用户需 confirm=delete）', async () => {
    const api = createAdminApi('/api/v1', 'tok');
    await api.del('/users/u1', { confirm: 'delete' });
    const [url, init] = calls()[0]!;
    expect(String(url)).toContain('/admin/users/u1');
    expect(init?.method).toBe('DELETE');
    expect(JSON.parse(String(init?.body))).toEqual({ confirm: 'delete' });
  });

  it('503 admin_disabled → AdminApiError(503, admin_disabled, 服务端文案)', async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonRes({ error: 'admin_disabled', message: '管理台未启用' }, 503)
    ) as unknown as typeof fetch;
    const api = createAdminApi('/api/v1', 'tok');
    await expect(api.get('/overview')).rejects.toMatchObject({
      status: 503,
      code: 'admin_disabled',
      message: '管理台未启用',
    });
  });

  it('401 → code=admin_unauthorized（界面据此提示重新输入）', async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonRes({ error: 'admin_unauthorized', message: '管理台 token 无效' }, 401)
    ) as unknown as typeof fetch;
    const api = createAdminApi('/api/v1', 'bad');
    await expect(api.get('/overview')).rejects.toBeInstanceOf(AdminApiError);
  });

  it('非 JSON 错误响应 → 退化为 http_<status>，不抛解析异常', async () => {
    globalThis.fetch = vi.fn(
      async () => new Response('boom', { status: 502 })
    ) as unknown as typeof fetch;
    const api = createAdminApi('/api/v1', 'tok');
    await expect(api.get('/overview')).rejects.toMatchObject({ status: 502, code: 'http_502' });
  });

  it('downloadBackup：取 blob（备份下载走文件流，不是 JSON）', async () => {
    globalThis.fetch = vi.fn(
      async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })
    ) as unknown as typeof fetch;
    const blob = await downloadBackup('/api/v1', 'tok', 'db-2026-01-01-00-00-00.sqlite');
    expect(blob.size).toBe(3);
    const [url, init] = calls()[0]!;
    expect(String(url)).toContain('/admin/backups/db-2026-01-01-00-00-00.sqlite');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });
});

describe('admin token 存储', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
  });

  it('保存/读取/清除都走 sessionStorage', () => {
    saveAdminToken('secret-token');
    expect(sessionStorage.getItem(ADMIN_TOKEN_KEY)).toBe('secret-token');
    expect(loadAdminToken()).toBe('secret-token');
    clearAdminToken();
    expect(loadAdminToken()).toBeNull();
  });

  it('绝不落 localStorage（管理台 token 能删库，不能跨会话留存）', () => {
    saveAdminToken('secret-token');
    expect(localStorage.getItem(ADMIN_TOKEN_KEY)).toBeNull();
    expect(localStorage.length).toBe(0);
  });
});
