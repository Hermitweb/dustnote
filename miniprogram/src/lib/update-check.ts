/**
 * 小程序 update-manifest 更新检查（联机模式）
 *
 * 复用 shared checkForUpdate，platform 固定 'miniprogram'。
 * status === 'force_update' 时触发全局阻断页；maintenance 仅提示。
 */
import Taro from '@tarojs/taro';
import { checkForUpdate, type CheckUpdateResult } from '@dustnote/shared';
import { APP_VERSION } from '../state/auth';
import { useModeStore } from './mode-store';
import { reportForceUpdate } from './force-update';
import { t } from './i18n';

const MIN_INTERVAL_MS = 5_000;
let lastCheckedAt = 0;
let lastResult: CheckUpdateResult | null = null;

export async function checkUpdateOnce(force = false): Promise<CheckUpdateResult> {
  const now = Date.now();
  if (!force && lastResult && now - lastCheckedAt < MIN_INTERVAL_MS) return lastResult;
  const { mode, serverUrl } = useModeStore.getState();
  if (mode !== 'online' || !serverUrl) {
    return { status: 'ok', message: t('settings.update_unavailable') };
  }
  const apiBase = `${serverUrl.replace(/\/+$/, '')}/api/v1`;
  const deviceId =
    (Taro.getStorageSync('dustnote_device_id') as string | undefined) || 'miniprogram';
  try {
    const r = await checkForUpdate({
      currentVersion: APP_VERSION,
      platform: 'miniprogram',
      channel: 'stable',
      deviceId,
      apiBase,
    });
    lastResult = r;
    lastCheckedAt = Date.now();
    if (r.status === 'force_update') {
      reportForceUpdate({
        message: r.message ?? '',
        updateUrl: r.updateUrl,
        version: r.manifest?.forceUpdateVersion ?? undefined,
      });
    }
    return r;
  } catch (err) {
    const result: CheckUpdateResult = {
      status: 'error',
      // error-text-scope: payload —— 更新检查结果载荷
      message: err instanceof Error ? err.message : String(err),
    };
    lastResult = result;
    lastCheckedAt = Date.now();
    return result;
  }
}

export function resetUpdateCache(): void {
  lastResult = null;
  lastCheckedAt = 0;
}
