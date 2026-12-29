/**
 * 服务端运维管理台组件回归
 *
 * 关注点是「图形界面真的把操作做完了」而不只是渲染：
 *  - token 门禁（未启用 503 / token 无效 401 / 正常进入）；
 *  - 每个标签页的关键动作确实带上正确的路径与 confirm 串；
 *  - 危险动作（恢复备份）必须键入确认串才允许提交；
 *  - 退出管理台会清掉会话内的 token。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { render, fireEvent, cleanup, waitFor } from '../test/render';
import { AdminConsole } from './AdminConsole';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string) => k,
    i18n: { language: 'zh-CN' },
  }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));

const m = vi.hoisted(() => {
  class AdminApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly code: string,
      message: string
    ) {
      super(message);
    }
  }
  return {
    AdminApiError,
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    del: vi.fn(),
    getText: vi.fn(),
    download: vi.fn(),
    loadAdminToken: vi.fn(() => null as string | null),
    saveAdminToken: vi.fn(),
    clearAdminToken: vi.fn(),
    overview: {
      version: '2.99.0',
      nodeEnv: 'production',
      uptimeSeconds: 3600,
      dbSizeBytes: 2048,
      counts: {
        users: 1,
        devices: 2,
        notes: 3,
        trashedNotes: 4,
        shares: 5,
        revokedShares: 6,
        auditEvents: 7,
        diagnostics: 8,
      },
      realtime: { activeConnections: 2 },
      backups: { total: 1, last: 'db-2026-01-01-00-00-00.sqlite' },
      latestUsers: [],
    },
    backupList: {
      dir: '/backups',
      retention: 30,
      backups: [
        { name: 'db-2026-01-01-00-00-00.sqlite', size: 1024, mtime: '2026-01-01T00:00:00.000Z' },
      ],
    },
    users: [
      {
        id: 'u1',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
        kdf_version: 1,
        device_count: 1,
        last_active: '2026-01-01T00:00:00.000Z',
        note_count: 3,
        share_count: 1,
      },
    ],
    userDetail: {
      user: { id: 'u1', created_at: '', updated_at: '', kdf_version: 1 },
      devices: [
        {
          id: 'd1',
          name: 'Pixel',
          platform: 'android',
          last_active_at: '2026-01-01T00:00:00.000Z',
          created_at: '2026-01-01T00:00:00.000Z',
          has_session: 1,
        },
      ],
    },
    shares: [
      {
        id: 's1',
        user_id: 'u1',
        note_id: 'n1',
        token: 'tok',
        expires_at: null,
        view_count: 2,
        revoked: 0,
        created_at: '2026-01-01T00:00:00.000Z',
        has_password: 0,
      },
    ],
    audit: [
      {
        id: 1,
        user_id: null,
        device_id: null,
        event: 'admin.backup_created',
        meta: null,
        created_at: '2026-01-01T00:00:00.000Z',
      },
    ],
    diagnostics: [
      {
        id: 1,
        kind: 'error',
        message: 'boom',
        stack: null,
        platform: 'web',
        client_version: '2.99.0',
        device_model: null,
        os_version: null,
        created_at: '2026-01-01T00:00:00.000Z',
      },
    ],
    configView: {
      config: {
        adminAllowRestart: false,
        nodeEnv: 'production',
        jwtSecret: { set: true },
        adminToken: { set: true },
        fieldEncryptionKey: { set: false },
      },
      canonicalServerUrl: null,
    },
  };
});

vi.mock('../lib/admin-api', () => ({
  createAdminApi: () => ({
    get: m.get,
    post: m.post,
    patch: m.patch,
    del: m.del,
    getText: m.getText,
  }),
  downloadBackup: m.download,
  loadAdminToken: m.loadAdminToken,
  saveAdminToken: m.saveAdminToken,
  clearAdminToken: m.clearAdminToken,
  AdminApiError: m.AdminApiError,
}));

vi.mock('../lib/config', () => ({
  getConfig: () => ({
    apiBase: 'https://api.example.com/api/v1',
    appName: 'DustNote',
    miniprogramAppId: '',
  }),
}));

vi.mock('../lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

/** GET /config/ota 的默认返回：开关开启、包已就绪；用例可按需替换成「未就绪」 */
const otaReady = {
  enabled: true,
  source: 'env' as const,
  bundle: {
    url: 'https://notes.example.com/downloads/dustnote-android.bundle',
    hash: `sha256:${'a'.repeat(64)}`,
    size: 2048,
    version: '2.5.55',
    runtimeVersion: '0123456789abcdef',
    signature: 'MEUCIQ==',
    algorithm: 'ecdsa-p256-sha256' as const,
  },
  problem: null,
};
let otaStatus: unknown = otaReady;

