/**
 * 预设模板 seed ↔ shared PRESET_TEMPLATES 口径一致性门禁
 *
 * 背景：seed 只在迁移里跑一次,改共享端的 PRESET_TEMPLATES 不会同步到已装机器,
 * 而两端漂移会让同一预设在不同端呈现不同内容/图标（审计发现过：条数差一条、
 * tpl-project 正文差一个空行、icon 一边是 lucide 名一边是 emoji）。
 * 这里用真实迁移在内存库里跑一遍,逐字段对齐。
 */
import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { PRESET_TEMPLATES } from '@dustnote/shared';
import { migrations } from './migrations.js';

function seededDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  for (const m of migrations) m.up(db);
  return db;
}

describe('预设模板 seed ↔ shared PRESET_TEMPLATES', () => {
  it('条数、顺序、id 完全一致', () => {
    const db = seededDb();
    const rows = db
      .prepare(`SELECT id, sort_order FROM templates WHERE is_preset = 1 ORDER BY sort_order ASC`)
      .all() as Array<{ id: string; sort_order: number }>;
    db.close();

    expect(rows.map((r) => r.id)).toEqual(PRESET_TEMPLATES.map((t) => t.id));
  });

  it('category / icon / content 逐字节一致（防止渲染与文案漂移）', () => {
    const db = seededDb();
    const rows = db
      .prepare(`SELECT * FROM templates WHERE is_preset = 1 ORDER BY sort_order ASC`)
      .all() as Array<{
      id: string;
      name: string;
      description: string;
      category: string;
      icon: string;
      content: string;
      sort_order: number;
    }>;
    db.close();

    expect(rows).toHaveLength(PRESET_TEMPLATES.length);
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      const tpl = PRESET_TEMPLATES[i]!;
      expect(row.id).toBe(tpl.id);
      expect(row.name).toBe(tpl.name);
      expect(row.description).toBe(tpl.description);
      expect(row.category).toBe(tpl.category);
      expect(row.icon).toBe(tpl.icon);
      expect(row.content).toBe(tpl.content);
      expect(row.sort_order).toBe(tpl.sortOrder);
    }
  });

  it('icon 必须是图标体系内的名字，不是 emoji（emoji 会被当文本渲染）', () => {
    // eslint-disable-next-line no-control-regex
    const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
    for (const tpl of PRESET_TEMPLATES) {
      expect(emoji.test(tpl.icon), `${tpl.id} icon 含 emoji: ${tpl.icon}`).toBe(false);
    }
  });
});
