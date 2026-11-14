/**
 * web 侧备份模块 —— 实现已下沉到 @dustnote/shared（跨端单一判定）。
 *
 * 形状判定必须跨端一致：mobile / 小程序的导入侧用它区分「密文契约备份」与
 * 「web 明文备份」，避免把明文备份当密文写库（解密必失败且原始数据已被清空）。
 * 这里只保留再导出，调用点（ImportExportDialog）无需改动。
 */
export { detectBackup, toRepositoryBackup, restoreWebBackup } from '@dustnote/shared';
export type {
  DetectedBackup,
  WebBackupNote,
  WebBackupPayload,
  WebBackupRestoreSink,
} from '@dustnote/shared';