/** 按路径返回模拟数据；未登记的路径报错，避免「静默返回 undefined」 */
function routeGet(): void {
  m.get.mockImplementation(async (path: string) => {
    if (path === '/overview') return m.overview;
    if (path === '/backups') return m.backupList;
    if (path === '/users') return { users: m.users };
    if (path.endsWith('/client-state')) {
      return {
        version: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
        updatedBy: 'dev-a',
        settings: { allowScreenshot: true },
        state: { openNoteId: 'note-1', editing: false },
      };
    }
    if (path.startsWith('/users/')) return m.userDetail;
    if (path === '/shares') return { shares: m.shares };
    // 服务端返回的是包裹对象（{events,count}），不是裸数组——
    // 这里如实模拟，避免测试用裸数组把「rows.map is not a function」这种真实崩溃藏掉
    if (path.startsWith('/audit')) {
      return { events: m.audit, count: m.audit.length, retentionDays: 180 };
    }
    if (path.startsWith('/diagnostics')) {
      return { events: m.diagnostics, count: m.diagnostics.length };
    }
    if (path === '/config') return m.configView;
    if (path === '/config/server-endpoint') return { serverUrl: 'https://notes.example.com' };
    if (path === '/config/ota') return otaStatus;
    if (path === '/config/update-policy') {
      return {
        forceUpdateVersion: null,
        minClientVersion: '2.0.2',
        recommendedClientVersion: '2.99.0',
        eolDateForV0: null,
        sources: {
          forceUpdateVersion: 'env' as const,
          minClientVersion: 'env' as const,
          recommendedClientVersion: 'env' as const,
        },
      };
    }
    throw new m.AdminApiError(500, 'unexpected_path', `unexpected ${path}`);
  });
}

async function enterConsole(r: ReturnType<typeof render>): Promise<void> {
  fireEvent.change(r.getByPlaceholderText('ADMIN_TOKEN') as HTMLInputElement, 'tok');
  fireEvent.submit(r.container.querySelector('form')!);
  await waitFor(() => expect(r.queryByText('admin.ops_tab_overview')).toBeTruthy());
}

