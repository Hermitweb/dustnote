/**
 * 应用内更新前端桥接（v2.5.19 起替代 Velopack）
 *
 * 更新通道：
 * - 检查：自建服务器 /api/v1/update-manifest（RECOMMENDED_CLIENT_VERSION /
 *   latest.version，无 GitHub API 限流问题）
 * - 下载：GitHub Releases 直链（manifest 的 desktop.windows.url，指向 NSIS
 *   安装包；releases/download 域走 CDN 不限流），Rust 侧流式下载 + SHA-256
 *   校验（manifest 携带哈希）后启动安装向导
 *
 * 状态机：idle → checking → available → downloading → ready（向导已启动）
 *                  → uptodate                                  ↑
 *                  → error ──────────── (retry) ───────────────┘
 */

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useEffect, useState } from 'react';
import { isTauri } from './platform';
import i18n from '@dustnote/web/i18n';
import { useModeStore } from '@dustnote/web/mode-store';
import { getDeviceId } from '@dustnote/web/device';
import { getWindowBridge, type UpdaterApi } from '@dustnote/shared';

/** 更新检查结果（对应 Rust 侧结构；契约见 shared/desktop-bridges.ts） */
export type { UpdateCheckResult } from '@dustnote/shared';

/** Rust 侧结构化错误 */
interface UpdaterError {
  kind: string;
  message: string;
}

/** 更新流程状态 */
export type UpdaterState =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'uptodate'
  | 'error';

/** manifest 返回的 Windows 安装包直链 + 哈希（checkForUpdates 成功后缓存） */
let cachedInstallerUrl: string | null = null;
let cachedInstallerSha256: string | null = null;

/** 简单语义版本比较：latest > current 返回 true（major.minor.patch 逐段数值） */
function isNewerVersion(latest: string, current: string): boolean {
  const l = latest
    .replace(/^v/, '')
    .split('-')[0]!
    .split('.')
    .map((p) => parseInt(p, 10) || 0);
  const c = current
    .replace(/^v/, '')
    .split('-')[0]!
    .split('.')
    .map((p) => parseInt(p, 10) || 0);
  for (let i = 0; i < Math.max(l.length, c.length); i++) {
    const lv = l[i] ?? 0;
    const cv = c[i] ?? 0;
    if (lv > cv) return true;
    if (lv < cv) return false;
  }
  return false;
}

interface ManifestArtifact {
  url?: string;
  hash?: string;
}

interface ManifestResponse {
  latest?: {
    version?: string;
    mandatory?: boolean;
    artifacts?: {
      desktop?: {
        windows?: ManifestArtifact;
        windowsArm64?: ManifestArtifact;
        macos?: ManifestArtifact;
        linux?: ManifestArtifact;
      };
    };
  };
  minClientVersion?: string;
  recommendedClientVersion?: string;
  forceUpdateVersion?: string | null;
  maintenance?: { window?: string; impact?: string } | null;
}

