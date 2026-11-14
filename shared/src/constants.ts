/**
 * 跨端共用的业务常量。
 *
 * 放在这里的理由：同一条规则曾在四端各写一份（server / web / mobile /
 * 小程序），任何一端调整都会让同一个产品在不同端表现不一致。新增常量前
 * 先确认它是否真的跨端——只在一端成立的规则留在那一端更诚实。
 */

/** 文件夹最大嵌套深度（一级=1，二级=2，禁止三级文件夹） */
export const MAX_FOLDER_DEPTH = 2;

/** 主密码最小长度（注册 / 改密 / 恢复码重置共用同一规则） */
export const MIN_PASSWORD_LENGTH = 6;

/**
 * 密码强度分档的长度阈值：达到 medium / strong 所需的字符数。
 * 三端强度条档位不同，但「12 位算中等、16 位算强」是同一条产品规则。
 */
export const PASSWORD_TIER_THRESHOLDS = {
  medium: 12,
  strong: 16,
} as const;

/**
 * 自动锁屏可选分钟数（0 = 从不）。
 * 文档 §7：默认空闲 15 分钟，可在 5/15/30/60 与「永不」之间选择。
 * web 与小程序此前各写一份且集合不同（小程序多出 1/10、缺 15/60），
 * 同一个设置在两端给出不同选项，这里收敛成一份。
 */
export const AUTO_LOCK_OPTIONS = [0, 5, 15, 30, 60] as const;

/** 自动锁屏默认分钟数（文档 §7） */
export const DEFAULT_AUTO_LOCK_MINUTES = 15;
