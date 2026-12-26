/**
 * 运维管理台鉴权
 *
 * 与 authMiddleware 并列的第二条通道：管理台端点挂在 /api/v1/admin/*，
 * 不经过用户 JWT，改吃独立的 ADMIN_TOKEN（Bearer）。
 *
 * 为什么不复用 JWT：管理台的操作（列全部用户、吊销设备、删备份/账户、
 * 看审计）跨越了「用户只能看自己」的边界。用某个账号的 token 承载它，
 * 等于把管理员权限绑在那个账号上：账号注销 → 失去管理能力；
 * 且每次调用都带着可访问该用户数据的 token，权限语义是错的。
 *
 * 细节：
 * - 未配置 ADMIN_TOKEN → 503（管理台关闭），不返回 401：401 会让人以为
 *   「换个 token 就能进」，而实际上服务端没有开启这个功能。
 * - timingSafeEqual 防时序侧信道；长度不同时先补齐再比，避免提前返回。
 * - 失败也记审计日志（与登录失败同口径），但**不**走账号锁定：
 *   管理台没有「账号」可锁，锁定只会让排障时的多次手误变成拒绝服务。
 */
import type { Request, Response, NextFunction } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { config } from '../env.js';
import { logger } from '../logger.js';
import { recordAudit } from '../routes/audit.js';

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  const len = Math.max(ba.length, bb.length);
  const paddedA = Buffer.alloc(len);
  const paddedB = Buffer.alloc(len);
  ba.copy(paddedA);
  bb.copy(paddedB);
  return timingSafeEqual(paddedA, paddedB);
}

export function adminAuthMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'OPTIONS') return next();
  const token = config.adminToken;
  if (!token) {
    res.status(503).json({
      error: 'admin_disabled',
      message: '管理台未启用：请在服务端设置 ADMIN_TOKEN',
    });
    return;
  }
  const auth = req.header('Authorization');
  const given = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!given || !safeEqual(given, token)) {
    logger.warn({ path: req.path }, '管理台鉴权失败');
    try {
      recordAudit(
        { event: 'admin.auth_failed', userId: null, deviceId: null, meta: { path: req.path } },
        req
      );
    } catch {
      /* 审计失败不阻塞拒绝响应 */
    }
    res.status(401).json({ error: 'admin_unauthorized', message: '管理台 token 无效' });
    return;
  }
  next();
}
