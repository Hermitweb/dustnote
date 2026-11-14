/**
 * 斜杠命令（web 端胶水）
 *
 * 在编辑器中输入 `/` 时弹出命令菜单，快速插入内容。
 * 命令表本身是产品定义、与平台无关，已收敛到 @dustnote/shared
 * （shared/src/slash-commands.ts，三端唯一一份）——此前 web / 安卓 / 小程序
 * 各抄一份，小程序那份少了 `table`。这里只负责把 i18next 实例注入进去。
 */

import i18n from './i18n';
import {
  SLASH_COMMANDS,
  filterSlashCommands as filterShared,
  resolveSlashCommand as resolveShared,
  type SlashCommand,
} from '@dustnote/shared';

export type { SlashCommand };
export { SLASH_COMMANDS };

/** 取当前语言的命令名（供渲染与过滤共用，避免两处各写一套取词） */
export function slashLabel(cmd: SlashCommand): string {
  return i18n.t(cmd.labelKey);
}

/** 取当前语言的命令说明 */
export function slashDescription(cmd: SlashCommand): string {
  return i18n.t(cmd.descKey);
}

/** 占位符替换（列名文案由 shared 的表注入 i18n 取词） */
export function resolveSlashCommand(insert: string): string {
  return resolveShared(insert, (key) => i18n.t(key));
}

export function filterSlashCommands(query: string): SlashCommand[] {
  return filterShared(query, slashLabel);
}
