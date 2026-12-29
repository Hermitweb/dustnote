/**
 * Express 应用
 */

import express, { type Application } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import pinoHttp from 'pino-http';
import rateLimit from 'express-rate-limit';
import { config } from './env.js';
import { logger } from './logger.js';
import { register, httpDuration, http5xxTotal } from './metrics.js';
import { setupSentryErrorHandler, captureException } from './sentry.js';
import { versionCheckMiddleware } from './middleware/version-check.js';
import { authMiddleware } from './middleware/auth.js';
import { updateManifestRouter } from './routes/update-manifest.js';
import { healthRouter } from './routes/health.js';
import { authRouter } from './routes/auth.js';
import { notesRouter } from './routes/notes.js';
import { foldersRouter } from './routes/folders.js';
import { tagsRouter } from './routes/tags.js';
import { sharesRouter, publicSharesRouter } from './routes/shares.js';
import { exportRouter } from './routes/export.js';
import { preferencesRouter } from './routes/preferences.js';
import { clientStateRouter } from './routes/client-state.js';
import { templatesRouter } from './routes/templates.js';
import { devicesRouter } from './routes/devices.js';
import { accountRouter } from './routes/account.js';
import { serverConfigRouter } from './routes/server-config.js';
import { adminRouter } from './routes/admin.js';
import { adminClientStateRouter } from './routes/admin-client-state.js';
import { adminAuthMiddleware } from './middleware/admin-auth.js';
import { diagnosticsIngestRouter, diagnosticsViewRouter } from './routes/diagnostics.js';

/**
 * 脱敏 URL 中的敏感查询参数。
 * pino-http 默认把 req.url 原样写入日志，而 /share/public/:token?password=<明文>
 * 这类路径会让分享密码与 token 明文落盘到日志文件及反代 access log。
 * 这里把 password / token 等敏感 query 值替换为 [REDACTED]，保留路径与无害参数。
 */
/** 开发机才存在的源：仅非生产环境放行 */
const LOCAL_DEV_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:1420',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:1420',
];

/** Tauri 桌面端 origin：生产也要放行（桌面客户端没有自有域名） */
const TAURI_ORIGINS = [
  'tauri://localhost', // Tauri 桌面客户端生产模式（mac/Linux）
  'https://tauri.localhost', // Tauri v1 桌面客户端生产模式（HTTPS 写法）
  'http://tauri.localhost', // Tauri v2 桌面客户端生产模式（Windows WebView2 实际源）
];

/**
 * CORS 白名单。
 *
 * 生产环境不放行 localhost：那是开发机才存在的源，而 CORS 这里 credentials: true，
 * 放行等于让「本机任意网页」跨域带上用户 cookie。跨域部署请显式设 WEB_ORIGIN。
 */
export function allowedOriginsFor(cfg: { nodeEnv: string; webOrigin: string }): Set<string> {
  const isProd = cfg.nodeEnv === 'production';
  const allowed = new Set(TAURI_ORIGINS);
  if (!isProd) for (const o of LOCAL_DEV_ORIGINS) allowed.add(o);
  if (cfg.webOrigin && !(isProd && LOCAL_DEV_ORIGINS.includes(cfg.webOrigin))) {
    allowed.add(cfg.webOrigin);
  }
  return allowed;
}