describe('AdminConsole', () => {
  beforeEach(() => {
    m.get.mockReset();
    m.post.mockReset();
    m.patch.mockReset();
    m.del.mockReset();
    m.getText.mockReset();
    m.download.mockReset();
    m.loadAdminToken.mockClear();
    m.saveAdminToken.mockClear();
    m.clearAdminToken.mockClear();
    m.loadAdminToken.mockReturnValue(null);
    otaStatus = otaReady;
    routeGet();
    m.post.mockResolvedValue({ ok: true });
    m.patch.mockResolvedValue({ ok: true });
    m.del.mockResolvedValue({ ok: true });
  });

  afterEach(() => cleanup());

  it('无 token → 显示令牌输入，且不自动进控制台', () => {
    const r = render(createElement(AdminConsole, { onClose: () => undefined }));
    expect(r.getByPlaceholderText('ADMIN_TOKEN')).toBeTruthy();
    expect(r.queryByText('admin.ops_tab_overview')).toBeNull();
  });

  it('503 → 如实显示「管理台未启用」，不诱导重试', async () => {
    m.get.mockRejectedValueOnce(new m.AdminApiError(503, 'admin_disabled', '管理台未启用'));
    const r = render(createElement(AdminConsole, { onClose: () => undefined }));
    fireEvent.change(r.getByPlaceholderText('ADMIN_TOKEN') as HTMLInputElement, 'tok');
    fireEvent.submit(r.container.querySelector('form')!);
    await waitFor(() => expect(r.queryByText('admin.ops_tab_overview')).toBeNull());
    expect(m.saveAdminToken).not.toHaveBeenCalled();
  });

  it('401 → 提示令牌无效', async () => {
    m.get.mockRejectedValueOnce(
      new m.AdminApiError(401, 'admin_unauthorized', '管理台 token 无效')
    );
    const r = render(createElement(AdminConsole, { onClose: () => undefined }));
    fireEvent.change(r.getByPlaceholderText('ADMIN_TOKEN') as HTMLInputElement, 'bad');
    fireEvent.submit(r.container.querySelector('form')!);
    await waitFor(() => expect(r.queryByText('admin.ops_unauthorized')).toBeTruthy());
  });

  it('正确 token → 进入控制台，七个标签 + 概览聚合', async () => {
    const r = render(createElement(AdminConsole, { onClose: () => undefined }));
    await enterConsole(r);
    expect(m.saveAdminToken).toHaveBeenCalledWith('tok');
    for (const k of ['overview', 'backups', 'users', 'shares', 'audit', 'diagnostics', 'config']) {
      expect(r.queryByText(`admin.ops_tab_${k}`)).toBeTruthy();
    }
    expect(r.queryByText('2.99.0')).toBeTruthy();
  });

  it('概览页：查看运行指标 → 拉取 /metrics 纯文本并展示', async () => {
    m.getText.mockResolvedValueOnce(
      '# HELP dustnote_up\n# TYPE dustnote_up gauge\ndustnote_up 1\n'
    );
    const r = render(createElement(AdminConsole, { onClose: () => undefined }));
    await enterConsole(r);
    fireEvent.click(r.getByText('admin.ops_metrics_open'));
    await waitFor(() => expect(m.getText).toHaveBeenCalledWith('/metrics'));
    expect(r.queryByText(/dustnote_up 1/)).toBeTruthy();
  });

  it('概览页：指标未开启（404）→ 如实展示错误，不崩不空白', async () => {
    m.getText.mockRejectedValueOnce(
      new m.AdminApiError(404, 'metrics_disabled', 'METRICS_ENABLED 未开启')
    );
    const r = render(createElement(AdminConsole, { onClose: () => undefined }));
    await enterConsole(r);
    fireEvent.click(r.getByText('admin.ops_metrics_open'));
    await waitFor(() => expect(r.queryByText(/METRICS_ENABLED/)).toBeTruthy());
    expect(r.queryByText('admin.ops_tab_overview')).toBeTruthy();
  });

  it('配置页：服务端配置只读表，密钥类只显示是否已配置', async () => {
    const r = render(createElement(AdminConsole, { onClose: () => undefined }));
    await enterConsole(r);
    fireEvent.click(r.getByText('admin.ops_tab_config'));
    await waitFor(() => expect(r.queryByText('admin.ops_server_config')).toBeTruthy());
    expect(r.queryByText('admin.ops_config_set')).toBeTruthy();
    expect(r.queryByText('admin.ops_config_unset')).toBeTruthy();
    expect(r.queryByText('production')).toBeTruthy();
  });

  it('备份页：立即备份 → POST /backups', async () => {
    const r = render(createElement(AdminConsole, { onClose: () => undefined }));
    await enterConsole(r);
    fireEvent.click(r.getByText('admin.ops_tab_backups'));
    await waitFor(() => expect(r.queryByText('db-2026-01-01-00-00-00.sqlite')).toBeTruthy());
    fireEvent.click(r.getByText('admin.ops_backup_create'));
    await waitFor(() => expect(m.post).toHaveBeenCalledWith('/backups'));
  });

  it('恢复：确认串不匹配时确认按钮禁用，匹配后才提交', async () => {
    const r = render(createElement(AdminConsole, { onClose: () => undefined }));
    await enterConsole(r);
    fireEvent.click(r.getByText('admin.ops_tab_backups'));
    await waitFor(() => expect(r.queryByText('db-2026-01-01-00-00-00.sqlite')).toBeTruthy());
    fireEvent.click(r.getByText('admin.ops_restore'));
    const dialog = document.body.querySelector('[role="alertdialog"]')!;
    const input = dialog.querySelector('input') as HTMLInputElement;
    const confirmBtn = Array.from(dialog.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('admin.ops_restore_submit')
    ) as HTMLButtonElement;
    expect((confirmBtn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, 'restore:别的名字');
    expect((confirmBtn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, 'restore:db-2026-01-01-00-00-00.sqlite');
    expect((confirmBtn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(confirmBtn);
    await waitFor(() =>
      expect(m.post).toHaveBeenCalledWith('/backups/db-2026-01-01-00-00-00.sqlite/restore', {
        confirm: 'restore:db-2026-01-01-00-00-00.sqlite',
      })
    );
  });

  it('用户页：展开 → 吊销设备 → POST revoke', async () => {
    const r = render(createElement(AdminConsole, { onClose: () => undefined }));
    await enterConsole(r);
    fireEvent.click(r.getByText('admin.ops_tab_users'));
    await waitFor(() => expect(r.queryByText('u1')).toBeTruthy());
    fireEvent.click(r.getByText('admin.ops_expand'));
    await waitFor(() => expect(r.queryByText('admin.ops_revoke_device')).toBeTruthy());
    fireEvent.click(r.getByText('admin.ops_revoke_device'));
    await waitFor(() => expect(m.post).toHaveBeenCalledWith('/users/u1/devices/d1/revoke'));
  });

  it('分享页：吊销 → POST /shares/:id/revoke', async () => {
    const r = render(createElement(AdminConsole, { onClose: () => undefined }));
    await enterConsole(r);
    fireEvent.click(r.getByText('admin.ops_tab_shares'));
    await waitFor(() => expect(r.queryByText('admin.ops_revoke_share')).toBeTruthy());
    fireEvent.click(r.getByText('admin.ops_revoke_share'));
    const dialog = document.body.querySelector('[role="alertdialog"]')!;
    const confirmBtn = Array.from(dialog.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('admin.ops_revoke_share')
    ) as HTMLButtonElement;
    fireEvent.click(confirmBtn);
    await waitFor(() => expect(m.post).toHaveBeenCalledWith('/shares/s1/revoke'));
  });

  it('诊断页：清空 → DELETE /diagnostics', async () => {
    const r = render(createElement(AdminConsole, { onClose: () => undefined }));
    await enterConsole(r);
    fireEvent.click(r.getByText('admin.ops_tab_diagnostics'));
    await waitFor(() => expect(r.queryByText('admin.ops_clear_diagnostics')).toBeTruthy());
    fireEvent.click(r.getByText('admin.ops_clear_diagnostics'));
    const dialog = document.body.querySelector('[role="alertdialog"]')!;
    const confirmBtn = Array.from(dialog.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('admin.ops_clear_diagnostics')
    ) as HTMLButtonElement;
    fireEvent.click(confirmBtn);
    await waitFor(() => expect(m.del).toHaveBeenCalledWith('/diagnostics'));
  });

  it('审计页：渲染服务端返回的 events（包裹对象，不是裸数组）', async () => {
    const r = render(createElement(AdminConsole, { onClose: () => undefined }));
    await enterConsole(r);
    fireEvent.click(r.getByText('admin.ops_tab_audit'));
    await waitFor(() => expect(r.queryByText('admin.backup_created')).toBeTruthy());
  });

  it('配置页：未开启重启时按钮禁用（无 supervisor 兜底不允许重启）', async () => {
    const r = render(createElement(AdminConsole, { onClose: () => undefined }));
    await enterConsole(r);
    fireEvent.click(r.getByText('admin.ops_tab_config'));
    await waitFor(() => expect(r.queryByText('admin.ops_restart_hint_off')).toBeTruthy());
    expect((r.getByText('admin.ops_restart') as HTMLButtonElement).disabled).toBe(true);
  });

  it('配置页：版本政策回填 + 保存 → POST /config/update-policy', async () => {
    const r = render(createElement(AdminConsole, { onClose: () => undefined }));
    await enterConsole(r);
    fireEvent.click(r.getByText('admin.ops_tab_config'));
    await waitFor(() => expect(r.queryByText('admin.ops_policy_title')).toBeTruthy());
    const forceInput = r.container.querySelector('input[placeholder="2.5.0"]') as HTMLInputElement;
    expect(forceInput.value).toBe('');
    fireEvent.change(forceInput, '2.5.0');
    fireEvent.click(r.getByText('admin.ops_policy_save'));
    await waitFor(() =>
      expect(m.post).toHaveBeenCalledWith('/config/update-policy', {
        forceUpdateVersion: '2.5.0',
        minClientVersion: '2.0.2',
        recommendedClientVersion: '2.99.0',
      })
    );
  });

  it('配置页：热更新卡片显示开关与当前包，停发 → POST /config/ota', async () => {
    const r = render(createElement(AdminConsole, { onClose: () => undefined }));
    await enterConsole(r);
    fireEvent.click(r.getByText('admin.ops_tab_config'));
    await waitFor(() => expect(r.queryByText('admin.ops_ota_title')).toBeTruthy());
    await waitFor(() => expect(r.queryByText('admin.ops_ota_state_on')).toBeTruthy());
    // 当前会下发的包：版本与原生指纹如实展示，运维据此判断「放了文件怎么没生效」
    expect(r.queryByText('2.5.55')).toBeTruthy();
    expect(r.queryByText('0123456789abcdef')).toBeTruthy();
    fireEvent.click(r.getByText('admin.ops_ota_disable'));
    await waitFor(() => expect(m.post).toHaveBeenCalledWith('/config/ota', { enabled: false }));
  });

  it('配置页：热更新未就绪时显示原因，而不是空白', async () => {
    otaStatus = {
      enabled: true,
      source: 'env',
      bundle: null,
      problem: 'bundle_missing_or_invalid',
    };
    const r = render(createElement(AdminConsole, { onClose: () => undefined }));
    await enterConsole(r);
    fireEvent.click(r.getByText('admin.ops_tab_config'));
    await waitFor(() => expect(r.queryByText('admin.ops_ota_problem_missing')).toBeTruthy());
  });

  it('退出管理台 → 清掉会话 token', async () => {
    const r = render(createElement(AdminConsole, { onClose: () => undefined }));
    await enterConsole(r);
    fireEvent.click(r.getByText('admin.ops_logout'));
    expect(m.clearAdminToken).toHaveBeenCalled();
    await waitFor(() =>
      expect(r.container.querySelector('[placeholder="ADMIN_TOKEN"]')).toBeTruthy()
    );
  });
});
