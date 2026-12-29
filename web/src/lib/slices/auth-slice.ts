/**
 * Auth Slice — 认证、密钥管理、宽限期解锁
 *
 * 包含联机/单机双模式的鉴权流程。
 */

import type { StateCreator } from 'zustand';
import i18n from '../i18n';
import {
  type Ciphertext,
  generateRecoveryCode,
  generateMasterKey,
  wrapKey,
  unwrapKey,
  normalizeRecoveryCode,
  fromBase64,
  toBase64,
  randomBytes,
  setupLocalAuth,
  unlockLocalAuth,
  recoverLocalAuth,
  recordFailedAttempt,
  recordSuccessfulAttempt,
  isLocked,
  remainingLockoutMs,
  INITIAL_LOCKOUT_STATE,
  LOCAL_LOCKOUT_DURATION_MS,
  MIN_PASSWORD_LENGTH,
  type LocalAuthBlob,
  type LocalLockoutState,
  type KdfParams,
} from '@dustnote/shared';
import type { StoreState } from '../store';
import type { AuthState } from '../store-types';
import { api } from '../store-helpers';
import { errorText } from '../error-text';
import { deriveSecretsInWorker } from '../argon2-client';
import { clearPlainCache } from '../db';
import {
  enableGraceUnlock,
  consumeGraceUnlock,
  peekGraceUnlock,
  peekGraceUnlockData,
  clearGraceUnlock,
  isGraceUnlockEnabled,
  getGraceUnlockMin,
} from '../grace-unlock';
import { ApiException } from '@dustnote/shared';
import {
  loadLocalAuthBlob,
  saveLocalAuthBlob,
  loadLockoutState,
  saveLockoutState,
  clearLockoutState,
} from '../local-auth-storage';

export interface AuthSlice {
  authState: AuthState;
  serverError: string | null;
  accessToken: string | null;
  userId: string | null;
  serverSalt: string | null;
  /** 服务端记录的账号 KDF 参数（argon2id 老账号 / pbkdf2 新账号），派生必须用它 */
  accountKdfParams: KdfParams | null;
  masterKey: Uint8Array | null;
  wrappedMasterKey: Ciphertext | null;
  localAuthBlob: LocalAuthBlob | null;
  lockoutState: LocalLockoutState;
  /** 服务端是否启用了 2FA（checkStatus 时从 /auth/status 获取） */
  totpEnabled: boolean;

  checkStatus: () => Promise<void>;
  setup: (password: string) => Promise<string>;
  unlock: (password: string, totpCode?: string) => Promise<void>;
  recover: (recoveryCode: string, newPassword: string) => Promise<void>;
  changePassword: (masterPassword: string, newPassword: string) => Promise<void>;
  /** 联机模式轮换恢复码：生成新恢复码并 rewrap（旧恢复码立即失效） */
  rotateRecoveryCode: () => Promise<string>;
  lock: () => void;
  /**
   * 主动登出（技术债清理）：通知服务端清空本设备的 refresh token,清本地
   * 凭据与缓存,回到解锁页。此前应用没有登出入口,30 天 RT 常驻本机
   * （桌面端还在 localStorage）,共享设备上无法撤销。
   */
  logout: () => Promise<void>;
  hasGraceUnlock: () => boolean;
  graceUnlock: () => Promise<boolean>;
  checkStatusStandalone: () => void;
  setupStandalone: (password: string) => Promise<string>;
  unlockStandalone: (password: string) => Promise<void>;
  recoverStandalone: (recoveryCode: string, newPassword: string) => Promise<void>;
  getRemainingLockoutMs: () => number;
}

