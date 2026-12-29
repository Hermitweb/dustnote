/**
 * 跨端功能配置与操作状态 API
 *
 * GET   /api/v1/client-state  读取当前用户文档（version / settings / state / updatedAt / updatedBy）
 * PATCH /api/v1/client-state  { baseVersion?, settings?, state? } 乐观锁合并写入
 *   - baseVersion 与当前版本不一致 → 409 { error: 'version_mismatch', current }
 *   - 成功后经 WS state_changed 通知同账号其他端立即拉取
 */
import { Router } from 'express';
import type { AuthUser } from '../middleware/auth.js';
import {
  ClientStateConflictError,
  ClientStatePatchSchema,
  getClientState,
  patchClientState,
} from '../services/client-state.js';

export const clientStateRouter = Router();

clientStateRouter.get('/client-state', (req, res) => {
  const user = req.user as AuthUser;
  res.json(getClientState(user.userId));
});

clientStateRouter.patch('/client-state', (req, res) => {
  const user = req.user as AuthUser;
  const parsed = ClientStatePatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_body' });
    return;
  }
  const { baseVersion, settings, state } = parsed.data;
  if (settings === undefined && state === undefined) {
    res.status(400).json({ error: 'invalid_body' });
    return;
  }
  // updatedBy = 设备 id（X-Client-Device-Id），客户端据此识别自身广播回环
  const updatedBy = req.header('X-Client-Device-Id')?.slice(0, 64) || 'client';
  try {
    const doc = patchClientState(
      user.userId,
      {
        ...(settings !== undefined ? { settings } : {}),
        ...(state !== undefined ? { state } : {}),
      },
      { ...(baseVersion !== undefined ? { baseVersion } : {}), updatedBy }
    );
    res.json(doc);
  } catch (err) {
    if (err instanceof ClientStateConflictError) {
      res.status(409).json({ error: 'version_mismatch', current: err.current });
      return;
    }
    throw err;
  }
});
