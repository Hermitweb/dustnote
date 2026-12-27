/**
 * Android 热更新（OTA）编排层。
 *
 * 分工：原生模块 DustNoteHotUpdate 负责下载、验签、安装、启动选择与失败回滚
 * （android/app/.../HotUpdateCore.kt）；这里只做三件事——
 *   1. 查清单，判断「要更新 / 要回退 / 不动」（decideOtaAction，纯函数）；
 *   2. 调原生执行；
 *   3. 提示重启（新包只在进程启动时加载）。
 *
 * 只在启动时检查一次：更新提示可能引导用户重启，不能在编辑笔记的中途弹出来。
 * 单机模式没有清单来源，checkUpdateOnce 会直接返回 ok 且不带 manifest，自然跳过。
 */
import { Alert, NativeModules, Platform } from 'react-native';
import { UpdateManifestSchema, type AndroidOtaBundle } from '@dustnote/shared';
import { checkUpdateOnce } from './use-update-check';
import { enqueueDiagEvent } from './diagnostics';
import i18n from './i18n';

/** 对应原生 HotUpdateModule.stateMap */
export interface HotUpdateState {
  /** 本 APK 的原生指纹；清单里的包必须与它一致才会安装 */
  runtimeVersion: string;
  /** 本进程加载的是哪个包 */
  source: 'builtin' | 'ota';
  activeHash: string | null;
  activeVersion: string | null;
  pendingHash: string | null;
  pendingVersion: string | null;
  loadedHash: string | null;
}

interface HotUpdateNative {
  getStatus(): Promise<HotUpdateState>;
  applyUpdate(
    url: string,
    hash: string,
    signature: string,
    version: string
  ): Promise<HotUpdateState>;
  markReady(): void;
  revertToBuiltin(): Promise<HotUpdateState>;
  restart(): void;
}

export type OtaAction = 'none' | 'apply' | 'revert';

export interface OtaRunResult {
  action: OtaAction;
  /** 是否改变了设备上的包（true 时已提示重启） */
  changed: boolean;
  version?: string;
  /** 原生返回的错误码或异常名；失败不改变设备状态 */
  error?: string;
}

/** 清单里的 hash 带前缀且小写；原生存的是不带前缀的小写十六进制 */
export function normalizeBundleHash(hash: string): string {
  return hash
    .trim()
    .toLowerCase()
    .replace(/^sha256:/, '');
}

function native(): HotUpdateNative | null {
  if (Platform.OS !== 'android') return null;
  const mod = (NativeModules as { DustNoteHotUpdate?: HotUpdateNative } | undefined)
    ?.DustNoteHotUpdate;
  return mod && typeof mod.applyUpdate === 'function' ? mod : null;
}

/** 仅 Android 且 APK 里带热更新模块时为 true（iOS / 旧构建 / 单测默认为 false） */
export function isHotUpdateAvailable(): boolean {
  return native() !== null;
}

/**
 * 纯函数：根据原生状态与清单里的 bundle 决定动作。
 *
 *  - 清单没有 bundle：正在跑热更新包 → revert（服务器回滚了，设备要跟上）；否则 none
 *  - 原生指纹不一致 → none：那是给别的 APK 的包，当前包继续用
 *  - 本进程已经在这个包上，或它已下载待重启 → none（不重复下载、不重复提示）
 *  - 其余 → apply
 */
export function decideOtaAction(
  state: HotUpdateState,
  bundle: AndroidOtaBundle | undefined | null
): OtaAction {
  if (!bundle) return state.source === 'ota' ? 'revert' : 'none';
  if (bundle.runtimeVersion !== state.runtimeVersion) return 'none';
  const hash = normalizeBundleHash(bundle.hash);
  const running = state.loadedHash ? normalizeBundleHash(state.loadedHash) : null;
  const waiting = state.pendingHash ? normalizeBundleHash(state.pendingHash) : null;
  if (running === hash || waiting === hash) return 'none';
  return 'apply';
}

function promptRestart(kind: 'apply' | 'revert', version?: string): void {
  const mod = native();
  if (!mod) return;
  Alert.alert(
    i18n.t(kind === 'apply' ? 'ota.ready_title' : 'ota.revert_title'),
    i18n.t(kind === 'apply' ? 'ota.ready_message' : 'ota.revert_message', { version }),
    [
      { text: i18n.t('ota.later'), style: 'cancel' },
      { text: i18n.t('ota.restart_now'), style: 'default', onPress: () => mod.restart() },
    ],
    { cancelable: true }
  );
}

