/**
 * 环境变量集中导出（类型安全的 config 对象）
 */

import { join } from 'node:path';
import './config.js'; // 触发 .env 加载

function getEnv(key: string, defaultValue?: string): string {
  const v = process.env[key];
  if (v !== undefined && v !== '') return v;
  if (defaultValue !== undefined) return defaultValue;
  throw new Error(`Missing env var: ${key}`);
}

function getEnvOpt(key: string): string | undefined {
  const v = process.env[key];
  return v !== undefined && v !== '' ? v : undefined;
}

/**
 * 正整数环境变量。非法值直接抛，不静默回落默认值——回落会让
 * `setInterval(NaN)` 退化成 0 间隔（备份风暴）这类「配置写错反而更糟」的故障。
 */
function getPositiveInt(key: string, defaultValue: number): number {
  const raw = getEnv(key, String(defaultValue)).trim();
  if (!/^\d+$/.test(raw) || Number.parseInt(raw, 10) <= 0) {
    throw new Error(`${key} 必须是正整数（当前值：${raw}）`);
  }
  return Number.parseInt(raw, 10);
}

/** 开发环境默认 JWT_SECRET（仅用于本地调试，生产环境禁止使用） */
const DEFAULT_JWT_SECRET = 'dev-secret-change-me-do-not-use-in-production-32plus';

