/**
 * 账号级密码错误锁定
 *
 * 策略（与 roadmap §M1 一致）：
 * - 连续 6 次密码错误 → 锁定该账号 15 分钟
 * - 锁定期间即使密码正确也拒绝登录
 * - 登录成功立即清零计数
 *
 * 这层是「账号级」锁定，与 app.ts 中「IP 级」express-rate-limit 互补：
 * - IP 限流：防止同一 IP 对多账号的分布式爆破
 * - 账号锁定：防止同一账号被定向爆破（即使攻击者换 IP）
 *
 * 纯函数设计：所有函数接收 state + 可选 now，返回新 state，
 * 不直接操作 DB，便于单元测试。auth 路由负责读写 DB 列
 * (failed_attempts / locked_until)。
 *
 * recordFailureAtomic 例外：它是并发安全的原子写入 helper，
 * 供 auth/shares 路由在「密码校验跨 await」的失败路径使用。
 */

import type { Database } from 'better-sqlite3';

import { config } from '../env.js';

// 阈值与时长走 env（MAX_FAILED_ATTEMPTS / LOCK_DURATION_MINUTES），
// 默认值与原硬编码一致；自托管可按需收紧或放宽，不必改源码。
export const MAX_FAILED_ATTEMPTS = config.maxFailedAttempts;
export const LOCK_DURATION_MS = config.lockDurationMinutes * 60 * 1000;

/** 账号锁定状态（对应 users 表的两列） */
export interface LockoutState {
  failedAttempts: number;
  /** 锁定截止时间（ISO 字符串），null = 未锁定 */
  lockedUntil: string | null;
}

/** 初始状态（新账号或成功登录后） */
export const CLEAN_STATE: LockoutState = { failedAttempts: 0, lockedUntil: null };

/**
 * 当前是否处于锁定状态。
 * now 参数允许测试注入时间；生产代码用默认 new Date()。
 */
export function isLocked(state: LockoutState, now: Date = new Date()): boolean {
  if (!state.lockedUntil) return false;
  return new Date(state.lockedUntil).getTime() > now.getTime();
}

/** 距离解锁还有多少毫秒（未锁定返回 0） */
export function remainingLockMs(state: LockoutState, now: Date = new Date()): number {
  if (!state.lockedUntil) return 0;
  return Math.max(0, new Date(state.lockedUntil).getTime() - now.getTime());
}

/**
 * 记录一次失败登录，返回新的 state。
 * - 累计失败次数
 * - 达到 MAX_FAILED_ATTEMPTS 时设置 lockedUntil = now + LOCK_DURATION_MS
 * - 已锁定状态下再次失败：保持锁定，刷新 lockedUntil（延长窗口）
 */
export function recordFailure(state: LockoutState, now: Date = new Date()): LockoutState {
  const attempts = state.failedAttempts + 1;
  if (attempts >= MAX_FAILED_ATTEMPTS) {
    return {
      failedAttempts: attempts,
      lockedUntil: new Date(now.getTime() + LOCK_DURATION_MS).toISOString(),
    };
  }
  return { failedAttempts: attempts, lockedUntil: null };
}

/** 登录成功后重置状态 */
export function recordSuccess(): LockoutState {
  return { ...CLEAN_STATE };
}

/**
 * 原子记录一次失败登录（并发安全）。
 *
 * 路由里「同步读 failed_attempts → await verifyPassword（让出事件循环）→ 回写」的
 * 读改写模式存在丢失更新竞态：两个并发失败请求读到同一旧值各自回写，
 * 例如从 4 开始的两次并发错误只记到 5，永不触发第 6 次锁定。
 * 这里用单条 UPDATE 完成「+1 计数 + 达阈值置锁」，SQLite 语句级串行化保证原子性；
 * 再读回新状态用于构造响应。table 仅允许 users / shares 两个编译期常量。
 */
export function recordFailureAtomic(
  db: Pick<Database, 'prepare'>,
  table: 'users' | 'shares',
  id: string
): LockoutState {
  const lockAt = new Date(Date.now() + LOCK_DURATION_MS).toISOString();
  db.prepare(
    `UPDATE ${table}
     SET failed_attempts = failed_attempts + 1,
         locked_until = CASE
           WHEN failed_attempts + 1 >= ${MAX_FAILED_ATTEMPTS} THEN ?
           ELSE locked_until END
     WHERE id = ?`
  ).run(lockAt, id);
  const row = db
    .prepare(`SELECT failed_attempts, locked_until FROM ${table} WHERE id = ?`)
    .get(id) as { failed_attempts: number; locked_until: string | null } | undefined;
  return {
    failedAttempts: row?.failed_attempts ?? 0,
    lockedUntil: row?.locked_until ?? null,
  };
}
