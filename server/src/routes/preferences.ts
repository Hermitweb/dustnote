/**
 * 用户偏好设置 API
 */

import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db.js';
import type { AuthUser } from '../middleware/auth.js';

export const preferencesRouter = Router();

const PrefsSchema = z.object({
  theme: z
    .enum([
      'mint-dawn',
      'mist-blue',
      'dusk-forest',
      'caramel-warm',
      'sakura-pink',
      'minimal-white',
      'liquid-glass',
    ])
    .optional(),
  mode: z.enum(['light', 'dark', 'auto']).optional(),
  /**
   * `lxgw`（霞鹜文楷）是**已下线的历史值**：客户端曾经能选它，但仓库里没有对应
   * 字体文件，选了也不会生效，四端已一并移除。这里保留它是为了不让存量的
   * `font = 'lxgw'` 行在客户端回写时被 400 掉——存储层对历史值宽容，
   * 展示层（客户端）会按 normalizeFont 回落到 system。
   */
  font: z.enum(['system', 'manrope', 'lxgw']).optional(),
  density: z.enum(['comfortable', 'standard', 'compact']).optional(),
  autoLock: z.number().int().min(0).max(1440).optional(),
  language: z.enum(['zh-CN', 'en']).optional(),
});

preferencesRouter.get('/preferences', (req, res) => {
  const user = req.user as AuthUser;
  const db = getDb();
  let row = db.prepare(`SELECT * FROM preferences WHERE user_id = ?`).get(user.userId) as
    | {
        theme: string;
        mode: string;
        font: string;
        density: string;
        auto_lock: number;
        language: string;
      }
    | undefined;
  if (!row) {
    db.prepare(`INSERT INTO preferences (user_id) VALUES (?)`).run(user.userId);
    row = {
      theme: 'liquid-glass',
      mode: 'auto',
      font: 'system',
      density: 'standard',
      auto_lock: 15,
      language: 'zh-CN',
    };
  }
  res.json({
    theme: row.theme,
    mode: row.mode,
    font: row.font,
    density: row.density,
    autoLock: row.auto_lock,
    language: row.language,
  });
});

preferencesRouter.patch('/preferences', (req, res) => {
  const user = req.user as AuthUser;
  const parsed = PrefsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_body' });
    return;
  }
  const db = getDb();
  // 确保 row 存在
  db.prepare(`INSERT OR IGNORE INTO preferences (user_id) VALUES (?)`).run(user.userId);

  const map: Record<string, string> = {
    theme: 'theme',
    mode: 'mode',
    font: 'font',
    density: 'density',
    autoLock: 'auto_lock',
    language: 'language',
  };
  const updates: string[] = [];
  const params: unknown[] = [];
  for (const [k, v] of Object.entries(parsed.data)) {
    const col = map[k];
    if (col) {
      updates.push(`${col} = ?`);
      params.push(v);
    }
  }
  if (updates.length === 0) {
    res.json({ ok: true });
    return;
  }
  updates.push('updated_at = ?');
  params.push(new Date().toISOString());
  params.push(user.userId);
  db.prepare(`UPDATE preferences SET ${updates.join(', ')} WHERE user_id = ?`).run(...params);
  res.json({ ok: true });
});