export const config = {
  nodeEnv: getEnv('NODE_ENV', 'development'),
  // 刷新 cookie 的 Secure 标志：默认生产环境开启；非 HTTPS 部署（裸 IP/局域网
  // HTTP）时浏览器会丢弃 Secure cookie 导致 refresh 静默失效，可显式设
  // COOKIE_SECURE=false 覆盖（需自行承担明文传输风险）
  cookieSecure:
    getEnvOpt('COOKIE_SECURE') !== undefined
      ? getEnvOpt('COOKIE_SECURE') === 'true'
      : getEnv('NODE_ENV', 'development') === 'production',
  port: Number.parseInt(getEnv('PORT', '3210'), 10),
  // 审计 LIFE-009：Prometheus /metrics 默认关闭；开启后建议配 METRICS_TOKEN
  // 并仅对内网/抓取器放行（反代层限制更佳）
  metricsEnabled: getEnvOpt('METRICS_ENABLED') === 'true',
  metricsToken: getEnvOpt('METRICS_TOKEN') ?? null,
  logLevel: getEnv('LOG_LEVEL', 'info'),
  dbPath: getEnv('DB_PATH', './data/dustnote.db'),
  webOrigin: getEnv('WEB_ORIGIN', 'http://localhost:5173'),
  /**
   * 服务端地址登记的运维覆盖（GET /api/v1/config/server-endpoint 优先返回它）。
   * 服务器迁移到新域名/IP 时在此一键改指,已发布客户端无需重新登记;
   * 留空则返回首次激活的设备登记的地址（server_config 表,先到先得）。
   */
  serverPublicUrl: getEnvOpt('SERVER_PUBLIC_URL') ?? null,
  serverVersion: getEnv('SERVER_VERSION', '2.5.54'),
  minClientVersion: getEnv('MIN_CLIENT_VERSION', '2.0.2'),
  recommendedClientVersion: getEnv('RECOMMENDED_CLIENT_VERSION', '2.5.54'),
  /**
   * 强制升级响应里的下载地址（LIFE-008/009，2026-09-25）。
   * 此前两处硬编码 https://dustnote.app/download——那是无真实服务的占位域名
   * （审计早期已定性），自托管部署指向它等于把用户送去 404。
   * 留空回退 WEB_ORIGIN（更新分发自托管在同源的 /downloads/ 下）。
   */
  downloadPageUrl: getEnvOpt('DOWNLOAD_PAGE_URL') ?? null,
  forceUpdateVersion: getEnvOpt('FORCE_UPDATE_VERSION') ?? null,
  /**
   * Android 热更新（OTA）总开关，默认开。update-manifest 只有在开启且
   * /downloads/ 下存在合法的 dustnote-android.bundle(.json) 时才下发 bundle 条目。
   * 运行期可在管理台改（server_config 覆盖，见 services/ota.ts），用于一键止损。
   */
  androidOtaEnabled: getEnvOpt('ANDROID_OTA_ENABLED') !== 'false',
  eolDateForV0: getEnvOpt('EOL_DATE_FOR_V0'),
  jwtSecret: getEnv('JWT_SECRET', DEFAULT_JWT_SECRET),
  /**
   * JWT 非对称签名（EdDSA / Ed25519）密钥对。
   * 配置后优先使用 EdDSA 替代 HS256：
   *   - JWT_PRIVATE_KEY：PKCS#8 PEM 格式私钥（签名用）
   *   - JWT_PUBLIC_KEY：SPKI PEM 格式公钥（验证用）
   * 用 scripts/gen-jwt-keys.js 生成密钥对。
   * 留空时回退到 JWT_SECRET (HS256)，保持向后兼容。
   */
  jwtPrivateKey: getEnvOpt('JWT_PRIVATE_KEY'),
  jwtPublicKey: getEnvOpt('JWT_PUBLIC_KEY'),
  /**
   * Express trust proxy 层数。部署在 nginx/CDN 后面必须设为反代层数（通常 1），
   * 否则 req.ip 恒等于反代自身地址，express-rate-limit 会把所有人算进同一个桶。
   * 0 = 不信任任何反代（直接暴露时用）。
   */
  trustProxy: Number.parseInt(getEnv('TRUST_PROXY', '0'), 10),
  /** Sentry DSN（留空 = 禁用错误监控；自托管部署可不填） */
  sentryDsn: getEnvOpt('SENTRY_DSN'),
  /** SQLite 自动备份目录（默认 ./backups） */
  backupDir: getEnv('BACKUP_DIR', join(process.cwd(), 'backups')),
  /** 备份保留份数（默认 30 份，按日期滚动） */
  backupRetention: Number.parseInt(getEnv('BACKUP_RETENTION', '30'), 10),
  /**
   * 备份加密口令（技术债清理）：设置后备份以 AES-256-GCM 加密落盘
   * （`db-*.sqlite.enc`）。备份里含 users.totp_secret、wrapped_master_key 等
   * 敏感材料——不加密时这些等同生产库明文。未设置则保持明文并记 warn。
   */
  backupEncryptionKey: getEnvOpt('BACKUP_ENCRYPTION_KEY'),
  /**
   * 运维策略（默认值 = 原硬编码值，行为不变）。生产按需用环境变量覆盖，
   * 不必改源码：自动备份间隔、回收站/失效分享/审计日志保留期、定期清理间隔、
   * 诊断上报保留窗口。
   */
  backupIntervalHours: getPositiveInt('BACKUP_INTERVAL_HOURS', 24),
  trashRetentionDays: getPositiveInt('TRASH_RETENTION_DAYS', 30),
  shareRetentionDays: getPositiveInt('SHARE_RETENTION_DAYS', 30),
  auditRetentionDays: getPositiveInt('AUDIT_RETENTION_DAYS', 180),
  cleanupIntervalMinutes: getPositiveInt('CLEANUP_INTERVAL_MINUTES', 60),
  diagnosticsRetentionDays: getPositiveInt('DIAGNOSTICS_RETENTION_DAYS', 30),
  diagnosticsMaxRows: getPositiveInt('DIAGNOSTICS_MAX_ROWS', 2000),
  /**
   * 会话与账号锁定策略（默认值 = 原硬编码值，行为不变）。
   * 自托管按需调整：缩短 access token 有效期提高安全性、放宽锁定阈值避免
   * 误伤，都不必改源码。
   */
  accessTtlSeconds: getPositiveInt('ACCESS_TTL_SECONDS', 15 * 60),
  refreshTtlSeconds: getPositiveInt('REFRESH_TTL_SECONDS', 30 * 24 * 60 * 60),
  maxFailedAttempts: getPositiveInt('MAX_FAILED_ATTEMPTS', 6),
  lockDurationMinutes: getPositiveInt('LOCK_DURATION_MINUTES', 15),
  /**
   * 运维管理台（/admin/*）的 Bearer token。
   *
   * 与用户 JWT 完全独立：管理台能列出全部用户、吊销设备、删除备份与账户，
   * 权限远大于任何一个终端用户；用账号 token 兼做等于把「管理员」绑死在
   * 某个用户上（该用户注销即失去管理能力，且能看到自己的隐私边界被绕过）。
   *
   * 未设置时 /admin/* 一律 503，管理台不可用——宁可不提供，也不给一个
   * 「谁都能进」的入口。生产建议用 openssl rand -base64 48 生成。
   */
  adminToken: getEnvOpt('ADMIN_TOKEN') ?? null,
  /**
   * 管理台「重启服务」入口开关，默认 false。
   *
   * 默认关闭的理由：进程若没有 systemd / pm2 / Docker restart 策略兜底，
   * `process.exit(0)` 不是重启而是停服。开启前请确认部署有 supervisor。
   */
  adminAllowRestart: getEnvOpt('ADMIN_ALLOW_RESTART') === 'true',
  /**
   * 管理台限流（次/分钟/IP），默认 10。
   * 与登录爆破分桶同理：管理台权限横跨全部用户，必须有独立桶。
   * 默认值偏严是有意的——管理台是低频操作，撞限流通常意味着脚本或误用。
   */
  adminRateLimit: getPositiveInt('ADMIN_RATE_LIMIT', 10),
} as const;

// 生产环境强制校验 JWT_SECRET：未设置 / 使用开发默认值 / 长度不足 → 拒绝启动。
// 攻击者一旦拿到弱默认密钥即可离线伪造任意 access/refresh token，完全绕过鉴权。
// 测试与开发环境不受此约束（NODE_ENV !== 'production' 时跳过）。
if (config.nodeEnv === 'production') {
  if (config.jwtSecret === DEFAULT_JWT_SECRET) {
    throw new Error('生产环境必须设置 JWT_SECRET 环境变量（不允许使用开发默认值）');
  }
  if (config.jwtSecret.length < 32) {
    throw new Error(
      `生产环境 JWT_SECRET 长度不足（当前 ${config.jwtSecret.length} 字符，要求 ≥ 32）`
    );
  }
}

export type AppConfig = typeof config;
