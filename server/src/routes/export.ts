/**
 * 导入 / 导出 API
 *
 * 导出：服务端把密文打成 JSON/MD/HTML 各种格式
 * 导入：客户端上传 .txt / .md / .docx，服务端只做格式检测不解析（解析在客户端做）
 *
 * 由于密文模型，导出实际是把单条笔记的密文 + 必要的元数据打包
 * "明文导出"只能由客户端先解密再用客户端能力
 *
 * 调用方说明：
 * - 客户端已有等价的本地导出能力（repo.exportBackup / 各端设置页的
 *   「导出备份」），不需要经过服务端；/account/export 则是 GDPR 数据
 *   可携带入口，三端设置页均已接线。
 * - GET /export/notes/:id 与 GET /export/backup 保留用于服务端侧的单条
 *   迁移/调试与备份格式兼容（shared/backup-format.ts 的形状 3）。
 */

import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db.js';
import type { AuthUser } from '../middleware/auth.js';
import { logger } from '../logger.js';

export const exportRouter = Router();

const ExportQuerySchema = z.object({
  format: z.enum(['json', 'md', 'html']).default('json'),
});

/** 导出单条笔记（密文格式 + 元数据） */
exportRouter.get('/export/notes/:id', (req, res) => {
  const user = req.user as AuthUser;
  const id = req.params.id;
  // id 参与 Content-Disposition 文件名拼接，必须校验为 UUID，
  // 防止 %22/%0d%0a 等 URL 编码字符破坏响应头格式 / 触发 setHeader 500
  if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    res.status(400).json({ error: 'invalid_id' });
    return;
  }
  const parsed = ExportQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_query' });
    return;
  }

  const db = getDb();
  const note = db
    .prepare(
      `
    SELECT id, ciphertext, key_version, is_pinned, is_favorite, version,
           client_updated_at, server_updated_at
    FROM notes WHERE id = ? AND user_id = ?
  `
    )
    .get(id, user.userId) as
    | {
        id: string;
        ciphertext: string;
        key_version: number;
        is_pinned: number;
        is_favorite: number;
        version: number;
        client_updated_at: string;
        server_updated_at: string;
      }
    | undefined;
  if (!note) {
    res.status(404).json({ error: 'not_found' });
    return;
  }

  if (parsed.data.format === 'json') {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="dustnote-${id}.json"`);
    res.send(
      JSON.stringify(
        {
          format: 'dustnote.v1',
          note: {
            id: note.id,
            ciphertext: JSON.parse(note.ciphertext) as unknown,
            keyVersion: note.key_version,
            isPinned: !!note.is_pinned,
            isFavorite: !!note.is_favorite,
            version: note.version,
            clientUpdatedAt: note.client_updated_at,
            serverUpdatedAt: note.server_updated_at,
          },
        },
        null,
        2
      )
    );
    return;
  }

  // md / html 格式：客户端解密后用客户端能力导出
  // 此处返回提示信息
  res.status(501).json({
    error: 'unsupported_format',
    message: 'md/html 导出需在客户端解密后使用客户端能力，服务端仅支持加密 json 备份',
  });
});

/** 全量备份：所有笔记密文打包 */
exportRouter.get('/export/backup', (req, res) => {
  const user = req.user as AuthUser;
  const db = getDb();
  const notes = db
    .prepare(
      `
    SELECT id, ciphertext, key_version, is_pinned, is_favorite, deleted_at, version,
           client_updated_at, server_updated_at, folder_id
    FROM notes WHERE user_id = ?
    ORDER BY server_updated_at
  `
    )
    .all(user.userId) as {
    id: string;
    ciphertext: string;
    key_version: number;
    is_pinned: number;
    is_favorite: number;
    deleted_at: string | null;
    version: number;
    client_updated_at: string;
    server_updated_at: string;
    folder_id: string | null;
  }[];

  const folders = db
    .prepare(`SELECT id, name, parent_id, icon FROM folders WHERE user_id = ?`)
    .all(user.userId) as {
    id: string;
    name: string;
    parent_id: string | null;
    icon: string | null;
  }[];

  const tags = db
    .prepare(`SELECT id, name, color FROM tags WHERE user_id = ?`)
    .all(user.userId) as { id: string; name: string; color: string | null }[];

  res.setHeader('Content-Type', 'application/json');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="dustnote-backup-${new Date().toISOString().slice(0, 10)}.json"`
  );
  /**
   * 直接拼 JSON，不再「逐条 JSON.parse → 中间对象数组 → JSON.stringify(..., null, 2)」：
   * 大库（万级笔记）下中间对象与缩进副本会让内存峰值成倍放大。ciphertext 本身
   * 就是客户端写库的 envelope JSON 文本，原样嵌入即可保持响应结构不变
   * （parse + stringify 只是把它重新排了一遍，字段值完全等价）。
   */
  const parts: string[] = [
    '{"format":"dustnote-backup.v1",',
    `"exportedAt":${JSON.stringify(new Date().toISOString())},`,
    `"user":{"id":${JSON.stringify(user.userId)}},`,
    `"folders":${JSON.stringify(
      folders.map((f) => ({ id: f.id, name: f.name, parentId: f.parent_id, icon: f.icon }))
    )},`,
    `"tags":${JSON.stringify(tags.map((t) => ({ id: t.id, name: t.name, color: t.color })))},`,
    '"notes":[',
  ];
  let writtenNotes = 0;
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i]!;
    // ciphertext 必须是合法 JSON：否则整份备份会变成非法 JSON，这里显式校验并跳过
    if (!isValidJson(n.ciphertext)) continue;
    parts.push(
      `${writtenNotes === 0 ? '' : ','}{"id":${JSON.stringify(n.id)},"ciphertext":${n.ciphertext},"keyVersion":${n.key_version},"isPinned":${!!n.is_pinned},"isFavorite":${!!n.is_favorite},"deletedAt":${JSON.stringify(n.deleted_at)},"version":${n.version},"clientUpdatedAt":${JSON.stringify(n.client_updated_at)},"serverUpdatedAt":${JSON.stringify(n.server_updated_at)},"folderId":${JSON.stringify(n.folder_id)}}`
    );
    writtenNotes += 1;
  }
  parts.push(']}');
  res.send(parts.join(''));

  logger.info({ userId: user.userId, noteCount: notes.length }, '全量备份已导出');
});

/** ciphertext 是客户端写的 envelope JSON；嵌入响应前确认它不会破坏整体 JSON 结构 */
function isValidJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}
