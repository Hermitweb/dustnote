/**
 * shared/export-names.ts + dateStamp 单测 —— 导出文件名跨端一致
 */
import { describe, it, expect } from 'vitest';
import {
  backupFileName,
  accountFileName,
  notesArchiveFileName,
  diagnosticsFileName,
  ENV_FILE_NAME,
} from './export-names.js';
import { dateStamp } from './time-format.js';

describe('dateStamp', () => {
  it('返回 YYYY-MM-DD', () => {
    expect(dateStamp(new Date('2026-11-14T01:02:03.000Z'))).toBe('2026-11-14');
  });
});

describe('导出文件名', () => {
  it('备份文件名带日期', () => {
    expect(backupFileName('2026-11-14')).toBe('dustnote-backup-2026-11-14.json');
  });

  it('账户文件名可带 userId', () => {
    expect(accountFileName('2026-11-14')).toBe('dustnote-account-2026-11-14.json');
    expect(accountFileName('2026-11-14', 'u-1')).toBe('dustnote-account-u-1-2026-11-14.json');
  });

  it('笔记归档扩展名可切换（web zip / 小程序 md）', () => {
    expect(notesArchiveFileName('2026-11-14')).toBe('dustnote-notes-2026-11-14.zip');
    expect(notesArchiveFileName('2026-11-14', 'md')).toBe('dustnote-notes-2026-11-14.md');
  });

  it('诊断包文件名带日期', () => {
    expect(diagnosticsFileName('2026-11-14')).toBe('dustnote-diagnostics-2026-11-14.json');
  });

  it('环境迁移文件名无日期', () => {
    expect(ENV_FILE_NAME).toBe('dustnote-env.json');
  });
});
