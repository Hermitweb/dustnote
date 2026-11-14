/**
 * 标签 API（明文，不加密）
 *
 * 调用方说明（避免把这套 API 误当成客户端标签体系）：
 * - GET /tags、POST /tags、DELETE /tags/:id 由 client-core 的
 *   remote-repository 使用（在线列表展示 / 标签 CRUD）。
 * - POST|DELETE /note-tags 目前没有客户端调用方：客户端标签是笔记明文里的
 *   `tags: string[]`（E2EE 下随笔记同步），与服务端 tags / note_tags 表是
 *   两套模型。此处保留给服务端标签体系与未来的管理端；接入客户端需先统一
 *   标签数据模型，属功能变更而非修复。也因此 GET /tags 的 count 依赖
 *   note_tags，当前恒为 0——客户端标签计数一律由明文 tags 本地统计。
 */

import { Router } from 'express';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { getDb } from '../db.js';
import type { AuthUser } from '../middleware/auth.js';

export const tagsRouter = Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TagSchema = z.object({
  name: z.string().min(1).max(32),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
});

tagsRouter.get('/tags', (req, res) => {
  const user = req.user as AuthUser;
  const db = getDb();
  const rows = db
    .prepare(
      `
    SELECT t.id, t.name, t.color, COUNT(n.id) AS count
    FROM tags t
    LEFT JOIN note_tags nt ON t.id = nt.tag_id
    LEFT JOIN notes n ON n.id = nt.note_id AND n.deleted_at IS NULL
    WHERE t.user_id = ?
    GROUP BY t.id
    ORDER BY count DESC, t.name
  `
    )
    .all(user.userId) as { id: string; name: string; color: string | null; count: number }[];
  res.json({ tags: rows });
});

tagsRouter.post('/tags', (req, res) => {
  const user = req.user as AuthUser;
  const parsed = TagSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_body' });
    return;
  }
  const id = randomUUID();
  const db = getDb();
  try {
    db.prepare(
      `
      INSERT INTO tags (id, user_id, name, color) VALUES (?, ?, ?, ?)
    `
    ).run(id, user.userId, parsed.data.name, parsed.data.color ?? null);
    res.status(201).json({ id });
  } catch (err) {
    res.status(409).json({ error: 'tag_exists' });
  }
});

tagsRouter.delete('/tags/:id', (req, res) => {
  const user = req.user as AuthUser;
  const id = req.params.id;
  if (!id || !UUID_RE.test(id)) {
    res.status(400).json({ error: 'missing_id' });
    return;
  }
  const db = getDb();
  const r = db.prepare(`DELETE FROM tags WHERE id = ? AND user_id = ?`).run(id, user.userId);
  if (r.changes === 0) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.json({ ok: true });
});

/** 给笔记打标签 / 取消标签 */
const NoteTagSchema = z.object({
  noteId: z.string().uuid(),
  tagId: z.string().uuid(),
});

tagsRouter.post('/note-tags', (req, res) => {
  const user = req.user as AuthUser;
  const parsed = NoteTagSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_body' });
    return;
  }
  const db = getDb();
  // 确认 note 与 tag 属于同一 user
  const note = db
    .prepare('SELECT 1 FROM notes WHERE id = ? AND user_id = ?')
    .get(parsed.data.noteId, user.userId);
  const tag = db
    .prepare('SELECT 1 FROM tags WHERE id = ? AND user_id = ?')
    .get(parsed.data.tagId, user.userId);
  if (!note || !tag) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  try {
    db.prepare('INSERT INTO note_tags (note_id, tag_id) VALUES (?, ?)').run(
      parsed.data.noteId,
      parsed.data.tagId
    );
    res.status(201).json({ ok: true });
  } catch {
    res.status(409).json({ error: 'already_tagged' });
  }
});

tagsRouter.delete('/note-tags', (req, res) => {
  const user = req.user as AuthUser;
  const parsed = NoteTagSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_body' });
    return;
  }
  const db = getDb();
  // 纵深防御：与 POST 侧一致，同时校验 note 与 tag 均属于当前用户，
  // 避免未来数据迁移/共享引入跨用户关联行时被越权删除
  db.prepare(
    `
    DELETE FROM note_tags
    WHERE note_id = ? AND tag_id = ?
      AND note_id IN (SELECT id FROM notes WHERE user_id = ?)
      AND tag_id IN (SELECT id FROM tags WHERE user_id = ?)
  `
  ).run(parsed.data.noteId, parsed.data.tagId, user.userId, user.userId);
  res.json({ ok: true });
});