function errorCode(err: unknown): string {
  if (typeof err === 'object' && err !== null) {
    const e = err as { code?: unknown; message?: unknown };
    if (typeof e.code === 'string' && e.code) return e.code;
    // error-text-scope: payload  // 原始摘要只进诊断事件（hot_update_failed: …），不作为用户可见文案
    if (typeof e.message === 'string' && e.message) return e.message.slice(0, 200);
  }
  return String(err).slice(0, 200);
}

let inflight: Promise<OtaRunResult> | null = null;

/** 决策 → 执行 → 提示。取清单的方式由调用方决定（正式：update-manifest 接口；debug：本地文件） */
async function actOnBundle(
  mod: HotUpdateNative,
  getBundle: () => Promise<AndroidOtaBundle | undefined>
): Promise<OtaRunResult> {
  try {
    const bundle = await getBundle();
    const state = await mod.getStatus();
    const action = decideOtaAction(state, bundle);
    if (action === 'none') return { action, changed: false };
    if (action === 'revert') {
      await mod.revertToBuiltin();
      promptRestart('revert');
      return { action, changed: true };
    }
    // decideOtaAction 只在 bundle 存在且与本机原生指纹一致时返回 apply
    if (!bundle) return { action: 'none', changed: false };
    await mod.applyUpdate(bundle.url, bundle.hash, bundle.signature, bundle.version);
    promptRestart('apply', bundle.version);
    return { action, changed: true, version: bundle.version };
  } catch (err) {
    void enqueueDiagEvent('error', `hot_update_failed: ${errorCode(err)}`);
    return { action: 'apply', changed: false, error: errorCode(err) };
  }
}

/**
 * 启动时调用一次：查清单 → 决策 → 执行 → 提示。
 * 并发调用共享同一个 Promise；任何失败都只记诊断、不改变设备状态。
 */
export function checkAndApplyOta(): Promise<OtaRunResult> {
  const mod = native();
  if (!mod) return Promise.resolve({ action: 'none', changed: false });
  if (inflight) return inflight;
  inflight = (async (): Promise<OtaRunResult> => {
    const r = await checkUpdateOnce();
    // 整包升级（force_update）优先：那是原生或安全层面的要求，热更新让路。
    // 没拿到清单（维护中 / 网络错误）同样什么都不做，也不必去问原生状态。
    if (r.status !== 'ok' || !r.manifest) return { action: 'none', changed: false };
    return actOnBundle(mod, async () => r.manifest?.latest.artifacts.android?.bundle);
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

/**
 * 端到端验证入口：拿一份完整的 update-manifest JSON（本地静态文件即可），
 * 走与正式路径完全相同的「解析清单 → 决策 → 原生下载/验签/安装 → 提示」。
 * 联机模式需要真实账号，这里省掉那一步，只为了能在模拟器上验证整条链路。
 * 只由 App 在 [getDebugOtaManifestUrl] 返回地址时调用——是否 debug 包由原生判定。
 */
export async function debugApplyFromManifestUrl(url: string): Promise<OtaRunResult> {
  const mod = native();
  if (!mod) return { action: 'none', changed: false };
  return actOnBundle(mod, async () => {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`manifest HTTP ${res.status}`);
    const parsed = UpdateManifestSchema.safeParse(await res.json());
    if (!parsed.success) throw new Error('manifest invalid');
    return parsed.data.latest.artifacts.android?.bundle;
  });
}

/**
 * debug 包通过启动参数指定的清单地址（正式包恒为 null）。
 *
 * 守门的是原生而不是 __DEV__：原生只在 BuildConfig.DEBUG 时读启动参数、导出这个常量
 * （见 HotUpdateModule.getConstants）。不能用 __DEV__ 判断——本项目的 debug 变体按 release
 * 方式打 JS 包（build.gradle 里 debuggableVariants 为空，为了侧载的 debug 包能离线运行），
 * __DEV__ 在 debug APK 里同样是 false。
 */
export function getDebugOtaManifestUrl(): string | null {
  if (Platform.OS !== 'android') return null;
  const constants = (
    NativeModules as { DustNoteHotUpdate?: { debugOtaManifestUrl?: unknown } } | undefined
  )?.DustNoteHotUpdate;
  const url = constants?.debugOtaManifestUrl;
  return typeof url === 'string' && url.length > 0 ? url : null;
}

/**
 * JS 根组件挂载后调用：证明当前加载的包能把应用跑起来，原生据此把待转正的包转正。
 * 没有这一步，新包永远处于「试用」状态，连续几次启动后会被当成坏包回滚。
 */
export function markHotUpdateReady(): void {
  native()?.markReady();
}

/** 设置页展示用 */
export async function getHotUpdateState(): Promise<HotUpdateState | null> {
  const mod = native();
  if (!mod) return null;
  try {
    return await mod.getStatus();
  } catch {
    return null;
  }
}
