/**
 * CORS 白名单规则（SEC：生产不得放行 localhost）
 *
 * 打的是纯函数 allowedOriginsFor，不启动 app——规则本身简单，
 * 但放行错 origin 的后果是「本机任意网页跨域带 cookie」，值得钉住。
 */
import { describe, it, expect } from 'vitest';
import { allowedOriginsFor } from './app.js';

describe('allowedOriginsFor', () => {
  it('开发环境放行 localhost 开发端点', () => {
    const a = allowedOriginsFor({ nodeEnv: 'development', webOrigin: 'http://localhost:5173' });
    expect(a.has('http://localhost:5173')).toBe(true);
    expect(a.has('http://127.0.0.1:5173')).toBe(true);
    expect(a.has('http://localhost:1420')).toBe(true);
  });

  it('生产环境不放行 localhost 开发端点（含 webOrigin 恰好是 localhost 的情况）', () => {
    const a = allowedOriginsFor({ nodeEnv: 'production', webOrigin: 'http://localhost:5173' });
    expect(a.has('http://localhost:5173')).toBe(false);
    expect(a.has('http://127.0.0.1:5173')).toBe(false);
    expect(a.has('http://localhost:1420')).toBe(false);
  });

  it('生产环境放行显式配置的正式域名', () => {
    const a = allowedOriginsFor({ nodeEnv: 'production', webOrigin: 'https://notes.example.com' });
    expect(a.has('https://notes.example.com')).toBe(true);
  });

  it('任意环境都放行 Tauri 桌面端 origin', () => {
    for (const nodeEnv of ['development', 'production']) {
      const a = allowedOriginsFor({ nodeEnv, webOrigin: 'https://notes.example.com' });
      expect(a.has('tauri://localhost')).toBe(true);
      expect(a.has('https://tauri.localhost')).toBe(true);
      expect(a.has('http://tauri.localhost')).toBe(true);
    }
  });
});
