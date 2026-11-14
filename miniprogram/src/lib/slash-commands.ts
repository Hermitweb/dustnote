/**
 * 小程序斜杠命令（端胶水）
 *
 * 命令表已收敛到 @dustnote/shared（shared/src/slash-commands.ts，三端唯一一份）。
 * 此前三端各抄一份，**这一份少了 `table`**——三端同一动作，小程序用户就是没有。
 * 这里只负责把自研 t() 的取词注入进去。
 */

import { t } from './i18n';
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
  return t(cmd.labelKey);
}

/** 占位符替换（列名文案由 shared 的表注入取词） */
export function resolveSlashCommand(insert: string): string {
  return resolveShared(insert, (key) => t(key));
}

export function filterSlashCommands(query: string): SlashCommand[] {
  return filterShared(query, slashLabel);
}