/** 拉取自建 update-manifest（与 web 端 useUpdateCheck 同源，无限流问题） */
async function fetchManifest(): Promise<{
  latestVersion: string;
  installerUrl: string | null;
  installerSha256: string | null;
  minClientVersion: string | null;
  recommendedClientVersion: string | null;
  forceUpdateVersion: string | null;
  mandatory: boolean;
  maintenance: { window?: string; impact?: string } | null;
}> {
  const { serverUrl } = useModeStore.getState();
  if (!serverUrl) throw Object.assign(new Error(i18n.t('updater.no_server')), { kind: 'NoServer' });
  const apiBase = `${serverUrl.replace(/\/+$/, '')}/api/v1`;
  const deviceId = await getDeviceId();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const r = await fetch(`${apiBase}/update-manifest`, {
      headers: {
        'X-Client-Version': __APP_VERSION__,
        'X-Client-Platform': 'desktop',
        'X-Client-Channel': 'stable',
        'X-Client-Device-Id': deviceId,
      },
      signal: controller.signal,
    });
    if (r.status === 503) {
      let message = i18n.t('update.maintenance_notice');
      try {
        const body = (await r.json()) as { message?: string };
        if (body.message) message = body.message;
      } catch {
        /* ignore */
      }
      throw Object.assign(new Error(message), { kind: 'Maintenance' });
    }
    if (r.status === 410) {
      const body = (await r.json().catch(() => ({}))) as {
        message?: string;
        updateUrl?: string;
        forceUpdateVersion?: string;
      };
      throw Object.assign(new Error(body.message ?? 'client_version_eol'), {
        kind: 'ForceUpdate',
        updateUrl: body.updateUrl,
        forceUpdateVersion: body.forceUpdateVersion,
      });
    }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const m = (await r.json()) as ManifestResponse;
    const latestVersion = m.latest?.version ?? '';
    if (!latestVersion) throw new Error(i18n.t('updater.manifest_version'));
    // 按本机 CPU 架构选安装包：Rust std::env::consts::ARCH（Windows ARM64 上
    // navigator UA 会伪装 x64，不能依赖浏览器判断）；旧服务器清单没有
    // windowsArm64 字段时回退 x64 包。macOS/Linux 按 UA 选择对应产物。
    const arch = await invoke<string>('app_arch');
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
    const desktopArt = m.latest?.artifacts?.desktop;
    let target: ManifestArtifact | undefined;
    if (ua.includes('mac')) {
      target = desktopArt?.macos;
    } else if (ua.includes('linux')) {
      target = desktopArt?.linux;
    } else {
      target =
        arch === 'aarch64'
          ? (desktopArt?.windowsArm64 ?? desktopArt?.windows)
          : desktopArt?.windows;
    }
    return {
      latestVersion,
      installerUrl: target?.url ?? null,
      installerSha256: target?.hash ?? null,
      minClientVersion: m.minClientVersion ?? null,
      recommendedClientVersion: m.recommendedClientVersion ?? null,
      forceUpdateVersion: m.forceUpdateVersion ?? null,
      mandatory: m.latest?.mandatory === true,
      maintenance: m.maintenance ?? null,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** 从 URL 提取 origin 前缀（origin + '/'），仅接受 http/https；解析失败返回空串 */
function originPrefix(u: string | null | undefined): string {
  if (!u) return '';
  try {
    const parsed = new URL(u);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return `${parsed.origin}/`;
  } catch {
    return '';
  }
}

/** 把 Velopack 更新 API 挂到 window 上，供复用的 web 组件访问 */
export function registerUpdaterApi(): void {
  if (!isTauri()) return;
  if (typeof window === 'undefined') return;
  const api: UpdaterApi = {
    checkForUpdates: async () => {
      const currentVersion = await invoke<string>('app_version');
      let m: Awaited<ReturnType<typeof fetchManifest>>;
      try {
        m = await fetchManifest();
      } catch (e) {
        const err = e as UpdaterError & { updateUrl?: string; forceUpdateVersion?: string };
        if (err?.kind === 'ForceUpdate') {
          return {
            updateAvailable: true,
            targetVersion: err.forceUpdateVersion ?? null,
            currentVersion,
            isDowngrade: false,
            forceUpdate: true,
            updateUrl: err.updateUrl,
            message: err.message,
          };
        }
        throw e;
      }
      // 政策字段：低于 forceUpdateVersion / minClientVersion 为强制升级；
      // 低于 recommendedClientVersion 或 latest 更新/标 mandatory 都提示更新。
      const forceFloor = [m.forceUpdateVersion, m.minClientVersion]
        .filter((v): v is string => !!v)
        .filter((v) => isNewerVersion(v, currentVersion))
        .sort((a, b) => (isNewerVersion(a, b) ? -1 : 1))[0];
      const forceUpdate = !!forceFloor;
      const recommendedRequired =
        !!m.recommendedClientVersion && isNewerVersion(m.recommendedClientVersion, currentVersion);
      const latestNewer = isNewerVersion(m.latestVersion, currentVersion);
      const updateAvailable = latestNewer || recommendedRequired || forceUpdate;
      const targetVersion = forceUpdate
        ? forceFloor
        : recommendedRequired
          ? m.recommendedClientVersion
          : m.latestVersion;
      if (updateAvailable && m.installerUrl) {
        cachedInstallerUrl = m.installerUrl;
        // hash 空串归一为 null：服务端 manifest 的 hash 是占位空串，
        // 若原样透传会被 Rust 侧当作期望值做 SHA-256 比对 → 恒失败
        cachedInstallerSha256 = m.installerSha256 || null;
      } else {
        cachedInstallerUrl = null;
        cachedInstallerSha256 = null;
      }
      return {
        updateAvailable,
        targetVersion: updateAvailable ? targetVersion : null,
        currentVersion,
        isDowngrade: false,
        forceUpdate,
        mandatory: m.mandatory,
        message: m.maintenance?.impact,
      };
    },
    downloadUpdates: async () => {
      if (!cachedInstallerUrl) return false;
      // fail-closed:服务端自托管清单必带 sha256——缺失说明清单异常,
      // 无校验执行安装包不可接受(此前空 hash 静默跳过校验)
      if (!cachedInstallerSha256) {
        throw new Error(i18n.t('updater.installer_no_hash'));
      }
      // 白名单按 URL origin 归一化（字符串前缀匹配会被端口书写差异
      // 坑到：serverUrl 带 :443、manifest 不带，同一来源判为不同）。
      // 审计 PLAT-001 修复：此前把 originPrefix(cachedInstallerUrl) 也加入
      // 白名单，等于用「待校验 URL 自身的 origin」去授权它自己——Rust 侧
      // starts_with 前缀检查对任意 URL 恒通过，白名单形同虚设。现只保留
      // 两个独立于安装包 URL 的信任来源：GitHub Releases 前缀 + 用户配置的
      // 服务器 origin（manifest 的出处）。若产物实际托管在与 serverUrl 不同
      // 的 CDN/反代 origin，应由服务器清单返回该 origin 并纳入用户配置，
      // 而非由客户端无条件放行任意 URL。
      const { serverUrl } = useModeStore.getState();
      await invoke<string>('download_and_run_installer', {
        url: cachedInstallerUrl,
        expectedSha256: cachedInstallerSha256,
        allowedPrefixes: [
          'https://github.com/Hermitweb/dustnote/releases/download/',
          originPrefix(serverUrl),
        ].filter(Boolean),
      });
      return true;
    },
    // NSIS 安装向导接管升级；无"应用重启"步骤
    applyAndRestart: () => Promise.resolve(),
    getPendingUpdate: () => Promise.resolve(null),
    getCurrentVersion: () => invoke<string>('app_version'),
    onDownloadProgress: (cb) =>
      listen<number>('updater://download-progress', (e) => void cb(e.payload)),
  };
  getWindowBridge().__DUSTNOTE_UPDATER__ = api;
}

/** 读取已注册的更新 API（仅在 Tauri 环境下返回） */
export function getUpdaterApi(): UpdaterApi | null {
  if (!isTauri()) return null;
  if (typeof window === 'undefined') return null;
  return getWindowBridge().__DUSTNOTE_UPDATER__ ?? null;
}

/**
 * React hook：管理检查/下载全流程状态机
 * 仅桌面端有效，web 端返回 idle 状态 no-op
 */
export function useUpdater(): {
  state: UpdaterState;
  targetVersion: string | null;
  currentVersion: string | null;
  progress: number; // 0-100
  error: string | null;
  check: () => Promise<void>;
  download: () => Promise<void>;
  applyAndRestart: () => Promise<void>;
} {
  const [state, setState] = useState<UpdaterState>('idle');
  const [targetVersion, setTargetVersion] = useState<string | null>(null);
  const [currentVersion, setCurrentVersion] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);

  // 注意：API 在 App.tsx 的注册 effect 中才挂到 window（__DUSTNOTE_UPDATER__），
  // render 期取到的一律为 null，故不在 render 期缓存，统一在函数内延迟解析。

  async function check(): Promise<void> {
    const api = getUpdaterApi();
    if (!api) return;
    // 单机模式（无 serverUrl）：manifest 无从谈起，静默跳过（每次启动
    // 白跑一次并置 error 态无任何 UI 消费）
    if (!useModeStore.getState().serverUrl) return;
    setState('checking');
    setError(null);
    try {
      // 超时保护：网络挂起时避免界面卡死（15s，含 manifest 请求）
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(i18n.t('updater.check_timeout'))), 15_000)
      );
      const r = await Promise.race([api.checkForUpdates(), timeoutPromise]);
      setCurrentVersion(r.currentVersion);
      setTargetVersion(r.targetVersion);
      setState(r.updateAvailable ? 'available' : 'uptodate');
    } catch (e) {
      const err = e as UpdaterError;
      setError(err?.message ?? String(e));
      setState('error');
    }
  }

  async function download(): Promise<void> {
    const api = getUpdaterApi();
    if (!api) return;
    setState('downloading');
    setProgress(0);
    const unlisten = await api.onDownloadProgress((pct) => setProgress(pct));
    try {
      // NSIS 包约 100-200MB，按较慢网络放宽超时（10 分钟）
      const downloadTimeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(i18n.t('updater.download_timeout'))), 600_000)
      );
      const ok = await Promise.race([api.downloadUpdates(), downloadTimeout]);
      // 'ready' = 安装向导已启动，用户在向导中完成升级
      setState(ok ? 'ready' : 'uptodate');
    } catch (e) {
      setError((e as UpdaterError)?.message ?? String(e));
      setState('error');
    } finally {
      unlisten();
    }
  }

  // 兼容旧状态机签名：NSIS 流程无"应用已下载的更新并重启"，no-op
  async function applyAndRestart(): Promise<void> {
    const api = getUpdaterApi();
    if (!api) return;
    await api.applyAndRestart();
  }

  // 桌面端启动时静默检查一次（失败静默：错误在设置页手动检查时可见）
  useEffect(() => {
    const api = getUpdaterApi();
    if (!api) return;
    void (async () => {
      try {
        await check();
      } catch {
        /* swallow: dev 环境正常 */
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    state,
    targetVersion,
    currentVersion,
    progress,
    error,
    check,
    download,
    applyAndRestart,
  };
}
