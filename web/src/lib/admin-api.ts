/**
 * 服务端运维管理台（/api/v1/admin/*）的 web 客户端
 *
 * 为什么单独一层：管理台的操作横跨「备份恢复、吊销设备、删账户、清空诊断」
 * 这些高风险动作，调用点散落在七个标签页里。把 fetch/鉴权/错误语义收在这里，
 * 组件只关心「点了按钮 → 成功/失败」，且这一层可以单独测（不渲染 JSX）。
 *
 * token 存储：sessionStorage，**不落 localStorage**。
 * 管理台 token 能删库、能列全部用户——落盘等于让下一个用到这台机器的人
 * （或任何读 localStorage 的脚本）拿到它。会话结束即失效是这里能接受的
 * 最强约束，界面明示「关闭标签页即退出」。
 */

export const ADMIN_TOKEN_KEY = 'dustnote.admin.token';

export function loadAdminToken(): string | null {
  try {
    return sessionStorage.getItem(ADMIN_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function saveAdminToken(token: string): void {
  try {
    sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
  } catch {
    /* 隐私模式禁用存储：本次会话内仍可用，只是不持久 */
  }
}

export function clearAdminToken(): void {
  try {
    sessionStorage.removeItem(ADMIN_TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

/** 带状态码与服务端 error code 的错误，UI 才能区分「未启用 / token 无效 / 冲突」 */
export class AdminApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'AdminApiError';
  }
}

export interface AdminApi {
  get<T>(path: string): Promise<T>;
  /** 纯文本响应（如 Prometheus /metrics），走 JSON 解析会失败 */
  getText(path: string): Promise<string>;
  post<T>(path: string, body?: unknown): Promise<T>;
  patch<T>(path: string, body?: unknown): Promise<T>;
  del<T>(path: string, body?: unknown): Promise<T>;
}

/** 用户跨端功能配置/操作状态（GET/PATCH /admin/users/:id/client-state） */
export interface AdminClientState {
  version: number;
  updatedAt: string | null;
  updatedBy: string;
  settings: Record<string, string | number | boolean | null>;
  state: Record<string, string | number | boolean | null>;
}

/** 非 2xx：优先用服务端 error/message，否则回落到状态码语义 */
async function fail(res: Response): Promise<never> {
  let code = `http_${res.status}`;
  let message = `HTTP ${res.status}`;
  try {
    const body = (await res.json()) as { error?: unknown; message?: unknown };
    if (typeof body.error === 'string') code = body.error;
    if (typeof body.message === 'string') message = body.message;
  } catch {
    /* 非 JSON 响应：保留状态码语义 */
  }
  throw new AdminApiError(res.status, code, message);
}

export function createAdminApi(apiBase: string, token: string): AdminApi {
  const base = apiBase.trim().replace(/\/+$/, '');
  const auth = { Authorization: `Bearer ${token}` };

  const call = async (path: string, init?: RequestInit): Promise<unknown> => {
    const res = await fetch(`${base}/admin${path}`, {
      ...init,
      credentials: 'omit',
      headers: {
        ...auth,
        ...(init?.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
    });
    if (!res.ok) {
      await fail(res);
    }
    if (res.status === 204) return undefined;
    return (await res.json()) as unknown;
  };

  return {
    get: <T>(path: string): Promise<T> => call(path) as Promise<T>,
    getText: async (path: string): Promise<string> => {
      const res = await fetch(`${base}/admin${path}`, {
        headers: auth,
        credentials: 'omit',
      });
      if (!res.ok) await fail(res);
      return await res.text();
    },
    post: <T>(path: string, body?: unknown): Promise<T> =>
      call(
        path,
        body === undefined ? { method: 'POST' } : { method: 'POST', body: JSON.stringify(body) }
      ) as Promise<T>,
    patch: <T>(path: string, body?: unknown): Promise<T> =>
      call(
        path,
        body === undefined ? { method: 'PATCH' } : { method: 'PATCH', body: JSON.stringify(body) }
      ) as Promise<T>,
    del: <T>(path: string, body?: unknown): Promise<T> =>
      call(
        path,
        body === undefined ? { method: 'DELETE' } : { method: 'DELETE', body: JSON.stringify(body) }
      ) as Promise<T>,
  };
}

/** 备份下载：服务端用 res.download 回文件流，这里取 blob 后走浏览器下载 */
export async function downloadBackup(apiBase: string, token: string, name: string): Promise<Blob> {
  const base = apiBase.trim().replace(/\/+$/, '');
  const res = await fetch(`${base}/admin/backups/${encodeURIComponent(name)}`, {
    headers: { Authorization: `Bearer ${token}` },
    credentials: 'omit',
  });
  if (!res.ok) {
    let code = `http_${res.status}`;
    try {
      const body = (await res.json()) as { error?: unknown };
      if (typeof body.error === 'string') code = body.error;
    } catch {
      /* ignore */
    }
    throw new AdminApiError(res.status, code, `HTTP ${res.status}`);
  }
  return await res.blob();
}

/* ================= 服务端响应形状（与 server/src/routes/admin.ts 对应） ================= */

export interface AdminOverview {
  version: string;
  nodeEnv: string;
  uptimeSeconds: number;
  dbSizeBytes: number | null;
  counts: {
    users: number;
    devices: number;
    notes: number;
    trashedNotes: number;
    shares: number;
    revokedShares: number;
    auditEvents: number;
    diagnostics: number;
  };
  realtime: { activeConnections: number };
  backups: { total: number; last: string | null };
  latestUsers: {
    id: string;
    created_at: string;
    device_count: number;
    last_active: string | null;
    note_count: number;
  }[];
}

export interface BackupItem {
  name: string;
  size: number;
  mtime: string;
}

export interface BackupList {
  dir: string;
  retention: number;
  backups: BackupItem[];
}

export interface BackupVerifyResult {
  name: string;
  encrypted: boolean;
  sizeBytes: number;
  integrity: 'ok' | 'failed';
  schemaVersion: number | null;
  tables: number;
  users: number;
  error: string | null;
}

export interface AdminUser {
  id: string;
  created_at: string;
  updated_at: string;
  kdf_version: number;
  device_count: number;
  last_active: string | null;
  note_count: number;
  share_count: number;
}

/** GET /admin/users 的响应 */
export interface AdminUsersResponse {
  users: AdminUser[];
}

export interface AdminDevice {
  id: string;
  name: string;
  platform: string;
  last_active_at: string;
  created_at: string;
  has_session: number;
}

export interface AdminUserDetail {
  user: { id: string; created_at: string; updated_at: string; kdf_version: number };
  devices: AdminDevice[];
}

export interface AdminShare {
  id: string;
  user_id: string;
  note_id: string;
  token: string;
  expires_at: string | null;
  view_count: number;
  revoked: number;
  created_at: string;
  has_password: number;
}

/** GET /admin/shares 的响应 */
export interface AdminSharesResponse {
  shares: AdminShare[];
}

export interface AuditEvent {
  id: number;
  user_id: string | null;
  device_id: string | null;
  event: string;
  meta: string | null;
  created_at: string;
}

/** GET /admin/audit 的响应：分页元信息 + 事件数组 */
export interface AdminAuditResponse {
  events: AuditEvent[];
  count: number;
  retentionDays: number;
}

export interface DiagnosticEvent {
  id: number;
  kind: string;
  message: string;
  stack: string | null;
  platform: string;
  client_version: string;
  device_model: string | null;
  os_version: string | null;
  created_at: string;
}

/** GET /admin/diagnostics 的响应 */
export interface AdminDiagnosticsResponse {
  events: DiagnosticEvent[];
  count: number;
}

export interface AdminConfigView {
  config: Record<string, unknown>;
  canonicalServerUrl: string | null;
}

export interface ServerEndpoint {
  serverUrl: string | null;
}

export type PolicySource = 'db' | 'env';

/** 版本政策：运行期可在管理台覆盖（db），否则回落 env */
export interface AdminUpdatePolicy {
  forceUpdateVersion: string | null;
  minClientVersion: string;
  recommendedClientVersion: string;
  eolDateForV0: string | null;
  sources: {
    forceUpdateVersion: PolicySource;
    minClientVersion: PolicySource;
    recommendedClientVersion: PolicySource;
  };
}

/** update-manifest 里会下发的 Android 热更新包（services/ota.ts） */
export interface AdminOtaBundle {
  url: string;
  hash: string;
  size: number;
  version: string;
  /** 包适用的原生指纹；与 APK 的 BuildConfig.OTA_RUNTIME_VERSION 不一致的设备不会安装 */
  runtimeVersion: string;
  signature: string;
  algorithm: 'ecdsa-p256-sha256';
}

/** GET /admin/config/ota 的响应 */
export interface AdminOtaStatus {
  enabled: boolean;
  source: PolicySource;
  /** 未就绪（文件缺失 / meta 非法 / hash 不一致 / 开关关闭）时为 null */
  bundle: AdminOtaBundle | null;
  problem: 'disabled' | 'bundle_missing_or_invalid' | null;
}

export interface RestoreResult {
  from: string;
  schemaVersion: number;
  safetyBackup: string;
}
