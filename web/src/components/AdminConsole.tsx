/**
 * 服务端运维管理台（网页控制台）
 *
 * 存在理由：备份/恢复、吊销设备、删账户、清空诊断、改规范地址这些「服务起来
 * 以后要做的操作」，此前只能 SSH 进机器跑 CLI 或改源码/环境变量。用户的要求是
 * 运行期操作全部图形化、生产环境不动源码，这个组件就是那条要求的落点。
 *
 * 安全边界：
 * - token 只存 sessionStorage（关闭标签页即失效），绝不落 localStorage；
 * - 服务端未配 ADMIN_TOKEN 时整组接口 503，界面如实显示「未启用」，
 *   不给出「先随便填一个试试」的引导；
 * - 恢复备份要**键入 `restore:<文件名>`** 才提交（防手滑覆盖生产库）；
 * - 每个写操作服务端都写 audit_log，界面上的「审计」页就是那份账。
 */
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from './Icon';
import type { IconName } from '@dustnote/shared';
import { toast } from '../lib/toast';
import { errorText } from '../lib/error-text';
import { ConfirmDialog } from './ConfirmDialog';
import { getConfig } from '../lib/config';
import {
  AdminApiError,
  clearAdminToken,
  createAdminApi,
  downloadBackup,
  loadAdminToken,
  saveAdminToken,
  type AdminClientState,
  type AdminConfigView,
  type AdminAuditResponse,
  type AdminDiagnosticsResponse,
  type AdminOverview,
  type AdminOtaStatus,
  type AdminSharesResponse,
  type AdminUpdatePolicy,
  type AdminShare,
  type AdminUser,
  type AdminUserDetail,
  type AdminUsersResponse,
  type BackupItem,
  type BackupList,
  type BackupVerifyResult,
  type RestoreResult,
  type ServerEndpoint,
} from '../lib/admin-api';

type TabId = 'overview' | 'backups' | 'users' | 'shares' | 'audit' | 'diagnostics' | 'config';

const TABS: { id: TabId; labelKey: string; icon: IconName }[] = [
  { id: 'overview', labelKey: 'admin.ops_tab_overview', icon: 'overview' },
  { id: 'backups', labelKey: 'admin.ops_tab_backups', icon: 'archive' },
  { id: 'users', labelKey: 'admin.ops_tab_users', icon: 'device' },
  { id: 'shares', labelKey: 'admin.ops_tab_shares', icon: 'share' },
  { id: 'audit', labelKey: 'admin.ops_tab_audit', icon: 'history' },
  { id: 'diagnostics', labelKey: 'admin.ops_tab_diagnostics', icon: 'medical' },
  { id: 'config', labelKey: 'admin.ops_tab_config', icon: 'settings' },
];

/** 服务端可修改的跨端功能开关（/admin/users/:id/client-state settings） */
const CLIENT_SETTING_OPTIONS = [
  { key: 'allowScreenshot', labelKey: 'admin.ops_cs_allow_screenshot' },
  { key: 'diagnosticsEnabled', labelKey: 'admin.ops_cs_diagnostics' },
  { key: 'reducedMotion', labelKey: 'admin.ops_cs_reduced_motion' },
] as const;

/* ============================== 展示小件 ============================== */

