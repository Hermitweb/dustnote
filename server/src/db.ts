/**
 * SQLite 连接 + 迁移执行
 *
 * 迁移策略：
 * - 表 _migrations 记录已执行的 id
 * - 启动时按 id 顺序执行未执行的迁移
 * - 事务包裹，单条失败回滚
 */

import Database, { type Database as DatabaseType } from 'better-sqlite3';
import { mkdirSync, existsSync, readdirSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { config } from './env.js';
import { logger } from './logger.js';

export type Migration = {
  id: number;
  name: string;
  /** 破坏性迁移（重建表/删数据）：执行前强制当日备份存在,否则现场备份一次 */
  destructive?: boolean;
  up: (db: DatabaseType) => void;
};

let dbInstance: DatabaseType | null = null;

/**
 * 破坏性迁移的备份门槛（审计 M4）：每日自动备份在启动 60s 后才跑,而迁移在
 * 启动最前面执行——误判数据形态的破坏性迁移上线时没有当日快照可回退。
 * 门槛：backups 目录里没有今天的备份文件时,先用 SQLite Online Backup API
 * 现场备一份（不锁库;必须 await 完成）。
 *
 * 备份目录写不进时（典型：容器以非 root 运行，而 BACKUP_DIR 是 root 属主的命名卷）
 * 退到数据目录旁边再备一份：为了一份「能回退这次破坏性步骤」的快照而让整个服务
 * 起不来是坏失败模式（2.5.55 升级实锤：迁移 22 的备份门槛把服务卡在重启循环）。
 * 每日自动备份不走这条退路，它照实报错——权限问题仍然要修，不能静默。
 */
async function ensureBackupBeforeDestructiveMigration(
  db: DatabaseType,
  m: Migration
): Promise<void> {
  // 全新部署（空库跑全量迁移）没有可保护的数据：跳过门槛。否则备份目录
  // 不可写会让**首次部署直接起不来**——为保护一个空库而拒绝启动是坏失败模式。
  try {
    const row = db.prepare(`SELECT COUNT(*) AS c FROM users`).get() as { c: number } | undefined;
    if (!row || row.c === 0) {
      logger.info(
        { migrationId: m.id, migrationName: m.name },
        '空库（无用户数据）,跳过破坏性迁移的备份门槛'
      );
      return;
    }
  } catch {
    // users 表尚不存在（迁移 1 之前）→ 同样是空库,跳过
    return;
  }

  const backupDir = config.backupDir ?? join(process.cwd(), 'backups');
  const fallbackDir = join(dirname(resolve(config.dbPath)), 'backups');
  const todayPrefix = `db-${new Date().toISOString().slice(0, 10)}`;
  const dirs = backupDir === fallbackDir ? [backupDir] : [backupDir, fallbackDir];
  const errors: string[] = [];

  for (const dir of dirs) {
    try {
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      // 今天已有备份（不论落在哪个目录）：已有可回退的快照，不再补
      if (readdirSync(dir).some((f) => f.startsWith(todayPrefix))) return;
      const ts = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const backupPath = join(dir, `db-${ts}.sqlite`);
      await db.backup(backupPath);
      if (dir === backupDir) {
        logger.warn(
          { migrationId: m.id, migrationName: m.name, backupPath },
          '破坏性迁移执行前无当日备份,已现场补备份'
        );
      } else {
        logger.warn(
          { migrationId: m.id, migrationName: m.name, backupPath, backupDir },
          'BACKUP_DIR 不可写：破坏性迁移前的备份已改写到数据目录。请修复 BACKUP_DIR 的属主与权限' +
            '（每日自动备份同样受影响）'
        );
      }
      return;
    } catch (err) {
      errors.push(`${dir}（${err instanceof Error ? err.message : String(err)}）`);
    }
  }

  throw new Error(
    `破坏性迁移前的备份失败，已中止启动：${errors.join('；')}。请确认 BACKUP_DIR 对容器运行用户可写` +
      '（命名卷属主是 root 时：docker run --rm --user 0 -v <卷名>:/backups <镜像> ' +
      `-c "chown -R dustnote:dustnote /backups"）`
  );
}

export function getDb(): DatabaseType {
  if (dbInstance) return dbInstance;

  const dbPath = resolve(config.dbPath);
  const dbDir = dirname(dbPath);
  if (!existsSync(dbDir)) {
    mkdirSync(dbDir, { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL'); // 写并发 + 崩溃恢复
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
  // ── 查询延迟调优（单机自托管模型，单进程独占库）──
  // cache_size：默认 2MB 太小，大库下列表/游标分页会反复触碰 B-tree 上层页。
  // 64MB 对「单用户全部笔记」的索引热集绰绰有余，换几 MB 常驻内存换毫秒级查询。
  db.pragma('cache_size = -65536'); // 负数 = KB 单位（64MB）
  // mmap_size：把库文件映射进进程地址空间，读路径绕过 read() 拷贝与页缓存双层。
  // better-sqlite3 的 mmap 与其事务写入兼容（WAL 下读不阻塞写）。
  db.pragma('mmap_size = 268435456'); // 256MB，超出的尾部退回常规读
  // temp_store：游标分页排序走内存而非临时文件，省一次磁盘往返
  db.pragma('temp_store = MEMORY');
  /**
   * 空闲页改为增量回收（性能调度）：`auto_vacuum=INCREMENTAL` 之后，维护只做
   * 有界的 `PRAGMA incremental_vacuum(N)`，而不必定期全量 `VACUUM`——后者要
   * 独占库并重写整个文件，库一大就是一次可感知的请求停顿。
   * 该开关只有等一次 VACUUM 才真正写进文件头，所以这里检测不到就补一次性的
   * 整理（发生在启动期、尚未接流量）；已经是的库直接跳过。
   */
  if ((db.pragma('auto_vacuum', { simple: true }) as number) !== 2) {
    db.pragma('auto_vacuum = INCREMENTAL');
    db.exec('VACUUM');
    logger.info(
      { dbPath },
      '已启用 auto_vacuum=INCREMENTAL（本次启动补做一次全量 VACUUM 使其生效）'
    );
  }

  dbInstance = db;
  logger.info({ dbPath }, 'SQLite 连接已建立');
  return db;
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

/**
 * 审计 LIFE-023：schema 水位拒绝降级启动。
 * user_version 由 runMigrations 在迁移后写为已应用的最大迁移 id；
 * 若库水位高于代码所知最大迁移 id，说明这是「新代码建的库 + 旧代码在跑」
 * ——旧代码不认识新表/新列，写入会造成残缺数据，直接拒绝启动。
 */
export function assertSchemaNotNewerThan(db: DatabaseType, maxKnownMigrationId: number): void {
  const dbVersion = db.pragma('user_version', { simple: true }) as number;
  if (dbVersion > maxKnownMigrationId) {
    throw new Error(
      `数据库 schema 版本(${dbVersion})高于当前代码支持的版本(${maxKnownMigrationId})，` +
        '拒绝降级启动——请先升级服务端，或恢复与代码版本匹配的数据卷备份'
    );
  }
}

/** 迁移全部应用后，把 user_version 写为最大迁移 id（schema 水位） */
export function recordSchemaVersion(db: DatabaseType, maxMigrationId: number): void {
  db.pragma(`user_version = ${maxMigrationId}`);
}

/** 执行迁移列表 */
export async function runMigrations(db: DatabaseType, migrations: Migration[]): Promise<void> {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      id          INTEGER PRIMARY KEY,
      name        TEXT NOT NULL,
      applied_at  TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  const applied = new Set(
    db
      .prepare('SELECT id FROM _migrations ORDER BY id')
      .all()
      .map((r) => (r as { id: number }).id)
  );

  // 审计 LIFE-023：库水位高于代码所知最大迁移 id → 旧代码 + 新库，拒绝启动
  const maxKnownId = migrations.reduce((acc, m) => Math.max(acc, m.id), 0);
  assertSchemaNotNewerThan(db, maxKnownId);

  for (const m of migrations) {
    if (applied.has(m.id)) {
      logger.debug({ id: m.id, name: m.name }, '跳过已执行迁移');
      continue;
    }

    if (m.destructive) {
      await ensureBackupBeforeDestructiveMigration(db, m);
    }

    const start = Date.now();
    const txn = db.transaction(() => {
      m.up(db);
      db.prepare('INSERT INTO _migrations (id, name) VALUES (?, ?)').run(m.id, m.name);
    });
    try {
      txn();
      logger.info({ id: m.id, name: m.name, ms: Date.now() - start }, '迁移完成');
    } catch (err) {
      logger.error({ id: m.id, name: m.name, err }, '迁移失败');
      throw err;
    }
  }

  // 全部迁移应用后写入 schema 水位（LIFE-023）
  recordSchemaVersion(db, maxKnownId);
}