export const createAuthSlice: StateCreator<StoreState, [], [], AuthSlice> = (set, get) => ({
  authState: 'unknown',
  serverError: null,
  accessToken: null,
  userId: null,
  serverSalt: null,
  accountKdfParams: null,
  masterKey: null,
  wrappedMasterKey: null,
  localAuthBlob: null,
  lockoutState: INITIAL_LOCKOUT_STATE,
  totpEnabled: false,

  // -------- standalone auth --------

  checkStatusStandalone(): void {
    const blob = loadLocalAuthBlob();
    const lockout = loadLockoutState();
    if (!blob) {
      set({ authState: 'uninitialized', lockoutState: lockout } as Partial<StoreState>);
    } else {
      set({
        authState: 'needs_unlock',
        localAuthBlob: blob,
        lockoutState: lockout,
      } as Partial<StoreState>);
    }
  },

  async setupStandalone(password: string): Promise<string> {
    const result = await setupLocalAuth(password);
    saveLocalAuthBlob(result.blob);
    clearLockoutState();
    set({
      localAuthBlob: result.blob,
      masterKey: result.masterKey,
      lockoutState: INITIAL_LOCKOUT_STATE,
    } as Partial<StoreState>);
    return result.recoveryCode;
  },

  async unlockStandalone(password: string): Promise<void> {
    const { localAuthBlob, lockoutState } = get();
    if (!localAuthBlob) throw new Error(i18n.t('auth.not_initialized'));
    if (isLocked(lockoutState)) {
      const remaining = remainingLockoutMs(lockoutState);
      throw new Error(i18n.t('auth.locked_retry', { sec: Math.ceil(remaining / 1000) }));
    }
    const result = await unlockLocalAuth(password, localAuthBlob);
    if (!result.success) {
      const newState = recordFailedAttempt(lockoutState);
      saveLockoutState(newState);
      set({ lockoutState: newState } as Partial<StoreState>);
      if (isLocked(newState)) {
        throw new Error(i18n.t('auth.locked_minutes', { min: LOCAL_LOCKOUT_DURATION_MS / 60000 }));
      }
      throw new Error(i18n.t('auth.master_password_wrong'));
    }
    const successState = recordSuccessfulAttempt();
    saveLockoutState(successState);
    set({
      masterKey: result.masterKey,
      lockoutState: successState,
      authState: 'unlocked',
    } as Partial<StoreState>);
  },

  async recoverStandalone(recoveryCode: string, newPassword: string): Promise<void> {
    const { localAuthBlob } = get();
    if (!localAuthBlob) throw new Error(i18n.t('auth.not_initialized'));
    const result = await recoverLocalAuth(recoveryCode, newPassword, localAuthBlob);
    if (!result.success || !result.blob || !result.masterKey || !result.recoveryCode) {
      throw new Error(i18n.t('auth.recovery_code_wrong'));
    }
    saveLocalAuthBlob(result.blob);
    clearLockoutState();
    set({
      localAuthBlob: result.blob,
      masterKey: result.masterKey,
      lockoutState: INITIAL_LOCKOUT_STATE,
      authState: 'unlocked',
    } as Partial<StoreState>);
  },

  getRemainingLockoutMs(): number {
    return remainingLockoutMs(get().lockoutState);
  },

  // -------- online auth --------

  async checkStatus(): Promise<void> {
    const { mode } = get();
    if (mode === 'standalone') {
      get().checkStatusStandalone();
      return;
    }
    try {
      const r = await api().get<{
        initialized: boolean;
        pwSalt: string | null;
        totpEnabled: boolean;
        kdfParams?: KdfParams;
      }>('/auth/status');
      if (!r.initialized) {
        set({
          authState: 'uninitialized',
          serverError: null,
          serverSalt: null,
          totpEnabled: false,
          accountKdfParams: null,
        } as Partial<StoreState>);
      } else {
        set({
          authState: 'needs_unlock',
          serverError: null,
          serverSalt: r.pwSalt,
          totpEnabled: !!r.totpEnabled,
          accountKdfParams: r.kdfParams ?? null,
        } as Partial<StoreState>);
      }
    } catch (err) {
      // 展示走 errorText：网络层错误归 server_unreachable 桶，
      // 不再把 Failed to fetch / AbortError 英文原文直出（同步 mobile 2026-09-24 审计）
      set({
        authState: 'error',
        serverError: errorText(err),
      } as Partial<StoreState>);
    }
  },

  async setup(password: string): Promise<string> {
    const masterKey = generateMasterKey();
    const recoveryCode = generateRecoveryCode();
    const pwSalt = randomBytes(16);
    const rcSalt = randomBytes(16);

    const [pw, rc] = await Promise.all([
      deriveSecretsInWorker(password, pwSalt),
      deriveSecretsInWorker(normalizeRecoveryCode(recoveryCode), rcSalt),
    ]);
    const [wrappedPw, wrappedRc] = await Promise.all([
      wrapKey(pw.kek, masterKey),
      wrapKey(rc.kek, masterKey),
    ]);

    const r = await api().post<{
      accessToken: string;
      userId: string;
      deviceId: string;
    }>('/auth/setup', {
      authKey: toBase64(pw.authKey),
      recoveryAuthKey: toBase64(rc.authKey),
      wrappedMasterKeyPw: wrappedPw,
      wrappedMasterKeyRc: wrappedRc,
      pwSalt: toBase64(pwSalt),
      rcSalt: toBase64(rcSalt),
      deviceName: i18n.t('auth.device_name'),
    });

    set({
      accessToken: r.accessToken,
      userId: r.userId,
      serverSalt: toBase64(pwSalt),
      masterKey,
      wrappedMasterKey: wrappedPw,
    } as Partial<StoreState>);
    return recoveryCode;
  },

  async unlock(password: string, totpCode?: string): Promise<void> {
    let salt = get().serverSalt;
    let kdfParams = get().accountKdfParams;
    if (!salt) {
      const status = await api().get<{
        initialized: boolean;
        pwSalt: string | null;
        kdfParams?: KdfParams;
      }>('/auth/status');
      salt = status.pwSalt;
      if (status.kdfParams) kdfParams = status.kdfParams;
      if (!salt) throw new Error(i18n.t('auth.system_not_initialized'));
    }

    // 派生必须用服务端记录的账号 KDF 参数——Argon2id 老账号用新默认
    // PBKDF2 派生会得到不匹配的 authKey(401),且恢复码也救不回
    const pw = await deriveSecretsInWorker(password, fromBase64(salt), kdfParams ?? undefined);
    const body: { authKey: string; deviceName: string; totpCode?: string } = {
      authKey: toBase64(pw.authKey),
      deviceName: i18n.t('auth.device_name'),
    };
    if (totpCode) body.totpCode = totpCode;
    const r = await api().post<{
      accessToken: string;
      userId: string;
      deviceId: string;
      wrappedMasterKey: Ciphertext;
      refreshToken?: string;
    }>('/auth/unlock', body);

    const masterKey = await unwrapKey(pw.kek, r.wrappedMasterKey);

    // 桌面端(Tauri)跨源不携带 cookie:持久化 refresh token 供 X-Refresh-Token
    // 刷新通道使用(web 同源走 cookie 通道,不落 localStorage)
    const isTauriEnv = !!(window as unknown as { __TAURI_INTERNALS__?: unknown })
      .__TAURI_INTERNALS__;
    if (r.refreshToken && isTauriEnv) {
      try {
        localStorage.setItem('dustnote_refresh', r.refreshToken);
      } catch {
        /* ignore */
      }
    }

    set({
      accessToken: r.accessToken,
      userId: r.userId,
      serverSalt: salt,
      masterKey,
      wrappedMasterKey: r.wrappedMasterKey,
      authState: 'unlocked',
    } as Partial<StoreState>);
  },

  async recover(recoveryCode: string, newPassword: string): Promise<void> {
    const a = api();
    const { rcSalt } = await a.get<{ rcSalt: string }>('/auth/recovery-params');
    const rc = await deriveSecretsInWorker(normalizeRecoveryCode(recoveryCode), fromBase64(rcSalt));

    const r = await a.post<{
      accessToken: string;
      userId: string;
      deviceId: string;
      wrappedMasterKey: Ciphertext;
    }>('/auth/recover', {
      recoveryAuthKey: toBase64(rc.authKey),
      deviceName: i18n.t('auth.device_name_recover'),
    });

    const masterKey = await unwrapKey(rc.kek, r.wrappedMasterKey);

    const newPwSalt = randomBytes(16);
    const pw = await deriveSecretsInWorker(newPassword, newPwSalt);
    const wrappedPw = await wrapKey(pw.kek, masterKey);

    set({ accessToken: r.accessToken } as Partial<StoreState>);
    await api().post('/auth/rewrap', {
      password: {
        authKey: toBase64(pw.authKey),
        salt: toBase64(newPwSalt),
        wrappedMasterKey: wrappedPw,
      },
    });

    set({
      accessToken: r.accessToken,
      userId: r.userId,
      serverSalt: toBase64(newPwSalt),
      masterKey,
      wrappedMasterKey: wrappedPw,
      authState: 'unlocked',
    } as Partial<StoreState>);
  },

  async changePassword(masterPassword: string, newPassword: string): Promise<void> {
    if (newPassword.length < MIN_PASSWORD_LENGTH)
      throw new Error(i18n.t('auth.password_min_length'));
    const { mode } = get();

    if (mode === 'standalone') {
      const { localAuthBlob, lockoutState } = get();
      if (!localAuthBlob) throw new Error(i18n.t('auth.not_initialized'));
      if (isLocked(lockoutState)) {
        const rem = remainingLockoutMs(lockoutState);
        throw new Error(i18n.t('auth.locked_retry', { sec: Math.ceil(rem / 1000) }));
      }
      const result = await unlockLocalAuth(masterPassword, localAuthBlob);
      if (!result.success || !result.masterKey) {
        const newState = recordFailedAttempt(lockoutState);
        saveLockoutState(newState);
        set({ lockoutState: newState } as Partial<StoreState>);
        if (isLocked(newState)) {
          throw new Error(
            i18n.t('auth.locked_minutes', { min: LOCAL_LOCKOUT_DURATION_MS / 60000 })
          );
        }
        throw new Error(i18n.t('auth.current_password_wrong'));
      }
      const newPwSalt = randomBytes(16);
      const { kek: newKek, authKey: newAuthKey } = await deriveSecretsInWorker(
        newPassword,
        newPwSalt
      );
      const newWrapped = await wrapKey(newKek, result.masterKey);
      const newBlob: LocalAuthBlob = {
        ...localAuthBlob,
        pwSalt: toBase64(newPwSalt),
        passwordHash: toBase64(newAuthKey),
        passwordWrappedMasterKey: JSON.stringify(newWrapped),
      };
      saveLocalAuthBlob(newBlob);
      clearLockoutState();
      set({ localAuthBlob: newBlob, lockoutState: INITIAL_LOCKOUT_STATE } as Partial<StoreState>);
      return;
    }

    let salt = get().serverSalt;
    if (!salt) {
      const status = await api().get<{ initialized: boolean; pwSalt: string | null }>(
        '/auth/status'
      );
      salt = status.pwSalt;
      if (!salt) throw new Error(i18n.t('auth.system_not_initialized'));
    }
    const pw = await deriveSecretsInWorker(masterPassword, fromBase64(salt));
    const r = await api().post<{
      accessToken: string;
      userId: string;
      wrappedMasterKey: Ciphertext;
    }>('/auth/unlock', {
      authKey: toBase64(pw.authKey),
      deviceName: i18n.t('auth.device_name'),
    });
    const masterKey = await unwrapKey(pw.kek, r.wrappedMasterKey);
    const newPwSalt = randomBytes(16);
    const npw = await deriveSecretsInWorker(newPassword, newPwSalt);
    const wrappedPw = await wrapKey(npw.kek, masterKey);
    set({ accessToken: r.accessToken } as Partial<StoreState>);
    await api().post('/auth/rewrap', {
      password: {
        authKey: toBase64(npw.authKey),
        salt: toBase64(newPwSalt),
        wrappedMasterKey: wrappedPw,
      },
    });
    set({ serverSalt: toBase64(newPwSalt), wrappedMasterKey: wrappedPw } as Partial<StoreState>);
  },

  async rotateRecoveryCode(): Promise<string> {
    const { mode, masterKey } = get();
    if (mode !== 'online') throw new Error(i18n.t('templates.online_only'));
    if (!masterKey) throw new Error(i18n.t('common.not_unlocked'));
    const recoveryCode = generateRecoveryCode();
    const rcSalt = randomBytes(16);
    const rc = await deriveSecretsInWorker(normalizeRecoveryCode(recoveryCode), rcSalt);
    const wrapped = await wrapKey(rc.kek, masterKey);
    await api().post('/auth/rewrap', {
      recovery: {
        authKey: toBase64(rc.authKey),
        salt: toBase64(rcSalt),
        wrappedMasterKey: wrapped,
      },
    });
    return recoveryCode;
  },

  lock(): void {
    const k = get().masterKey;
    // 锁屏前通知服务端记一条 lock 审计（仅联机模式）。fire-and-forget：
    // 服务端不可达不得拖慢本地清密钥，且必须在 set 清掉 accessToken 之前发。
    if (get().mode === 'online') {
      void Promise.resolve(api().post('/auth/lock', {})).catch(() => undefined);
    }
    if (k && isGraceUnlockEnabled()) {
      enableGraceUnlock(k, get().wrappedMasterKey, getGraceUnlockMin());
    }
    if (k) k.fill(0);
    set({
      masterKey: null,
      accessToken: null,
      selectedNoteId: null,
      notesPlain: new Map(),
      authState: 'needs_unlock',
    } as Partial<StoreState>);
    void clearPlainCache().catch(() => undefined);
  },

  async logout(): Promise<void> {
    // 主动登出（技术债清理）：先尽力通知服务端清空本设备 RT（失败不阻塞
    // 本地清理——本地清理由此成为可靠动作）→ 清本地凭据/缓存 → 锁屏。
    try {
      await api().post('/auth/logout', {});
    } catch {
      /* 服务端不可达也要完成本地清理 */
    }
    try {
      // 桌面端 X-Refresh-Token 通道的本地副本（web 走 httpOnly cookie）
      localStorage.removeItem('dustnote_refresh');
    } catch {
      /* ignore */
    }
    try {
      const { clearCache } = await import('../db');
      await clearCache();
    } catch {
      /* ignore */
    }
    try {
      const { clear } = await import('../offline-queue');
      await clear();
    } catch {
      /* ignore */
    }
    get().lock();
  },

  hasGraceUnlock(): boolean {
    return peekGraceUnlock();
  },

  async graceUnlock(): Promise<boolean> {
    // C-M（2026-10 审计）：宽限期缓存只在**确认成功**后才消费。此前第一步就
    // consumeGraceUnlock()，若 /auth/refresh 遇到瞬时故障（断网/5xx/429），
    // 缓存已被销毁、无法重试，解锁屏直接落到 needs_unlock——宽限期功能对
    // "短暂离开马上回来"这个核心场景失效，且与 needs_unlock 误锁屏同类。
    const cached = peekGraceUnlockData();
    if (!cached) return false;
    if (get().mode === 'online') {
      try {
        const r = await api().post<{ accessToken: string }>('/auth/refresh');
        consumeGraceUnlock();
        set({
          masterKey: cached.masterKey,
          wrappedMasterKey: cached.wrappedMasterKey,
          accessToken: r.accessToken,
          authState: 'unlocked',
        } as Partial<StoreState>);
        return true;
      } catch (err) {
        const terminal =
          err instanceof ApiException && err.err.status < 500 && err.err.status !== 429;
        if (!terminal) {
          // 瞬时失败：保留缓存，用户可再次点击宽限期按钮重试
          return false;
        }
        // 终局失败（401/403 = refresh token 确实失效）：销毁缓存，要求主密码
        clearGraceUnlock();
        set({ authState: 'needs_unlock' } as Partial<StoreState>);
        return false;
      }
    }
    consumeGraceUnlock();
    set({
      masterKey: cached.masterKey,
      wrappedMasterKey: cached.wrappedMasterKey,
      authState: 'unlocked',
    } as Partial<StoreState>);
    return true;
  },
});
