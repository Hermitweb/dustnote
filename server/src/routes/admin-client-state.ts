/**
 * 管理台：跨端功能配置/操作状态（服务端修改入口）
 *
 * GET   /api/v1/admin/users/:id/client-state  读取用户文档
 * PATCH /api/v1/admin/users/:id/client-state  { baseVersion?, settings?, state? }
 *   - 无需 baseVersion（管理台可覆盖）；带 baseVersion 时仍做乐观锁校验
 *   - 成功落库后经 WS state_changed 广播，客户端立即拉取
 */
import { Router } from 'express';
import { recordAudit } from './audit.js';
import {
  ClientStateConflictError,
  ClientStatePatchSchema,
  getClientStateForAdmin,
  patchClientStateForAdmin,
} from '../services/client-state.js';

export const adminClientStateRouter = Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

adminClientStateRouter.get('/admin/users/:id/client-state', (req, res) => {
  const rawId = req.params.id ?? '';
  if (!UUID_RE.test(rawId)) {
    res.status(400).json({ error: 'invalid_id' });
    return;
  }
  const doc = getClientStateForAdmin(rawId);
  if (!doc) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.json(doc);
});

adminClientStateRouter.patch('/admin/users/:id/client-state', (req, res) => {
  const rawId = req.params.id ?? '';
  if (!UUID_RE.test(rawId)) {
    res.status(400).json({ error: 'invalid_id' });
    return;
  }
  const parsed = ClientStatePatchSchema.safeParse(req.body);
  if (!parsed.success || (parsed.data.settings === undefined && parsed.data.state === undefined)) {
    res.status(400).json({ error: 'invalid_body' });
    return;
  }
  const { baseVersion, settings, state } = parsed.data;
  try {
    const doc = patchClientStateForAdmin(
      rawId,
      {
        ...(settings !== undefined ? { settings } : {}),
        ...(state !== undefined ? { state } : {}),
      },
      { ...(baseVersion !== undefined ? { baseVersion } : {}) }
    );
    if (!doc) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    recordAudit(
      {
        event: 'admin.client_state_updated',
        userId: null,
        meta: { targetUserId: rawId, version: doc.version },
      },
      req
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
