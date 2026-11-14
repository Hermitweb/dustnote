/**
 * async 路由处理器包装器（全路由共用）
 *
 * Express 4 原生不捕获 async handler 的 rejection：一旦 async 路由里抛出而未
 * 就地吞掉，就会变成 unhandledRejection（Node 默认告警，严格模式下直接打断
 * 进程），客户端也永远收不到响应。这里把 rejected promise 转交 Express 的
 * `next`，由 app.ts 末尾的兜底 500 处理器统一收口。
 *
 * 此前只有 `auth.ts` 自带一份私有定义，`shares.ts` 的 async 路由与公开分享
 * 入口（`void handlePublicShareAccess(...)`）都没走包装，同一语义两套写法
 * （审计 S-L1）。现收敛为单一实现，新增 async 路由一律 import 这里。
 */

import type { NextFunction, Request, Response } from 'express';

export const asyncHandler =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res)).catch(next);
  };
