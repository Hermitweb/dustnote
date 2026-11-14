/**
 * 导出文件名（四端同一套命名）
 *
 * 为什么单独一个模块：备份 / 账户 / 笔记归档 / 诊断包的文件名此前在
 * web、mobile、小程序、server 各拼一遍字符串，prefix 或日期格式任何一处
 * 手滑都会让用户拿到名字对不上的文件。这里把规则收成纯函数，调用方只传
 * 日期（默认今天）与少量差异项（账户文件名带 userId、笔记归档带扩展名）。
 */
import { dateStamp } from './time-format.js';

/** 模式迁移向导的导出文件名（web 专属，无日期） */
export const ENV_FILE_NAME = 'dustnote-env.json';

export function backupFileName(date: string = dateStamp()): string {
  return `dustnote-backup-${date}.json`;
}

export function accountFileName(date: string = dateStamp(), userId?: string): string {
  return userId ? `dustnote-account-${userId}-${date}.json` : `dustnote-account-${date}.json`;
}

export function notesArchiveFileName(
  date: string = dateStamp(),
  ext: 'zip' | 'md' = 'zip'
): string {
  return `dustnote-notes-${date}.${ext}`;
}

export function diagnosticsFileName(date: string = dateStamp()): string {
  return `dustnote-diagnostics-${date}.json`;
}
