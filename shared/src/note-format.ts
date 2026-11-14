/**
 * 笔记 Markdown 互换格式（miniprogram ⇄ 安卓）
 *
 * 两端互导同一份文本：`# 标题` + 正文 + `> #tags:#a #b` + `---` 分隔。
 * 此前两端各写一份正则，标记写死成中文「标签：」——英文界面导出的文件里
 * 仍然带着中文标记；而且一端改了格式另一端不会有任何报错，只会静默丢标签。
 *
 * 这里把标记与解析收成单一实现，并**向下兼容**历史文件里的两种旧标记
 * （`> 标签：` / `> Tags:`）：用户已经导出的备份不能突然读不出标签。
 */

/** 导出时写入的标签行标记。语言无关——跨端互换不该依赖某一端的界面语言。 */
export const NOTE_TAG_MARKER = '#tags:';

const TAG_LINE_RE = />\s*(?:#tags|标签|Tags)\s*[：:]\s*(.+)/i;
const TAG_LINE_STRIP_RE = />\s*(?:#tags|标签|Tags)\s*[：:].+\n?/i;

/** 拼出标签行（无标签返回空串，调用方直接拼在正文后面） */
export function buildNoteTagLine(tags: readonly string[]): string {
  if (tags.length === 0) return '';
  return `\n\n> ${NOTE_TAG_MARKER}${tags.map((t) => `#${t}`).join(' ')}`;
}

/**
 * 从正文里取出标签行，返回标签与去掉标签行的正文。
 * 没有标签行时原样返回（clean === body）。
 */
export function splitNoteTagLine(body: string): { tags: string[]; clean: string } {
  const m = TAG_LINE_RE.exec(body);
  if (!m) return { tags: [], clean: body };
  const tags = m[1]!
    .split(/\s+/)
    .map((x) => x.replace(/^#/, ''))
    .filter(Boolean);
  return { tags, clean: body.replace(TAG_LINE_STRIP_RE, '').trim() };
}