function redactSensitiveUrl(url: string | undefined): string {
  if (!url) return '';
  // 仅处理含 query string 的 URL
  const qIdx = url.indexOf('?');
  if (qIdx === -1) return url;
  const path = url.slice(0, qIdx);
  const query = url.slice(qIdx + 1);
  const SENSITIVE_KEYS = /^(password|pwd|token|access_token|refresh_token|secret|key|auth)=/i;
  const redacted = query
    .split('&')
    .map((kv) => (SENSITIVE_KEYS.test(kv) ? `${kv.slice(0, kv.indexOf('='))}=[REDACTED]` : kv))
    .join('&');
  return `${path}?${redacted}`;
}
export function createApp(): Application {
  const app = express();

  // 反代层数。必须在任何限流中间件之前设置，否则 req.ip 是 nginx 的地址，
  // express-rate-limit 会把所有客户端算进同一个计数桶（既挡不住爆破，又能被
  // 单个 IP 打成全站 DoS）。见 config.trustProxy 注释。
  app.set('trust proxy', config.trustProxy);

  // 安全头
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
    })
  );

  // CORS
  // 只允许配置的 webOrigin、已知本地开发端点与桌面端 origin（见 allowedOriginsFor）。
  const allowedOrigins = allowedOriginsFor(config);
  app.use(
    cors({
      origin(origin, cb) {
        // 允许同源、无 Origin（如 curl、小程序原生请求）和已知白名单。
        // 不放行时回 cb(null, false)：跨域响应不带 CORS 头即可，
        // 抛 Error 会冒泡到错误处理中间件、把一次策略拒绝变成 500。
        cb(null, !origin || allowedOrigins.has(origin));
      },
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    })
  );

  // Cookie 解析（refresh token）
  app.use(cookieParser());

  // 请求体。单条笔记的密文远小于此，60mb × 600 req/min 的旧上限等于把内存
  // 交给任意匿名客户端支配。导入大文件是客户端逐条加密上传的，不需要这么大。
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: false, limit: '10mb' }));

  // 审计 LIFE-009：HTTP 耗时/状态直方图（默认关闭，随 /metrics 开关生效；
  // route 用「挂载前缀 + 路由模板」归一化，绝不记录具体 id，避免高基数标签）
  app.use((req, res, next) => {
    if (!config.metricsEnabled) return next();
    const end = httpDuration.startTimer();
    res.on('finish', () => {
      const templated = req.route?.path ? `${req.baseUrl}${req.route.path}` : undefined;
      const route =
        templated ??
        (req.path.startsWith('/api/') ? req.path.split('/').slice(0, 4).join('/') : req.path);
      if (res.statusCode >= 500) http5xxTotal.inc();
      end({ method: req.method, route, status: String(res.statusCode) });
    });
    next();
  });

  // HTTP 日志
  app.use(
    pinoHttp({
      logger,
      // OBS-R02：贯通 request id——复用客户端 x-request-id（白名单校验）或生成 UUID，
      // 并回写 X-Request-Id 响应头，便于客户端/反代/应用日志三方关联
      genReqId(req, res) {
        const incoming = req.headers['x-request-id'];
        const candidate = Array.isArray(incoming) ? incoming[0] : incoming;
        const id =
          candidate && /^[A-Za-z0-9_-]{1,64}$/.test(candidate)
            ? candidate
            : globalThis.crypto.randomUUID();
        res.setHeader('X-Request-Id', id);
        return id;
      },
      serializers: {
        // 自定义 req 序列化：脱敏 URL 中的密码/token 等敏感查询参数，避免明文落盘日志
        req(req) {
          return {
            id: req.id,
            method: req.method,
            url: redactSensitiveUrl(req.url),
            remoteAddress: req.remoteAddress,
          };
        },
      },
      customLogLevel: (req, res, err) => {
        if (err || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';
        // 高频探针静音（性能）：Docker HEALTHCHECK 每 30s、Prometheus 每 15s
        // 各打一次 /health 与 /metrics，全走 info 级别时生产日志被探针刷屏——
        // 日志量即 CPU/磁盘占用。4xx+ 仍照常告警（探针失败必须可见）。
        const p = req.originalUrl?.split('?')[0] ?? req.url;
        if (p === '/api/v1/health' || p === '/metrics') return 'silent';
        return 'info';
      },
    })
  );

  // 全局速率限制：每个 IP 每分钟最多 600 次请求
  app.use(
    rateLimit({
      windowMs: 60_000,
      limit: 600,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error: 'too_many_requests', message: '请求过于频繁，请稍后再试' },
      // 健康检查不计入限流
      skip: (req) => req.path === '/api/v1/health',
    })
  );

  // 健康检查（不走 version-check 也不走 auth）
  app.use('/api/v1', healthRouter);

  // 审计 LIFE-009：Prometheus 抓取端点（默认 404；METRICS_ENABLED=true 开启，
  // 配置 METRICS_TOKEN 时要求 Bearer——建议再叠一层反代内网限制）
  app.get('/metrics', async (req, res) => {
    if (!config.metricsEnabled) return res.status(404).end();
    if (config.metricsToken && req.headers.authorization !== `Bearer ${config.metricsToken}`) {
      return res.status(401).end();
    }
    try {
      res.set('Content-Type', register.contentType);
      res.end(await register.metrics());
    } catch (err) {
      // 细节进日志，不回响应体：/metrics 在 METRICS_TOKEN 未配置时是公开的，
      // 把内部错误文本（含依赖版本、路径、堆栈首行）原样吐出去等于免费侦察。
      logger.error({ err }, 'metrics render failed');
      res.status(500).end('metrics_unavailable');
    }
  });

  // 客户端版本校验
  app.use('/api/v1', versionCheckMiddleware);

  // 公开分享（无需登录）：对公开访问单独限流以防止爬取
  // §4.1 要求 POST /shares/<token>/unlock 及公开页访问 10 req/min
  app.use(
    '/api/v1/share/public',
    rateLimit({
      windowMs: 60_000,
      limit: 10,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error: 'too_many_requests', message: '访问过于频繁，请稍后再试' },
    })
  );
  app.use('/api/v1', publicSharesRouter);

  // 服务端地址登记/查询（无需登录,见 routes/server-config.ts）：
  // 新设备首启引导 + 首次激活登记。公开端点单独限流防滥用。
  app.use(
    '/api/v1/config',
    rateLimit({
      windowMs: 60_000,
      limit: 30,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error: 'too_many_requests', message: '请求过于频繁，请稍后再试' },
    })
  );
  app.use('/api/v1', serverConfigRouter);

  // 运维管理台（/api/v1/admin/*）：独立 ADMIN_TOKEN 鉴权，与用户 JWT 无关。
  // 单独限流（10/min/IP）防 token 爆破——管理台权限横跨全部用户，
  // 不能借用「登录失败 20 次/15min」那个桶（那是给主密码爆破防护的）。
  app.use(
    '/api/v1/admin',
    rateLimit({
      windowMs: 60_000,
      limit: config.adminRateLimit,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error: 'too_many_admin_attempts', message: '尝试过于频繁，请稍后再试' },
    })
  );
  app.use('/api/v1/admin', adminAuthMiddleware);
  app.use('/api/v1', adminRouter);
  // 管理台修改用户跨端配置/操作状态（服务端修改入口，立即广播 state_changed）
  app.use('/api/v1', adminClientStateRouter);

  // 诊断上报接收（OBS-R03，见 routes/diagnostics.ts）：崩溃多发生在鉴权链路,
  // 接收端必须匿名可达;单独限流 10/min/IP 防滥用。查看/清空在鉴权后注册。
  app.use(
    '/api/v1/diagnostics',
    rateLimit({
      windowMs: 60_000,
      limit: 10,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error: 'too_many_requests', message: '上报过于频繁，请稍后再试' },
    })
  );
  app.use('/api/v1', diagnosticsIngestRouter);

  // 鉴权中间件
  app.use('/api/v1', authMiddleware);

  // 写操作限流（§4.1）：每个用户每分钟最多 300 次。
  // 60/min 的旧上限会误伤两条合法高频路径：离线队列 flush（积压一天的重放）
  // 与模式迁移逐条导入——429 一旦被客户端当不可恢复错误丢弃就是静默丢数据。
  // 单用户自托管模型下写接口都需有效 token,放宽容忍度仍足以拦失控客户端。
  // 匿名写请求（如分享解锁前的公开 POST）按 IP 维度计数；
  // keyGenerator 用 userId，单用户场景下即便全部请求经反代同一 IP 也能按用户精确限流。
  app.use(
    '/api/v1',
    rateLimit({
      windowMs: 60_000,
      limit: 300,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => (req.user?.userId ?? req.ip) as string,
      skip: (req) => !/^(POST|PUT|PATCH|DELETE)$/.test(req.method),
      message: { error: 'too_many_writes', message: '写入过于频繁，请稍后再试' },
      // Retry-After：让客户端按限流窗口精确退避,而不是靠指数猜测
      // （M3：429 是可恢复错误,客户端必须知道等多久,否则会反复撞墙或丢 op）
      handler: (req, res, _next, options) => {
        const info = (req as unknown as { rateLimit?: { resetTime?: Date } }).rateLimit;
        const retryAfterSec = info?.resetTime
          ? Math.max(1, Math.ceil((info.resetTime.getTime() - Date.now()) / 1000))
          : Math.ceil(options.windowMs / 1000);
        res.setHeader('Retry-After', String(retryAfterSec));
        res.status(429).json(options.message);
      },
    })
  );

  // 路由
  app.use('/api/v1', updateManifestRouter);

  // 认证相关限流（审计 S-M1 分桶整改，2026-10-11）：
  // 不再六个端点共用一个 IP 桶——refresh 是 15 分钟一次的例行续签流量，
  // 与 unlock/recover 的爆破防护混在一桶，共享 NAT 的家庭网络里一人正常解锁
  // 会挤占他人预算，例行 refresh 还会自己把自己撞死（客户端 refresh 失败 =
  // 被迫重新输主密码）。按「IP × 路由」分桶：
  //   · unlock / recover / recovery-params / setup：防爆破严桶，20 次/15min
  //     （账号级锁定仍由 lockout.ts 的 6 次锁 15 分钟兜底，两层互不替代）
  //   · refresh / rewrap：例行流量宽桶，60 次/15min——足够单用户多设备轮换
  //     + 离线恢复后的补签，仍能拦脚本化刷新洪泛
  // keyGenerator 拼 `${ip}:${routeKind}`，同 IP 不同端点互不占额度；
  //  trust proxy 已在上方设置，req.ip 是真实客户端地址。
  const authBruteForceLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => `${req.ip}:bruteforce`,
    message: { error: 'too_many_auth_attempts', message: '尝试次数过多，请 15 分钟后再试' },
  });
  const authRoutineLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => `${req.ip}:routine`,
    message: { error: 'too_many_auth_attempts', message: '请求过于频繁，请稍后再试' },
  });
  app.use(
    [
      '/api/v1/auth/unlock',
      '/api/v1/auth/recover',
      '/api/v1/auth/recovery-params',
      '/api/v1/auth/setup',
    ],
    authBruteForceLimiter
  );
  app.use(['/api/v1/auth/refresh', '/api/v1/auth/rewrap'], authRoutineLimiter);
  // 敏感响应禁止缓存(审计 L7):auth 会话/公开分享内容/导出数据不允许
  // 落入任何中间层或浏览器磁盘缓存
  app.use('/api/v1', (req, res, next) => {
    if (
      req.path.startsWith('/auth') ||
      req.path.startsWith('/share/public') ||
      req.path.startsWith('/export')
    ) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });
  app.use('/api/v1', authRouter);
  app.use('/api/v1', notesRouter);
  app.use('/api/v1', foldersRouter);
  app.use('/api/v1', tagsRouter);
  app.use('/api/v1', sharesRouter);
  // API-R02：/api/v1/export/* 也是重 IO 全量导出，与 account/export 同档限流（每用户 5/小时）
  app.use(
    '/api/v1/export',
    rateLimit({
      windowMs: 60 * 60_000,
      limit: 5,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => (req.user?.userId ?? req.ip) as string,
      message: { error: 'too_many_exports', message: '导出过于频繁，请 1 小时后再试' },
    })
  );
  app.use('/api/v1', exportRouter);
  app.use('/api/v1', preferencesRouter);
  // 跨端功能配置与操作状态（settings/state 文档 + 乐观锁冲突重放 + WS 广播）
  app.use('/api/v1', clientStateRouter);
  app.use('/api/v1', templatesRouter);
  // 设备管理 + 账户管理（GDPR Article 17/20）
  app.use('/api/v1', devicesRouter);
  // /account/export 是重 IO 全量导出，单独限流防滥用：每用户 1 小时最多 5 次（§4.1 导出 5/hour，
  // 兼容导出失败重试与多设备，同时阻止脚本化拉取全量数据）。
  // keyGenerator 用 userId（authMiddleware 已注入 req.user），单用户场景下
  // 即便全部请求经 nginx 同一 IP 转发，也能按用户精确限流。
  app.use(
    '/api/v1/account/export',
    rateLimit({
      windowMs: 60 * 60_000,
      limit: 5,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => (req.user?.userId ?? req.ip) as string,
      message: { error: 'too_many_exports', message: '导出过于频繁，请 1 小时后再试' },
    })
  );
  app.use('/api/v1', accountRouter);

  // 诊断上报查看/清空（OBS-R03）：仅所有者（鉴权后）可见，接收端见上方匿名注册
  app.use('/api/v1', diagnosticsViewRouter);

  // 404
  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  // Sentry 错误处理（必须在所有路由之后、自定义错误处理之前；未配置 DSN 时为 no-op）
  setupSentryErrorHandler(app);

  // 错误处理
  app.use(
    (err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      logger.error({ err }, '未捕获错误');
      captureException(err);
      // 保留 body-parser 等中间件抛出的语义化状态码（JSON 语法错误 400、payload 超限 413），
      // 而不是一律 500，否则客户端无法区分参数错误与服务端故障。
      const status = (err as { status?: number }).status ?? 500;
      // production 与 staging 都走脱敏；仅 development 直接回传 err.message 便于本地调试
      const safeEnv = config.nodeEnv === 'development';
      res.status(status).json({
        error: status >= 500 ? 'internal_error' : 'bad_request',
        message: safeEnv ? err.message : status >= 500 ? '服务异常' : '请求格式错误',
      });
    }
  );

  return app;
}
