/**
 * 斜杠命令表 —— 三端唯一一份
 *
 * 此前 web / mobile / miniprogram 各抄了一份命令表，已经漂移：小程序少了
 * `table`（三端同一动作，用户在小屏幕上就是没有）。命令的**内容**是产品定义，
 * 与平台无关，所以收敛到这里；各端只保留「取词」这一层胶水
 * （`slashLabel` / `resolveSlashCommand` 的 i18n 注入）。
 */

import type { IconName } from './icons.js';

export interface SlashCommand {
  id: string;
  /** 命令名词典 key */
  labelKey: string;
  /** 说明词典 key */
  descKey: string;
  icon: IconName;
  /** 插入的内容（支持 {{date}}、{{time}}、{{c1..c3}} 占位符） */
  insert: string;
}

export const SLASH_COMMANDS: SlashCommand[] = [
  {
    id: 'date',
    labelKey: 'slash.date',
    descKey: 'slash.desc_date',
    icon: 'calendar',
    insert: '{{date}}',
  },
  {
    id: 'datetime',
    labelKey: 'slash.datetime',
    descKey: 'slash.desc_datetime',
    icon: 'clock',
    insert: '{{date}} {{time}}',
  },
  {
    id: 'heading',
    labelKey: 'slash.heading',
    descKey: 'slash.desc_heading',
    icon: 'note',
    insert: '## ',
  },
  {
    id: 'list',
    labelKey: 'slash.list',
    descKey: 'slash.desc_list',
    icon: 'clipboard',
    insert: '- ',
  },
  {
    id: 'todo',
    labelKey: 'slash.todo',
    descKey: 'slash.desc_todo',
    icon: 'check',
    insert: '- [ ] ',
  },
  {
    id: 'code',
    labelKey: 'slash.code',
    descKey: 'slash.desc_code',
    icon: 'desktop',
    insert: '```\n\n```',
  },
  {
    id: 'quote',
    labelKey: 'slash.quote',
    descKey: 'slash.desc_quote',
    icon: 'quote',
    insert: '> ',
  },
  {
    id: 'divider',
    labelKey: 'slash.divider',
    descKey: 'slash.desc_divider',
    icon: 'minus',
    insert: '\n---\n',
  },
  {
    id: 'table',
    labelKey: 'slash.table',
    descKey: 'slash.desc_table',
    icon: 'overview',
    insert: '| {{c1}} | {{c2}} | {{c3}} |\n| --- | --- | --- |\n| | | |',
  },
  { id: 'link', labelKey: 'slash.link', descKey: 'slash.desc_link', icon: 'link', insert: '[[' },
];

/**
 * 占位符替换。`t` 由各端注入：列名的文案键（slash.col1..3）在三端词典里都有，
 * 但取词函数不同（web/mobile 是 i18next 实例，小程序是自研 t）。
 */
export function resolveSlashCommand(insert: string, t: (key: string) => string): string {
  const now = new Date();
  const date = now.toISOString().split('T')[0]!;
  const time = now.toTimeString().split(' ')[0]!.slice(0, 5);
  return insert
    .replace(/\{\{date\}\}/g, date)
    .replace(/\{\{time\}\}/g, time)
    .replace(/\{\{c1\}\}/g, t('slash.col1'))
    .replace(/\{\{c2\}\}/g, t('slash.col2'))
    .replace(/\{\{c3\}\}/g, t('slash.col3'));
}

/** 按命令名或 id 过滤；`labelOf` 由各端注入（文案随当前语言） */
export function filterSlashCommands(
  query: string,
  labelOf: (cmd: SlashCommand) => string
): SlashCommand[] {
  const q = query.toLowerCase();
  if (!q) return SLASH_COMMANDS;
  return SLASH_COMMANDS.filter(
    (cmd) => labelOf(cmd).toLowerCase().includes(q) || cmd.id.includes(q)
  );
}
