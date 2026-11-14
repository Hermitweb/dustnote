/**
 * 移动端斜杠命令
 */

import type { IconName } from '@dustnote/shared';
import i18n from './i18n';

export interface SlashCommand {
  id: string;
  /** 词典 key：文案在渲染时按当前语言取词，切换语言后无需重建列表 */
  labelKey: string;
  icon: IconName;
  insert: string;
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { id: 'date', labelKey: 'slash.date', icon: 'calendar', insert: '{{date}}' },
  { id: 'datetime', labelKey: 'slash.datetime', icon: 'clock', insert: '{{date}} {{time}}' },
  { id: 'heading', labelKey: 'slash.heading', icon: 'note', insert: '## ' },
  { id: 'list', labelKey: 'slash.list', icon: 'clipboard', insert: '- ' },
  { id: 'todo', labelKey: 'slash.todo', icon: 'check', insert: '- [ ] ' },
  { id: 'code', labelKey: 'slash.code', icon: 'desktop', insert: '```\n\n```' },
  { id: 'quote', labelKey: 'slash.quote', icon: 'quote', insert: '> ' },
  { id: 'divider', labelKey: 'slash.divider', icon: 'minus', insert: '\n---\n' },
  {
    id: 'table',
    labelKey: 'slash.table',
    icon: 'overview',
    insert: '| {{c1}} | {{c2}} | {{c3}} |\n| --- | --- | --- |\n| | | |',
  },
  { id: 'link', labelKey: 'slash.link', icon: 'link', insert: '[[' },
];

/** 取当前语言的命令名（供渲染与过滤共用，避免两处各写一套取词） */
export function slashLabel(cmd: SlashCommand): string {
  return i18n.t(cmd.labelKey);
}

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

export function filterSlashCommands(query: string): SlashCommand[] {
  const q = query.toLowerCase();
  if (!q) return SLASH_COMMANDS;
  return SLASH_COMMANDS.filter(
    (cmd) => slashLabel(cmd).toLowerCase().includes(q) || cmd.id.includes(q)
  );
}
