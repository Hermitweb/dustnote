/**
 * 斜杠命令系统
 *
 * 在编辑器中输入 `/` 时弹出命令菜单，快速插入内容。
 * 文案一律走词典 key，渲染时按当前语言取词，切换语言无需重建列表。
 */

import type { IconName } from '@dustnote/shared';
import i18n from './i18n';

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
  {
    id: 'link',
    labelKey: 'slash.link',
    descKey: 'slash.desc_link',
    icon: 'link',
    insert: '[[',
  },
];

/** 取当前语言的命令名（供渲染与过滤共用，避免两处各写一套取词） */
export function slashLabel(cmd: SlashCommand): string {
  return i18n.t(cmd.labelKey);
}

/** 取当前语言的命令说明 */
export function slashDescription(cmd: SlashCommand): string {
  return i18n.t(cmd.descKey);
}

/**
 * 处理斜杠命令占位符替换
 */
export function resolveSlashCommand(insert: string): string {
  const now = new Date();
  const date = now.toISOString().split('T')[0]!;
  const time = now.toTimeString().split(' ')[0]!.slice(0, 5);
  return insert
    .replace(/\{\{date\}\}/g, date)
    .replace(/\{\{time\}\}/g, time)
    .replace(/\{\{c1\}\}/g, i18n.t('slash.col1'))
    .replace(/\{\{c2\}\}/g, i18n.t('slash.col2'))
    .replace(/\{\{c3\}\}/g, i18n.t('slash.col3'));
}

/**
 * 过滤斜杠命令列表
 */
export function filterSlashCommands(query: string): SlashCommand[] {
  const q = query.toLowerCase();
  if (!q) return SLASH_COMMANDS;
  return SLASH_COMMANDS.filter(
    (cmd) => slashLabel(cmd).toLowerCase().includes(q) || cmd.id.includes(q)
  );
}