function fmtBytes(n: number | null): string {
  if (n == null) return '-';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function fmtUptime(sec: number): string {
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h${Math.floor((sec % 3600) / 60)}m`;
  return `${Math.floor(sec / 86400)}d${Math.floor((sec % 86400) / 3600)}h`;
}

function fmtTime(iso: string | null): string {
  if (!iso) return '-';
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return iso;
  return t.toLocaleString();
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-surface-border bg-surface-bg p-3">
      <div className="text-xs text-surface-muted">{label}</div>
      <div className="mt-1 text-lg font-semibold text-surface-fg">{value}</div>
      {hint ? <div className="mt-0.5 text-xs text-surface-muted">{hint}</div> : null}
    </div>
  );
}

function Th({ children }: { children: ReactNode }) {
  return (
    <th className="px-2 py-1.5 text-left text-xs font-semibold text-surface-muted">{children}</th>
  );
}

function Td({
  children,
  className = '',
  colSpan,
}: {
  children: ReactNode;
  className?: string;
  colSpan?: number;
}) {
  return (
    <td colSpan={colSpan} className={`px-2 py-1.5 align-top ${className}`}>
      {children}
    </td>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="py-8 text-center text-xs text-surface-muted">{text}</div>;
}

function ErrorNote({ text }: { text: string }) {
  return (
    <div className="rounded-lg border border-danger/40 bg-danger-soft p-3 text-xs text-danger">
      {text}
    </div>
  );
}

/* ============================== 数据钩子 ============================== */

interface Resource<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  refresh: () => void;
}

/** 只读资源：挂载即拉取，refresh 手动重拉。错误文案走 errorText（服务端语义优先） */
function useAdminResource<T>(token: string, apiBase: string, path: string): Resource<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    createAdminApi(apiBase, token)
      .get<T>(path)
      .then((d) => {
        if (alive) {
          setData(d);
          setLoading(false);
        }
      })
      .catch((e) => {
        if (alive) {
          setError(errorText(e));
          setLoading(false);
        }
      });
    return () => {
      alive = false;
    };
  }, [token, apiBase, path, tick]);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  return { data, error, loading, refresh };
}

/* ============================== token 门禁 ============================== */

type GateState =
  | { kind: 'checking' }
  | { kind: 'input' }
  | { kind: 'disabled' }
  | { kind: 'unauthorized' }
  | { kind: 'error'; message: string };

function TokenGate({
  apiBase,
  onReady,
  onCancel,
}: {
  apiBase: string;
  onReady: (token: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [token, setToken] = useState('');
  const [state, setState] = useState<GateState>({ kind: 'checking' });
  const [busy, setBusy] = useState(false);

  const probe = useCallback(
    async (candidate: string) => {
      setBusy(true);
      try {
        await createAdminApi(apiBase, candidate).get<AdminOverview>('/overview');
        saveAdminToken(candidate);
        onReady(candidate);
      } catch (e) {
        if (e instanceof AdminApiError && e.status === 503) {
          setState({ kind: 'disabled' });
        } else if (e instanceof AdminApiError && e.status === 401) {
          setState({ kind: 'unauthorized' });
        } else {
          setState({ kind: 'error', message: errorText(e) });
        }
      } finally {
        setBusy(false);
      }
    },
    [apiBase, onReady]
  );

  useEffect(() => {
    const saved = loadAdminToken();
    if (saved) void probe(saved);
    else setState({ kind: 'input' });
  }, [probe]);

  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-lg border border-surface-border bg-surface-card p-5">
        <h3 className="flex items-center gap-2 text-base font-semibold text-surface-fg">
          <Icon name="lock" size={16} />
          {t('admin.ops_token_title')}
        </h3>
        <p className="mt-2 text-xs text-surface-muted">{t('admin.ops_token_hint')}</p>

        {state.kind === 'checking' ? (
          <div className="mt-4 flex items-center gap-2 text-xs text-surface-muted">
            <Icon name="loader" size={14} className="animate-spin" />
            {t('admin.ops_token_checking')}
          </div>
        ) : (
          <form
            className="mt-4 space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (token.trim()) void probe(token.trim());
            }}
          >
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="ADMIN_TOKEN"
              autoComplete="off"
              aria-label={t('admin.ops_token_title')}
              className="w-full rounded-lg border border-surface-border bg-surface-bg px-3 py-2 text-sm text-surface-fg focus:border-accent"
            />
            {state.kind === 'disabled' ? <ErrorNote text={t('admin.ops_disabled')} /> : null}
            {state.kind === 'unauthorized' ? (
              <ErrorNote text={t('admin.ops_unauthorized')} />
            ) : null}
            {state.kind === 'error' ? <ErrorNote text={state.message} /> : null}
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={busy || !token.trim()}
                className="flex-1 rounded-lg bg-accent-strong px-3 py-2 text-sm font-medium text-accent-strong-on transition-colors hover:bg-accent-strong-hover disabled:opacity-50"
              >
                {busy ? t('admin.ops_token_checking') : t('admin.ops_token_submit')}
              </button>
              <button
                type="button"
                onClick={onCancel}
                className="rounded-lg border border-surface-border px-3 py-2 text-sm text-surface-fg transition-colors hover:bg-surface-bg"
              >
                {t('common.cancel')}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

/* ============================== 概览 ============================== */

function OverviewTab({ token, apiBase }: { token: string; apiBase: string }) {
  const { t } = useTranslation();
  const { data, error, loading, refresh } = useAdminResource<AdminOverview>(
    token,
    apiBase,
    '/overview'
  );
  const [metricsOpen, setMetricsOpen] = useState(false);
  const [metricsText, setMetricsText] = useState<string | null>(null);
  const [metricsErr, setMetricsErr] = useState<string | null>(null);
  const [metricsBusy, setMetricsBusy] = useState(false);

  // 指标是按需拉的纯文本：默认不请求，点开才取（metrics 可能未开启，
  // 那时服务端回 404 metrics_disabled，如实展示即可）。
  const loadMetrics = useCallback(async () => {
    if (metricsText) {
      setMetricsOpen((v) => !v);
      return;
    }
    setMetricsBusy(true);
    setMetricsErr(null);
    try {
      const api = createAdminApi(apiBase, token);
      setMetricsText(await api.getText('/metrics'));
      setMetricsOpen(true);
    } catch (e) {
      setMetricsErr(errorText(e));
    } finally {
      setMetricsBusy(false);
    }
  }, [apiBase, token, metricsText]);

  if (loading && !data)
    return (
      <div className="py-8 text-center text-xs text-surface-muted">{t('admin.ops_loading')}</div>
    );
  if (error && !data) return <ErrorNote text={error} />;
  if (!data) return <Empty text={t('admin.ops_empty')} />;
  const c = data.counts;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label={t('admin.ops_version')} value={data.version} hint={data.nodeEnv} />
        <Stat label={t('admin.ops_uptime')} value={fmtUptime(data.uptimeSeconds)} />
        <Stat label={t('admin.ops_db_size')} value={fmtBytes(data.dbSizeBytes)} />
        <Stat
          label={t('admin.ops_active_conn')}
          value={String(data.realtime.activeConnections)}
          hint={t('admin.ops_realtime_hint')}
        />
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label={t('admin.ops_users')} value={String(c.users)} />
        <Stat label={t('admin.ops_devices')} value={String(c.devices)} />
        <Stat
          label={t('admin.ops_notes')}
          value={String(c.notes)}
          hint={`${c.trashedNotes} ${t('admin.ops_trashed')}`}
        />
        <Stat
          label={t('admin.ops_shares')}
          value={String(c.shares)}
          hint={`${c.revokedShares} ${t('admin.ops_revoked')}`}
        />
        <Stat label={t('admin.ops_audit_events')} value={String(c.auditEvents)} />
        <Stat label={t('admin.ops_diagnostics')} value={String(c.diagnostics)} />
        <Stat
          label={t('admin.ops_backups_total')}
          value={String(data.backups.total)}
          hint={t('admin.ops_click_backups')}
        />
        <Stat label={t('admin.ops_last_backup')} value={data.backups.last ?? '-'} />
      </div>
      <div>
        <h4 className="mb-2 text-sm font-semibold text-surface-fg">
          {t('admin.ops_latest_users')}
        </h4>
        {data.latestUsers.length === 0 ? (
          <Empty text={t('admin.ops_empty')} />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-surface-border">
            <table className="w-full text-xs text-surface-fg">
              <thead className="bg-surface-bg">
                <tr>
                  <Th>{t('admin.ops_col_id')}</Th>
                  <Th>{t('admin.ops_col_created')}</Th>
                  <Th>{t('admin.ops_col_devices')}</Th>
                  <Th>{t('admin.ops_col_notes')}</Th>
                  <Th>{t('admin.ops_col_last_active')}</Th>
                </tr>
              </thead>
              <tbody>
                {data.latestUsers.map((u) => (
                  <tr key={u.id} className="border-t border-surface-border">
                    <Td className="font-mono">{u.id}</Td>
                    <Td>{fmtTime(u.created_at)}</Td>
                    <Td>{u.device_count}</Td>
                    <Td>{u.note_count}</Td>
                    <Td>{fmtTime(u.last_active)}</Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <h4 className="text-sm font-semibold text-surface-fg">{t('admin.ops_metrics')}</h4>
          <button
            type="button"
            onClick={() => void loadMetrics()}
            disabled={metricsBusy}
            className="rounded border border-surface-border px-2 py-1 text-xs text-surface-fg transition-colors hover:bg-surface-bg disabled:opacity-50"
          >
            {metricsBusy
              ? t('admin.ops_busy')
              : metricsOpen
                ? t('admin.ops_metrics_close')
                : t('admin.ops_metrics_open')}
          </button>
        </div>
        <p className="mb-2 text-xs text-surface-muted">{t('admin.ops_metrics_hint')}</p>
        {metricsErr ? <ErrorNote text={metricsErr} /> : null}
        {metricsOpen && metricsText !== null ? (
          <pre className="max-h-72 overflow-auto rounded-lg border border-surface-border bg-surface-bg p-3 font-mono text-xs leading-relaxed text-surface-fg">
            {metricsText}
          </pre>
        ) : null}
      </div>
      <div className="flex justify-end">
        <button
          type="button"
          onClick={refresh}
          className="rounded-lg border border-surface-border px-3 py-1.5 text-xs text-surface-fg transition-colors hover:bg-surface-bg"
        >
          {t('admin.ops_refresh')}
        </button>
      </div>
    </div>
  );
}

/* ============================== 备份 ============================== */

function BackupsTab({ token, apiBase }: { token: string; apiBase: string }) {
  const { t } = useTranslation();
  const list = useAdminResource<BackupList>(token, apiBase, '/backups');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verify, setVerify] = useState<BackupVerifyResult | null>(null);
  const [verifyName, setVerifyName] = useState<string | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<BackupItem | null>(null);
  const [restoreText, setRestoreText] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<BackupItem | null>(null);

  const api = useMemo(() => createAdminApi(apiBase, token), [apiBase, token]);

  const run = useCallback(
    async (key: string, fn: () => Promise<unknown>, okMsg: string) => {
      setBusy(key);
      setError(null);
      setNotice(null);
      try {
        await fn();
        toast.success(okMsg);
        list.refresh();
      } catch (e) {
        const msg = errorText(e);
        setError(msg);
        toast.error(msg);
      } finally {
        setBusy(null);
      }
    },
    [list]
  );

  const handleVerify = async (item: BackupItem) => {
    setVerifyName(item.name);
    setVerify(null);
    await run(
      `verify:${item.name}`,
      async () => {
        const r = await api.post<BackupVerifyResult>(
          `/backups/${encodeURIComponent(item.name)}/verify`
        );
        setVerify(r);
      },
      t('admin.ops_verify_done')
    );
  };

  const handleDownload = async (item: BackupItem) => {
    await run(
      `dl:${item.name}`,
      async () => {
        const blob = await downloadBackup(apiBase, token, item.name);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = item.name;
        a.click();
        URL.revokeObjectURL(url);
      },
      t('admin.ops_download_done')
    );
  };

  const handleRestore = async () => {
    if (!restoreTarget) return;
    const target = restoreTarget;
    setRestoreTarget(null);
    setRestoreText('');
    await run(
      'restore',
      async () => {
        const r = await api.post<RestoreResult>(
          `/backups/${encodeURIComponent(target.name)}/restore`,
          { confirm: `restore:${target.name}` }
        );
        setNotice(t('admin.ops_restore_ok', { from: r.from, safety: r.safetyBackup }));
      },
      t('admin.ops_restore_done')
    );
  };

  if (list.loading && !list.data) {
    return (
      <div className="py-8 text-center text-xs text-surface-muted">{t('admin.ops_loading')}</div>
    );
  }
  if (list.error && !list.data) return <ErrorNote text={list.error} />;

  const items = list.data?.backups ?? [];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy !== null}
          onClick={() =>
            void run(
              'create',
              () => api.post<{ ok: boolean }>('/backups'),
              t('admin.ops_backup_created')
            )
          }
          className="rounded-lg bg-accent-strong px-3 py-1.5 text-xs font-medium text-accent-strong-on transition-colors hover:bg-accent-strong-hover disabled:opacity-50"
        >
          {busy === 'create' ? t('admin.ops_busy') : t('admin.ops_backup_create')}
        </button>
        <button
          type="button"
          onClick={list.refresh}
          className="rounded-lg border border-surface-border px-3 py-1.5 text-xs text-surface-fg transition-colors hover:bg-surface-bg"
        >
          {t('admin.ops_refresh')}
        </button>
        {list.data ? (
          <span className="text-xs text-surface-muted">
            {t('admin.ops_backup_dir')}: {list.data.dir} · {t('admin.ops_retention')}:{' '}
            {list.data.retention}
          </span>
        ) : null}
      </div>

      {error ? <ErrorNote text={error} /> : null}
      {notice ? (
        <div className="rounded-lg border border-success/40 bg-success-soft p-3 text-xs text-success">
          {notice}
        </div>
      ) : null}

      {items.length === 0 ? (
        <Empty text={t('admin.ops_backups_empty')} />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-surface-border">
          <table className="w-full text-xs text-surface-fg">
            <thead className="bg-surface-bg">
              <tr>
                <Th>{t('admin.ops_col_name')}</Th>
                <Th>{t('admin.ops_col_size')}</Th>
                <Th>{t('admin.ops_col_mtime')}</Th>
                <Th>{t('admin.ops_col_actions')}</Th>
              </tr>
            </thead>
            <tbody>
              {items.map((b) => (
                <tr key={b.name} className="border-t border-surface-border">
                  <Td className="font-mono">{b.name}</Td>
                  <Td>{fmtBytes(b.size)}</Td>
                  <Td>{fmtTime(b.mtime)}</Td>
                  <Td>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void handleVerify(b)}
                        className="rounded border border-surface-border px-2 py-1 text-xs text-surface-fg transition-colors hover:bg-surface-bg disabled:opacity-50"
                      >
                        {t('admin.ops_verify')}
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void handleDownload(b)}
                        className="rounded border border-surface-border px-2 py-1 text-xs text-surface-fg transition-colors hover:bg-surface-bg disabled:opacity-50"
                      >
                        {t('admin.ops_download')}
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => {
                          setRestoreTarget(b);
                          setRestoreText('');
                        }}
                        className="rounded border border-warning/60 px-2 py-1 text-xs text-warning transition-colors hover:bg-warning-soft disabled:opacity-50"
                      >
                        {t('admin.ops_restore')}
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => setDeleteTarget(b)}
                        className="rounded border border-danger/60 px-2 py-1 text-xs text-danger transition-colors hover:bg-danger-soft disabled:opacity-50"
                      >
                        {t('admin.ops_delete')}
                      </button>
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {verifyName && verify ? (
        <div className="rounded-lg border border-surface-border bg-surface-bg p-3 text-xs text-surface-fg">
          <div className="mb-1 font-semibold text-surface-fg">
            {t('admin.ops_verify_title', { name: verifyName })}
          </div>
          <div>
            {t('admin.ops_integrity')}:{' '}
            {verify.integrity === 'ok' ? t('admin.ops_ok') : t('admin.ops_fail')} ·{' '}
            {t('admin.ops_schema_version')}: {verify.schemaVersion ?? '-'} · {t('admin.ops_tables')}
            : {verify.tables} · {t('admin.ops_users')}: {verify.users} · {t('admin.ops_col_size')}:{' '}
            {fmtBytes(verify.sizeBytes)} · {t('admin.ops_encrypted')}:{' '}
            {verify.encrypted ? t('admin.ops_yes') : t('admin.ops_no')}
          </div>
          {verify.error ? <div className="mt-1 text-danger">{verify.error}</div> : null}
        </div>
      ) : null}

      {restoreTarget ? (
        <ConfirmDialog
          title={t('admin.ops_restore_title', { name: restoreTarget.name })}
          message={t('admin.ops_restore_hint')}
          confirmLabel={t('admin.ops_restore_submit')}
          variant="danger"
          confirmDisabled={restoreText.trim() !== `restore:${restoreTarget.name}`}
          onConfirm={() => void handleRestore()}
          onCancel={() => {
            setRestoreTarget(null);
            setRestoreText('');
          }}
        >
          <input
            value={restoreText}
            onChange={(e) => setRestoreText(e.target.value)}
            placeholder={`restore:${restoreTarget.name}`}
            aria-label={t('admin.ops_restore_confirm_label')}
            className="mt-3 w-full rounded-lg border border-surface-border bg-surface-bg px-3 py-2 font-mono text-xs text-surface-fg focus:border-accent"
          />
        </ConfirmDialog>
      ) : null}

      {deleteTarget ? (
        <ConfirmDialog
          title={t('admin.ops_delete_backup_title')}
          message={t('admin.ops_delete_backup_msg', { name: deleteTarget.name })}
          confirmLabel={t('admin.ops_delete')}
          variant="danger"
          onConfirm={() => {
            const target = deleteTarget;
            setDeleteTarget(null);
            void run(
              `del:${target.name}`,
              () => api.del(`/backups/${encodeURIComponent(target.name)}`),
              t('admin.ops_deleted')
            );
          }}
          onCancel={() => setDeleteTarget(null)}
        />
      ) : null}
    </div>
  );
}

/* ============================== 用户与设备 ============================== */

function UsersTab({ token, apiBase }: { token: string; apiBase: string }) {
  const { t } = useTranslation();
  const users = useAdminResource<AdminUsersResponse>(token, apiBase, '/users');
  const api = useMemo(() => createAdminApi(apiBase, token), [apiBase, token]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdminUserDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [clientState, setClientState] = useState<AdminClientState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminUser | null>(null);

  const toggle = async (u: AdminUser) => {
    if (expanded === u.id) {
      setExpanded(null);
      return;
    }
    setExpanded(u.id);
    setDetail(null);
    setClientState(null);
    setDetailError(null);
    try {
      const [d, cs] = await Promise.all([
        api.get<AdminUserDetail>(`/users/${encodeURIComponent(u.id)}`),
        api
          .get<AdminClientState>(`/users/${encodeURIComponent(u.id)}/client-state`)
          .catch(() => null),
      ]);
      setDetail(d);
      setClientState(cs);
    } catch (e) {
      setDetailError(errorText(e));
    }
  };

  /** 服务端修改用户跨端配置（/admin/users/:id/client-state，落库并广播 state_changed） */
  const patchClientState = async (userId: string, settings: Record<string, boolean>) => {
    setBusy('client-state');
    setError(null);
    try {
      const next = await api.patch<AdminClientState>(
        `/users/${encodeURIComponent(userId)}/client-state`,
        { settings }
      );
      setClientState(next);
      toast.success(t('admin.ops_cs_updated_ok'));
    } catch (e) {
      const msg = errorText(e);
      setError(msg);
      toast.error(msg);
    } finally {
      setBusy(null);
    }
  };

  const runAction = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      toast.success(ok);
      setDetail(null);
      setExpanded(null);
      users.refresh();
    } catch (e) {
      const msg = errorText(e);
      setError(msg);
      toast.error(msg);
    } finally {
      setBusy(null);
    }
  };

  if (users.loading && !users.data) {
    return (
      <div className="py-8 text-center text-xs text-surface-muted">{t('admin.ops_loading')}</div>
    );
  }
  if (users.error && !users.data) return <ErrorNote text={users.error} />;
  const rows = users.data?.users ?? [];
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={users.refresh}
          className="rounded-lg border border-surface-border px-3 py-1.5 text-xs text-surface-fg transition-colors hover:bg-surface-bg"
        >
          {t('admin.ops_refresh')}
        </button>
        {error ? <span className="text-xs text-danger">{error}</span> : null}
      </div>
      {rows.length === 0 ? (
        <Empty text={t('admin.ops_empty')} />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-surface-border">
          <table className="w-full text-xs text-surface-fg">
            <thead className="bg-surface-bg">
              <tr>
                <Th>{t('admin.ops_col_id')}</Th>
                <Th>{t('admin.ops_col_created')}</Th>
                <Th>{t('admin.ops_col_devices')}</Th>
                <Th>{t('admin.ops_col_notes')}</Th>
                <Th>{t('admin.ops_col_shares')}</Th>
                <Th>{t('admin.ops_col_last_active')}</Th>
                <Th>{t('admin.ops_col_actions')}</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => (
                <Fragment key={u.id}>
                  <tr key={u.id} className="border-t border-surface-border">
                    <Td className="font-mono">{u.id}</Td>
                    <Td>{fmtTime(u.created_at)}</Td>
                    <Td>{u.device_count}</Td>
                    <Td>{u.note_count}</Td>
                    <Td>{u.share_count}</Td>
                    <Td>{fmtTime(u.last_active)}</Td>
                    <Td>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => void toggle(u)}
                          aria-expanded={expanded === u.id}
                          className="rounded border border-surface-border px-2 py-1 text-xs text-surface-fg transition-colors hover:bg-surface-bg"
                        >
                          {expanded === u.id ? t('admin.ops_collapse') : t('admin.ops_expand')}
                        </button>
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => setDeleteTarget(u)}
                          className="rounded border border-danger/60 px-2 py-1 text-xs text-danger transition-colors hover:bg-danger-soft disabled:opacity-50"
                        >
                          {t('admin.ops_delete_user')}
                        </button>
                      </div>
                    </Td>
                  </tr>
                  {expanded === u.id ? (
                    <tr className="border-t border-surface-border bg-surface-bg/60">
                      <Td colSpan={7}>
                        {detailError ? (
                          <ErrorNote text={detailError} />
                        ) : !detail ? (
                          <div className="py-2 text-xs text-surface-muted">
                            {t('admin.ops_loading')}
                          </div>
                        ) : (
                          <>
                            {detail.devices.length === 0 ? (
                              <div className="py-2 text-xs text-surface-muted">
                                {t('admin.ops_no_devices')}
                              </div>
                            ) : (
                              <table className="w-full text-xs text-surface-fg">
                                <thead>
                                  <tr>
                                    <Th>{t('admin.ops_col_device_name')}</Th>
                                    <Th>{t('admin.ops_col_platform')}</Th>
                                    <Th>{t('admin.ops_col_last_active')}</Th>
                                    <Th>{t('admin.ops_col_session')}</Th>
                                    <Th>{t('admin.ops_col_actions')}</Th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {detail.devices.map((d) => (
                                    <tr key={d.id} className="border-t border-surface-border">
                                      <Td>{d.name}</Td>
                                      <Td>{d.platform}</Td>
                                      <Td>{fmtTime(d.last_active_at)}</Td>
                                      <Td>
                                        {d.has_session ? t('admin.ops_yes') : t('admin.ops_no')}
                                      </Td>
                                      <Td>
                                        <button
                                          type="button"
                                          disabled={busy !== null || !d.has_session}
                                          onClick={() =>
                                            void runAction(
                                              `revoke:${d.id}`,
                                              () =>
                                                api.post(
                                                  `/users/${encodeURIComponent(u.id)}/devices/${encodeURIComponent(d.id)}/revoke`
                                                ),
                                              t('admin.ops_device_revoked')
                                            )
                                          }
                                          className="rounded border border-warning/60 px-2 py-1 text-xs text-warning transition-colors hover:bg-warning-soft disabled:opacity-50"
                                        >
                                          {t('admin.ops_revoke_device')}
                                        </button>
                                      </Td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                            {clientState ? (
                              <div className="mt-3 rounded-lg border border-surface-border bg-surface-bg/40 p-2.5">
                                <div className="mb-1.5 text-xs font-semibold text-surface-muted">
                                  {t('admin.ops_client_state')}
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  {CLIENT_SETTING_OPTIONS.map((opt) => {
                                    const on = clientState.settings[opt.key] === true;
                                    return (
                                      <button
                                        key={opt.key}
                                        type="button"
                                        disabled={busy !== null}
                                        onClick={() =>
                                          void patchClientState(u.id, { [opt.key]: !on })
                                        }
                                        className={`rounded border px-2 py-1 text-xs transition-colors disabled:opacity-50 ${
                                          on
                                            ? 'border-accent bg-accent-soft/40 text-accent-text'
                                            : 'border-surface-border text-surface-fg hover:bg-surface-bg'
                                        }`}
                                      >
                                        {t(opt.labelKey)}:{' '}
                                        {on ? t('admin.ops_yes') : t('admin.ops_no')}
                                      </button>
                                    );
                                  })}
                                </div>
                                <div className="mt-1.5 text-xs text-surface-muted">
                                  {t('admin.ops_cs_open_note')}:{' '}
                                  {typeof clientState.state.openNoteId === 'string'
                                    ? clientState.state.openNoteId
                                    : t('admin.ops_none')}{' '}
                                  · {t('admin.ops_cs_editing')}:{' '}
                                  {clientState.state.editing === true
                                    ? t('admin.ops_yes')
                                    : t('admin.ops_no')}{' '}
                                  · {t('admin.ops_cs_updated')}:{' '}
                                  {clientState.updatedAt
                                    ? `${fmtTime(clientState.updatedAt)} (${clientState.updatedBy})`
                                    : t('admin.ops_none')}
                                </div>
                              </div>
                            ) : null}
                          </>
                        )}
                      </Td>
                    </tr>
                  ) : null}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {deleteTarget ? (
        <ConfirmDialog
          title={t('admin.ops_delete_user_title')}
          message={t('admin.ops_delete_user_msg', { id: deleteTarget.id })}
          confirmLabel={t('admin.ops_delete_user')}
          variant="danger"
          onConfirm={() => {
            const target = deleteTarget;
            setDeleteTarget(null);
            void runAction(
              `del:${target.id}`,
              () => api.del(`/users/${encodeURIComponent(target.id)}`, { confirm: 'delete' }),
              t('admin.ops_user_deleted')
            );
          }}
          onCancel={() => setDeleteTarget(null)}
        />
      ) : null}
    </div>
  );
}

/* ============================== 分享 ============================== */

function SharesTab({ token, apiBase }: { token: string; apiBase: string }) {
  const { t } = useTranslation();
  const shares = useAdminResource<AdminSharesResponse>(token, apiBase, '/shares');
  const api = useMemo(() => createAdminApi(apiBase, token), [apiBase, token]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<AdminShare | null>(null);

  const revoke = async (s: AdminShare) => {
    setRevokeTarget(null);
    setBusy(s.id);
    setError(null);
    try {
      await api.post(`/shares/${encodeURIComponent(s.id)}/revoke`);
      toast.success(t('admin.ops_share_revoked'));
      shares.refresh();
    } catch (e) {
      const msg = errorText(e);
      setError(msg);
      toast.error(msg);
    } finally {
      setBusy(null);
    }
  };

  if (shares.loading && !shares.data) {
    return (
      <div className="py-8 text-center text-xs text-surface-muted">{t('admin.ops_loading')}</div>
    );
  }
  if (shares.error && !shares.data) return <ErrorNote text={shares.error} />;
  const rows = shares.data?.shares ?? [];
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={shares.refresh}
          className="rounded-lg border border-surface-border px-3 py-1.5 text-xs text-surface-fg transition-colors hover:bg-surface-bg"
        >
          {t('admin.ops_refresh')}
        </button>
        {error ? <span className="text-xs text-danger">{error}</span> : null}
      </div>
      {rows.length === 0 ? (
        <Empty text={t('admin.ops_empty')} />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-surface-border">
          <table className="w-full text-xs text-surface-fg">
            <thead className="bg-surface-bg">
              <tr>
                <Th>{t('admin.ops_col_share')}</Th>
                <Th>{t('admin.ops_col_user')}</Th>
                <Th>{t('admin.ops_col_views')}</Th>
                <Th>{t('admin.ops_col_expires')}</Th>
                <Th>{t('admin.ops_col_state')}</Th>
                <Th>{t('admin.ops_col_actions')}</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id} className="border-t border-surface-border">
                  <Td className="font-mono">{s.token.slice(0, 10)}…</Td>
                  <Td className="font-mono">{s.user_id}</Td>
                  <Td>{s.view_count}</Td>
                  <Td>{fmtTime(s.expires_at)}</Td>
                  <Td>
                    {s.revoked ? (
                      <span className="text-danger">{t('admin.ops_revoked')}</span>
                    ) : (
                      <span className="text-success">{t('admin.ops_active')}</span>
                    )}
                  </Td>
                  <Td>
                    <button
                      type="button"
                      disabled={busy !== null || s.revoked === 1}
                      onClick={() => setRevokeTarget(s)}
                      className="rounded border border-warning/60 px-2 py-1 text-xs text-warning transition-colors hover:bg-warning-soft disabled:opacity-50"
                    >
                      {t('admin.ops_revoke_share')}
                    </button>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {revokeTarget ? (
        <ConfirmDialog
          title={t('admin.ops_revoke_share_title')}
          message={t('admin.ops_revoke_share_msg', { id: revokeTarget.id })}
          confirmLabel={t('admin.ops_revoke_share')}
          variant="danger"
          onConfirm={() => void revoke(revokeTarget)}
          onCancel={() => setRevokeTarget(null)}
        />
      ) : null}
    </div>
  );
}

/* ============================== 审计 ============================== */

function AuditTab({ token, apiBase }: { token: string; apiBase: string }) {
  const { t } = useTranslation();
  const { data, error, loading, refresh } = useAdminResource<AdminAuditResponse>(
    token,
    apiBase,
    '/audit?limit=100'
  );
  if (loading && !data)
    return (
      <div className="py-8 text-center text-xs text-surface-muted">{t('admin.ops_loading')}</div>
    );
  if (error && !data) return <ErrorNote text={error} />;
  const rows = data?.events ?? [];
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={refresh}
          className="rounded-lg border border-surface-border px-3 py-1.5 text-xs text-surface-fg transition-colors hover:bg-surface-bg"
        >
          {t('admin.ops_refresh')}
        </button>
        <span className="text-xs text-surface-muted">{t('admin.ops_audit_hint')}</span>
      </div>
      {rows.length === 0 ? (
        <Empty text={t('admin.ops_empty')} />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-surface-border">
          <table className="w-full text-xs text-surface-fg">
            <thead className="bg-surface-bg">
              <tr>
                <Th>ID</Th>
                <Th>{t('admin.ops_col_time')}</Th>
                <Th>{t('admin.ops_col_event')}</Th>
                <Th>{t('admin.ops_col_user')}</Th>
                <Th>{t('admin.ops_col_meta')}</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id} className="border-t border-surface-border">
                  <Td>{e.id}</Td>
                  <Td>{fmtTime(e.created_at)}</Td>
                  <Td className="font-mono">{e.event}</Td>
                  <Td className="font-mono">{e.user_id ?? '-'}</Td>
                  <Td className="font-mono">{e.meta ?? '-'}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ============================== 诊断 ============================== */

function DiagnosticsTab({ token, apiBase }: { token: string; apiBase: string }) {
  const { t } = useTranslation();
  const { data, error, loading, refresh } = useAdminResource<AdminDiagnosticsResponse>(
    token,
    apiBase,
    '/diagnostics?limit=100'
  );
  const api = useMemo(() => createAdminApi(apiBase, token), [apiBase, token]);
  const [confirmClear, setConfirmClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const clear = async () => {
    setConfirmClear(false);
    setBusy(true);
    setErr(null);
    try {
      await api.del('/diagnostics');
      toast.success(t('admin.ops_diagnostics_cleared'));
      refresh();
    } catch (e) {
      const msg = errorText(e);
      setErr(msg);
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  };

  if (loading && !data)
    return (
      <div className="py-8 text-center text-xs text-surface-muted">{t('admin.ops_loading')}</div>
    );
  if (error && !data) return <ErrorNote text={error} />;
  const rows = data?.events ?? [];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={refresh}
          className="rounded-lg border border-surface-border px-3 py-1.5 text-xs text-surface-fg transition-colors hover:bg-surface-bg"
        >
          {t('admin.ops_refresh')}
        </button>
        <button
          type="button"
          disabled={busy || rows.length === 0}
          onClick={() => setConfirmClear(true)}
          className="rounded-lg border border-danger/60 px-3 py-1.5 text-xs text-danger transition-colors hover:bg-danger-soft disabled:opacity-50"
        >
          {t('admin.ops_clear_diagnostics')}
        </button>
        {err ? <span className="text-xs text-danger">{err}</span> : null}
      </div>
      {rows.length === 0 ? (
        <Empty text={t('admin.ops_empty')} />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-surface-border">
          <table className="w-full text-xs text-surface-fg">
            <thead className="bg-surface-bg">
              <tr>
                <Th>ID</Th>
                <Th>{t('admin.ops_col_time')}</Th>
                <Th>{t('admin.ops_col_kind')}</Th>
                <Th>{t('admin.ops_col_message')}</Th>
                <Th>{t('admin.ops_col_platform')}</Th>
                <Th>{t('admin.ops_col_version')}</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id} className="border-t border-surface-border">
                  <Td>{d.id}</Td>
                  <Td>{fmtTime(d.created_at)}</Td>
                  <Td className="font-mono">{d.kind}</Td>
                  <Td>{d.message}</Td>
                  <Td>{d.platform}</Td>
                  <Td>{d.client_version}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {confirmClear ? (
        <ConfirmDialog
          title={t('admin.ops_clear_diagnostics_title')}
          message={t('admin.ops_clear_diagnostics_msg')}
          confirmLabel={t('admin.ops_clear_diagnostics')}
          variant="danger"
          onConfirm={() => void clear()}
          onCancel={() => setConfirmClear(false)}
        />
      ) : null}
    </div>
  );
}

/* ============================== 配置 ============================== */

function ConfigTab({ token, apiBase }: { token: string; apiBase: string }) {
  const { t } = useTranslation();
  const { data, error, loading, refresh } = useAdminResource<AdminConfigView>(
    token,
    apiBase,
    '/config'
  );
  const policy = useAdminResource<AdminUpdatePolicy>(token, apiBase, '/config/update-policy');
  const ota = useAdminResource<AdminOtaStatus>(token, apiBase, '/config/ota');
  const api = useMemo(() => createAdminApi(apiBase, token), [apiBase, token]);
  const [endpoint, setEndpoint] = useState('');
  const [endpointMsg, setEndpointMsg] = useState<string | null>(null);
  const [endpointErr, setEndpointErr] = useState<string | null>(null);
  const [policyForm, setPolicyForm] = useState({ force: '', min: '', recommended: '' });
  const [policyMsg, setPolicyMsg] = useState<string | null>(null);
  const [policyErr, setPolicyErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [otaBusy, setOtaBusy] = useState(false);
  const [otaMsg, setOtaMsg] = useState<string | null>(null);
  const [otaErr, setOtaErr] = useState<string | null>(null);

  const readEndpoint = useCallback(async () => {
    try {
      const r = await api.get<ServerEndpoint>('/config/server-endpoint');
      setEndpoint(r.serverUrl ?? '');
    } catch (e) {
      setEndpointErr(errorText(e));
    }
  }, [api]);

  useEffect(() => {
    void readEndpoint();
  }, [readEndpoint]);

  // 政策加载后回填表单（仅在表单为空时，避免编辑中被回填打断）
  useEffect(() => {
    const p = policy.data;
    if (!p) return;
    setPolicyForm((prev) =>
      prev.force === '' && prev.min === '' && prev.recommended === ''
        ? {
            force: p.forceUpdateVersion ?? '',
            min: p.minClientVersion,
            recommended: p.recommendedClientVersion,
          }
        : prev
    );
  }, [policy.data]);

  const savePolicy = async () => {
    setBusy('policy');
    setPolicyErr(null);
    setPolicyMsg(null);
    try {
      await api.post('/config/update-policy', {
        forceUpdateVersion: policyForm.force.trim(),
        minClientVersion: policyForm.min.trim(),
        recommendedClientVersion: policyForm.recommended.trim(),
      });
      setPolicyMsg(t('admin.ops_policy_saved'));
      toast.success(t('admin.ops_policy_saved'));
      policy.refresh();
    } catch (e) {
      const msg = errorText(e);
      setPolicyErr(msg);
      toast.error(msg);
    } finally {
      setBusy(null);
    }
  };

  const toggleOta = async (enabled: boolean) => {
    setOtaBusy(true);
    setOtaErr(null);
    setOtaMsg(null);
    try {
      await api.post<AdminOtaStatus>('/config/ota', { enabled });
      setOtaMsg(t(enabled ? 'admin.ops_ota_turned_on' : 'admin.ops_ota_turned_off'));
      toast.success(t(enabled ? 'admin.ops_ota_turned_on' : 'admin.ops_ota_turned_off'));
      ota.refresh();
    } catch (e) {
      const msg = errorText(e);
      setOtaErr(msg);
      toast.error(msg);
    } finally {
      setOtaBusy(false);
    }
  };

  const writeEndpoint = async () => {
    setBusy('endpoint');
    setEndpointErr(null);
    setEndpointMsg(null);
    try {
      const r = await api.post<{ serverUrl: string; note: string }>('/config/server-endpoint', {
        serverUrl: endpoint.trim(),
      });
      setEndpoint(r.serverUrl);
      setEndpointMsg(r.note);
      toast.success(t('admin.ops_endpoint_saved'));
    } catch (e) {
      const msg = errorText(e);
      setEndpointErr(msg);
      toast.error(msg);
    } finally {
      setBusy(null);
    }
  };

  const maintenance = async () => {
    setBusy('maintenance');
    setNotice(null);
    try {
      const r = await api.post<{ purgedTrash: number; prunedAudit: number }>('/maintenance');
      setNotice(t('admin.ops_maintenance_done', { trash: r.purgedTrash, audit: r.prunedAudit }));
      refresh();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const restart = async () => {
    setConfirmRestart(false);
    setBusy('restart');
    setNotice(null);
    try {
      const r = await api.post<{ note: string }>('/server/restart', { confirm: 'restart' });
      setNotice(r.note);
    } catch (e) {
      const msg = errorText(e);
      setNotice(msg);
      toast.error(msg);
    } finally {
      setBusy(null);
    }
  };

  if (loading && !data)
    return (
      <div className="py-8 text-center text-xs text-surface-muted">{t('admin.ops_loading')}</div>
    );
  if (error && !data) return <ErrorNote text={error} />;
  if (!data) return <Empty text={t('admin.ops_empty')} />;

  const allowRestart = data.config.adminAllowRestart === true;
  const entries = Object.entries(data.config);
  const otaStatus = ota.data;
  return (
    <div className="space-y-5">
      <div>
        <h4 className="mb-2 text-sm font-semibold text-surface-fg">
          {t('admin.ops_server_config')}
        </h4>
        <p className="mb-2 text-xs text-surface-muted">{t('admin.ops_server_config_hint')}</p>
        <div className="overflow-x-auto rounded-lg border border-surface-border">
          <table className="w-full text-xs text-surface-fg">
            <thead className="bg-surface-bg">
              <tr>
                <Th>{t('admin.ops_col_key')}</Th>
                <Th>{t('admin.ops_col_value')}</Th>
              </tr>
            </thead>
            <tbody>
              {entries.map(([k, v]) => {
                // 密钥类字段服务端只回 { set: boolean }，这里如实翻译，不猜值
                const secret = v !== null && typeof v === 'object' && 'set' in v;
                const value = secret
                  ? (v as { set: unknown }).set === true
                    ? t('admin.ops_config_set')
                    : t('admin.ops_config_unset')
                  : v === null || v === ''
                    ? '-'
                    : String(v);
                return (
                  <tr key={k} className="border-t border-surface-border">
                    <Td className="font-mono">{k}</Td>
                    <Td>{value}</Td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {data.canonicalServerUrl ? (
          <p className="mt-1 text-xs text-surface-muted">
            {t('admin.ops_canonical_url')}:{' '}
            <span className="font-mono">{data.canonicalServerUrl}</span>
          </p>
        ) : null}
      </div>
      <div>
        <h4 className="mb-2 text-sm font-semibold text-surface-fg">
          {t('admin.ops_server_endpoint')}
        </h4>
        <div className="flex flex-wrap gap-2">
          <input
            value={endpoint}
            onChange={(e) => setEndpoint(e.target.value)}
            placeholder="https://notes.example.com"
            className="min-w-0 flex-1 rounded-lg border border-surface-border bg-surface-bg px-3 py-2 text-sm text-surface-fg focus:border-accent"
          />
          <button
            type="button"
            disabled={busy !== null || !endpoint.trim()}
            onClick={() => void writeEndpoint()}
            className="rounded-lg bg-accent-strong px-3 py-2 text-xs font-medium text-accent-strong-on transition-colors hover:bg-accent-strong-hover disabled:opacity-50"
          >
            {t('admin.ops_endpoint_save')}
          </button>
        </div>
        {endpointMsg ? <p className="mt-1 text-xs text-success">{endpointMsg}</p> : null}
        {endpointErr ? <p className="mt-1 text-xs text-danger">{endpointErr}</p> : null}
      </div>

      <div>
        <h4 className="mb-2 text-sm font-semibold text-surface-fg">
          {t('admin.ops_policy_title')}
        </h4>
        <p className="mb-2 text-xs text-surface-muted">{t('admin.ops_policy_hint')}</p>
        <div className="grid gap-2 sm:grid-cols-3">
          <label className="block">
            <span className="mb-1 block text-xs text-surface-muted">
              {t('admin.ops_policy_force')}
            </span>
            <input
              value={policyForm.force}
              onChange={(e) => setPolicyForm((p) => ({ ...p, force: e.target.value }))}
              placeholder="2.5.0"
              className="w-full rounded-lg border border-surface-border bg-surface-bg px-3 py-2 text-sm text-surface-fg focus:border-accent"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-surface-muted">
              {t('admin.ops_policy_min')}
            </span>
            <input
              value={policyForm.min}
              onChange={(e) => setPolicyForm((p) => ({ ...p, min: e.target.value }))}
              placeholder="2.0.2"
              className="w-full rounded-lg border border-surface-border bg-surface-bg px-3 py-2 text-sm text-surface-fg focus:border-accent"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-surface-muted">
              {t('admin.ops_policy_recommended')}
            </span>
            <input
              value={policyForm.recommended}
              onChange={(e) => setPolicyForm((p) => ({ ...p, recommended: e.target.value }))}
              placeholder="2.5.56"
              className="w-full rounded-lg border border-surface-border bg-surface-bg px-3 py-2 text-sm text-surface-fg focus:border-accent"
            />
          </label>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void savePolicy()}
            className="rounded-lg bg-accent-strong px-3 py-1.5 text-xs font-medium text-accent-strong-on transition-colors hover:bg-accent-strong-hover disabled:opacity-50"
          >
            {t('admin.ops_policy_save')}
          </button>
          {policy.data ? (
            <span className="text-xs text-surface-muted">
              {t('admin.ops_policy_source', {
                source: t(
                  policy.data.sources.forceUpdateVersion === 'db'
                    ? 'admin.ops_policy_source_db'
                    : 'admin.ops_policy_source_env'
                ),
              })}
            </span>
          ) : null}
        </div>
        {policyMsg ? <p className="mt-1 text-xs text-success">{policyMsg}</p> : null}
        {policyErr ? <p className="mt-1 text-xs text-danger">{policyErr}</p> : null}
      </div>

      <div data-testid="admin-ota-card">
        <h4 className="mb-2 text-sm font-semibold text-surface-fg">{t('admin.ops_ota_title')}</h4>
        <p className="mb-2 text-xs text-surface-muted">{t('admin.ops_ota_hint')}</p>
        {otaStatus ? (
          <div className="rounded-lg border border-surface-border p-3 text-xs text-surface-fg">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded px-1.5 py-0.5 ${
                  otaStatus.enabled
                    ? 'bg-success-soft text-success'
                    : 'bg-surface-bg text-surface-muted'
                }`}
              >
                {otaStatus.enabled ? t('admin.ops_ota_state_on') : t('admin.ops_ota_state_off')}
              </span>
              <span className="text-surface-muted">
                {t('admin.ops_ota_source', {
                  source: t(
                    otaStatus.source === 'db'
                      ? 'admin.ops_policy_source_db'
                      : 'admin.ops_policy_source_env'
                  ),
                })}
              </span>
              <button
                type="button"
                disabled={otaBusy || busy !== null}
                onClick={() => void toggleOta(!otaStatus.enabled)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                  otaStatus.enabled
                    ? 'border border-danger/60 text-danger hover:bg-danger-soft'
                    : 'bg-accent-strong text-accent-strong-on hover:bg-accent-strong-hover'
                }`}
              >
                {otaStatus.enabled ? t('admin.ops_ota_disable') : t('admin.ops_ota_enable')}
              </button>
            </div>
            {otaStatus.bundle ? (
              <dl className="mt-3 grid gap-x-4 gap-y-1 sm:grid-cols-2">
                <dt className="text-surface-muted">{t('admin.ops_ota_version')}</dt>
                <dd className="font-mono">{otaStatus.bundle.version}</dd>
                <dt className="text-surface-muted">{t('admin.ops_ota_runtime')}</dt>
                <dd className="font-mono">{otaStatus.bundle.runtimeVersion}</dd>
                <dt className="text-surface-muted">{t('admin.ops_ota_size')}</dt>
                <dd className="font-mono">{Math.round(otaStatus.bundle.size / 1024)} KB</dd>
                <dt className="text-surface-muted">{t('admin.ops_ota_hash')}</dt>
                <dd className="break-all font-mono">{otaStatus.bundle.hash}</dd>
              </dl>
            ) : (
              <p className="mt-3 text-surface-muted">
                {otaStatus.problem === 'disabled'
                  ? t('admin.ops_ota_problem_disabled')
                  : t('admin.ops_ota_problem_missing')}
              </p>
            )}
          </div>
        ) : ota.error ? (
          <ErrorNote text={ota.error} />
        ) : (
          <div className="py-2 text-xs text-surface-muted">{t('admin.ops_loading')}</div>
        )}
        {otaMsg ? <p className="mt-1 text-xs text-success">{otaMsg}</p> : null}
        {otaErr ? <p className="mt-1 text-xs text-danger">{otaErr}</p> : null}
      </div>

      <div>
        <h4 className="mb-2 text-sm font-semibold text-surface-fg">
          {t('admin.ops_maintenance_title')}
        </h4>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void maintenance()}
            className="rounded-lg border border-surface-border px-3 py-1.5 text-xs text-surface-fg transition-colors hover:bg-surface-bg disabled:opacity-50"
          >
            {t('admin.ops_run_maintenance')}
          </button>
          <button
            type="button"
            disabled={busy !== null || !allowRestart}
            onClick={() => setConfirmRestart(true)}
            className="rounded-lg border border-danger/60 px-3 py-1.5 text-xs text-danger transition-colors hover:bg-danger-soft disabled:opacity-50"
          >
            {t('admin.ops_restart')}
          </button>
        </div>
        <p className="mt-1 text-xs text-surface-muted">
          {allowRestart ? t('admin.ops_restart_hint_on') : t('admin.ops_restart_hint_off')}
        </p>
        {notice ? <p className="mt-2 text-xs text-success">{notice}</p> : null}
      </div>

      {confirmRestart ? (
        <ConfirmDialog
          title={t('admin.ops_restart_title')}
          message={t('admin.ops_restart_confirm_msg')}
          confirmLabel={t('admin.ops_restart')}
          variant="danger"
          onConfirm={() => void restart()}
          onCancel={() => setConfirmRestart(false)}
        />
      ) : null}
    </div>
  );
}

/* ============================== 主体 ============================== */

export function AdminConsole({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [token, setToken] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>('overview');
  const apiBase = useMemo(() => getConfig().apiBase, []);
  const tabListRef = useRef<HTMLDivElement>(null);

  // tablist 键盘导航：左右切相邻、Home/End 到两端，切完把焦点带过去（WAI-ARIA tabs 约定）
  const onTabListKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    e.preventDefault();
    const idx = TABS.findIndex((tb) => tb.id === tab);
    let next = idx;
    if (e.key === 'ArrowLeft') next = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === 'ArrowRight') next = (idx + 1) % TABS.length;
    else if (e.key === 'Home') next = 0;
    else next = TABS.length - 1;
    const target = TABS[next];
    if (!target) return;
    setTab(target.id);
    tabListRef.current?.querySelector<HTMLButtonElement>(`[data-tab="${target.id}"]`)?.focus();
  };

  const logout = () => {
    clearAdminToken();
    setToken(null);
    setTab('overview');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center scrim p-4 backdrop-blur-[2px] sm:p-6"
      onClick={onClose}
    >
      <div
        className="flex h-[82vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl bg-surface-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-surface-border p-4">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-surface-fg">
            <Icon name="admin" size={18} />
            {t('admin.ops_title')}
          </h2>
          <div className="flex items-center gap-1">
            {token ? (
              <button
                type="button"
                onClick={logout}
                className="rounded px-2 py-1 text-xs text-surface-muted transition-colors hover:bg-surface-3 hover:text-text-primary"
              >
                {t('admin.ops_logout')}
              </button>
            ) : null}
            <button
              onClick={onClose}
              aria-label={t('common.close')}
              className="rounded p-1 text-text-tertiary transition-colors hover:bg-surface-3 hover:text-text-primary"
            >
              <Icon name="close" size={16} />
            </button>
          </div>
        </div>

        {token ? (
          <>
            <div
              role="tablist"
              ref={tabListRef}
              onKeyDown={onTabListKeyDown}
              className="flex overflow-x-auto border-b border-surface-border px-2"
            >
              {TABS.map((tb) => (
                <button
                  key={tb.id}
                  role="tab"
                  data-tab={tb.id}
                  aria-selected={tab === tb.id}
                  onClick={() => setTab(tb.id)}
                  className={`flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-xs font-medium transition-colors -mb-px ${
                    tab === tb.id
                      ? 'border-accent-strong text-accent-text'
                      : 'border-transparent text-surface-muted hover:text-surface-fg'
                  }`}
                >
                  <Icon name={tb.icon} size={14} />
                  {t(tb.labelKey)}
                </button>
              ))}
            </div>
            <div className="flex-1 overflow-y-auto p-4" role="tabpanel">
              {tab === 'overview' ? <OverviewTab token={token} apiBase={apiBase} /> : null}
              {tab === 'backups' ? <BackupsTab token={token} apiBase={apiBase} /> : null}
              {tab === 'users' ? <UsersTab token={token} apiBase={apiBase} /> : null}
              {tab === 'shares' ? <SharesTab token={token} apiBase={apiBase} /> : null}
              {tab === 'audit' ? <AuditTab token={token} apiBase={apiBase} /> : null}
              {tab === 'diagnostics' ? <DiagnosticsTab token={token} apiBase={apiBase} /> : null}
              {tab === 'config' ? <ConfigTab token={token} apiBase={apiBase} /> : null}
            </div>
          </>
        ) : (
          <TokenGate apiBase={apiBase} onReady={setToken} onCancel={onClose} />
        )}
      </div>
    </div>
  );
}
