/**
 * DustNote 共享层入口
 */

export * from './time-format.js';
// 导出文件名（备份 / 账户 / 笔记归档 / 诊断包）——四端同一套命名
export * from './export-names.js';

// 跨端业务常量（同一规则只写一份，见文件头说明）
export * from './constants.js';

export * from './version.js';
export * from './update-check.js';
export * from './types.js';
// 跨端功能配置与操作状态（服务端 /client-state 文档 + 补丁/冲突重放纯函数）
export * from './client-state.js';
export * from './crypto.js';
export * from './api.js';
// v2.0.0 单机/联机双模式
export * from './repository.js';
export * from './local-auth.js';
// v2.1.0 模板系统
export * from './templates.js';
// 首次使用种子内容（文件夹名 / 引导笔记）
export * from './default-content.js';
// 跨端共用工具（内网地址判定等）——单一实现,避免各端语义漂移
export * from './net-utils.js';
// 服务端错误码 → i18n key 映射（客户端统一取词,不再硬匹配中文文案）
export * from './error-codes.js';
// 动效令牌（§3.3）：四端共用的唯一一份时长与曲线，CSS 侧由 ui:check 断言与此一致
export * from './motion.js';
// 排版偏好（字体 / 密度档位与数值）：四端共用，避免同一设置在三端各写一份
export * from './typography.js';
// 图标名字表（三端同名同图，图形源 = lucide）
export * from './icons.js';
export * from './illustrations.js';
// 主题 token 生成器与种子表（UI 阶段 1.2 / 1.3，四端共用单一真相源）
export * from './theme-engine.js';
export * from './theme-seeds.js';
// 模式切换迁移的策略层（账本/轮数门禁/清槽判定）——三端单一实现,可单测
export * from './migration.js';
// 备份形状识别与归一化（跨端互导）——web/mobile/小程序共用同一套判定
export * from './backup-format.js';

export * from './slash-commands.js';
// 笔记 Markdown 互换格式（miniprogram ⇄ 安卓）——标记与解析单一实现，兼容历史文件
export * from './note-format.js';
// 桌面端注入 window 的原生能力契约（web 与桌面共用一份类型，见文件头说明）
export * from './desktop-bridges.js';
