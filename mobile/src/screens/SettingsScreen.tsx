/**
 * 设置页（v2.0.0 双模式架构）
 *
 * 功能：
 * - 外观：主题模式切换（light/dark/auto，持久化到 AsyncStorage）
 * - 模式：显示当前模式 + 切换模式（含数据迁移）
 * - 数据：导入 / 导出（基于 DataRepository.exportBackup / importBackup）
 *   - 导出：生成 JSON → 写入 RNFS → 通过 Share 分享文件
 *   - 导入：从剪贴板粘贴 JSON → 解析 → 调用 importBackup 覆盖式导入
 * - 账户：锁定
 * - 关于：版本号、加密算法、客户端类型
 *
 * 单机模式不显示"分享管理"（无服务端）
 */

import React, { useState } from 'react';
import {
  View,
  TouchableOpacity,
  ScrollView,
  Alert,
  Modal,
  ActivityIndicator,
  Switch,
  Platform,
} from 'react-native';
import { createSheet, useSpacing } from '../lib/typography';
import { Text } from '../components/Text';
import { FTextInput } from '../components/FTextInput';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../App';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../state/auth';
import { useModeStore } from '../lib/mode-store';
import { setScreenshotAllowed } from '../lib/screenshot';
import { setDiagnosticsEnabled } from '../lib/diagnostics';
import {
  listServerDiagnostics,
  clearServerDiagnostics,
  type ServerDiagnosticEvent,
} from '../lib/diagnostics';
import { clientStateSync, useClientState } from '../lib/client-state-sync';
import { useLanguageStore, type AppLanguage } from '../lib/i18n';
import { useTypographyStore } from '../state/typography';
import { errorText } from '../lib/error-text';
import { createRepository } from '../lib/repository';
import {
  useColors,
  useThemeStore,
  type ThemeMode,
  THEMES,
  type ThemeId,
  paletteFor,
} from '../theme';
import type { AppMode, Preferences } from '@dustnote/shared';
import { MIN_PASSWORD_LENGTH } from '@dustnote/shared';
import { AUTO_LOCK_OPTIONS } from '@dustnote/shared';
import { DENSITY_OPTIONS, FONT_OPTIONS } from '@dustnote/shared';
import { accountFileName, backupFileName, dateStamp, notesArchiveFileName } from '@dustnote/shared';
import {
  decryptString,
  encryptString,
  detectBackup,
  buildNoteTagLine,
  splitNoteTagLine,
  type Ciphertext,
  formatDateTimeStamp,
} from '@dustnote/shared';
import RNFS from 'react-native-fs';
import { Linking } from 'react-native';
import RNShare from 'react-native-share';
import DocumentPicker from 'react-native-document-picker';
import { APP_VERSION } from '../lib/version';
import { isPrivateAddress } from '../lib/net-utils';
import { checkUpdateOnce, resetUpdateCache } from '../lib/use-update-check';
import { savePendingMigration, clearPendingMigration } from '../lib/migration';
import { clearLocalAuthBlob, clearLockoutState } from '../lib/local-auth-storage';
import { setup2fa, enable2fa, disable2fa, get2faStatus } from '../lib/totp-client';
import { pushPreferences } from '../lib/prefs-sync';
import type { CheckUpdateResult } from '@dustnote/shared';
import { resolveBaseUrl } from '../lib/mode-store';
import { useAutoLockStore } from '../state/auto-lock';
import { useReducedMotionStore } from '../state/reduced-motion';
import { api, buildClientHeaders } from '../api';
import { Icon } from '../components/Icon';

/** 服务端设备列表项（GET /devices 返回结构） */
interface DeviceItem {
  id: string;
  name: string;
  platform: string;
  isCurrent: boolean;
  hasRefreshToken?: boolean;
  fingerprintSuffix?: string;
  lastActiveAt: string;
}

const LANG_OPTIONS: Array<{ lang: AppLanguage; key: string }> = [
  { lang: 'zh-CN', key: 'settings.lang_zh' },
  { lang: 'en', key: 'settings.lang_en' },
];

export function SettingsScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const colors = useColors();
  const spacing = useSpacing();
  const { t } = useTranslation();
  const lock = useAuthStore((s) => s.lock);
  const logout = useAuthStore((s) => s.logout);
  const mode = useThemeStore((s) => s.mode);
  const setMode = useThemeStore((s) => s.setMode);
  const themeId = useThemeStore((s) => s.themeId);
  const setThemeId = useThemeStore((s) => s.setThemeId);
  const material = useThemeStore((s) => s.material);
  const setMaterial = useThemeStore((s) => s.setMaterial);
  const language = useLanguageStore((s) => s.language);
  const setLanguage = useLanguageStore((s) => s.setLanguage);
  const autoLock = useAutoLockStore((s) => s.minutes);
  const setAutoLock = useAutoLockStore((s) => s.setMinutes);
  const reducedMotion = useReducedMotionStore((s) => s.enabled);
  const setReducedMotion = useReducedMotionStore((s) => s.setEnabled);
  const font = useTypographyStore((s) => s.font);
  const setFont = useTypographyStore((s) => s.setFont);
  const density = useTypographyStore((s) => s.density);
  const setDensity = useTypographyStore((s) => s.setDensity);

  const MATERIAL_OPTIONS = [
    { value: 'glass' as const, key: 'settings.material_glass' },
    { value: 'flat' as const, key: 'settings.material_flat' },
  ];

  const MODE_OPTIONS: Array<{ mode: ThemeMode; label: string }> = [
    { mode: 'light', label: t('settings.theme_light') },
    { mode: 'dark', label: t('settings.theme_dark') },
    { mode: 'auto', label: t('settings.theme_auto') },
  ];

  // 模式相关
  const appMode = useModeStore((s) => s.mode);
  const currentServerUrl = useModeStore((s) => s.serverUrl);
  const setAppMode = useModeStore((s) => s.setMode);
  const setServerUrl = useModeStore((s) => s.setServerUrl);
  const initialize = useModeStore((s) => s.initialize);
  const masterKey = useAuthStore((s) => s.masterKey);

  // 导入/导出 Modal
  const [showImport, setShowImport] = useState(false);
  const [importJson, setImportJson] = useState('');
  const [busy, setBusy] = useState(false);

  // 模式切换 Modal
  // 跨端功能开关（服务端 /client-state）：allowScreenshot / diagnosticsEnabled
  const clientState = useClientState();
  const allowScreenshot = clientState.settings.allowScreenshot === true;
  const diagEnabled =
    typeof clientState.settings.diagnosticsEnabled === 'boolean'
      ? clientState.settings.diagnosticsEnabled
      : true;
  const [showSwitchMode, setShowSwitchMode] = useState(false);
  const [switchTarget, setSwitchTarget] = useState<AppMode | null>(null);
  const [switchServerUrl, setSwitchServerUrl] = useState('');

  // 服务端诊断查看 / 清除
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [diagEvents, setDiagEvents] = useState<ServerDiagnosticEvent[]>([]);
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagClearing, setDiagClearing] = useState(false);

  const openDiagnostics = async () => {
    setShowDiagnostics(true);
    setDiagLoading(true);
    try {
      setDiagEvents(await listServerDiagnostics());
    } catch (err) {
      Alert.alert(t('settings.diagnostics_load_failed'), errorText(err));
    } finally {
      setDiagLoading(false);
    }
  };

  const onClearDiagnostics = () => {
    Alert.alert(t('settings.diagnostics_clear_title'), t('settings.diagnostics_clear_confirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.confirm'),
        style: 'destructive',
        onPress: () => {
          void (async () => {
            setDiagClearing(true);
            try {
              await clearServerDiagnostics();
              setDiagEvents([]);
            } catch (err) {
              Alert.alert(t('settings.diagnostics_clear_failed'), errorText(err));
            } finally {
              setDiagClearing(false);
            }
          })();
        },
      },
    ]);
  };

  // 更新检查
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateResult, setUpdateResult] = useState<CheckUpdateResult | null>(null);

  // 修改主密码 Modal
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [pwCurrent, setPwCurrent] = useState('');
  const [pwNew, setPwNew] = useState('');
  const [pwConfirm, setPwConfirm] = useState('');
  const [pwBusy, setPwBusy] = useState(false);

  // 设备管理 Modal（联机模式）
  const [showDevices, setShowDevices] = useState(false);
  const [devices, setDevices] = useState<DeviceItem[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  // 删除账户（联机模式，GDPR Article 17）：走原生 Alert 流程，无法在弹窗内展示 busy 态
  const styles = makeStyles(colors);

  // ========== 设备管理（联机模式） ==========
  const loadDevices = async () => {
    setDevicesLoading(true);
    try {
      const baseUrl = resolveBaseUrl();
      const token = useAuthStore.getState().accessToken;
      const r = await fetch(`${baseUrl}/devices`, {
        headers: { Authorization: `Bearer ${token}`, ...(await buildClientHeaders()) },
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = (await r.json()) as { devices: DeviceItem[] };
      setDevices(data.devices ?? []);
    } catch (err) {
      Alert.alert(t('settings.devices_load_failed'), errorText(err));
    } finally {
      setDevicesLoading(false);
    }
  };

  const openDevices = () => {
    setShowDevices(true);
    void loadDevices();
  };

  const kickDevice = (device: DeviceItem) => {
    Alert.alert(
      t('settings.device_kick'),
      t('settings.device_kick_confirm', { name: device.name }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('settings.device_kick'),
          style: 'destructive',
          onPress: async () => {
            try {
              const baseUrl = resolveBaseUrl();
              const token = useAuthStore.getState().accessToken;
              const r = await fetch(`${baseUrl}/devices/${device.id}`, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${token}`, ...(await buildClientHeaders()) },
              });
              if (!r.ok) throw new Error(`HTTP ${r.status}`);
              setDevices((prev) => prev.filter((d) => d.id !== device.id));
              Alert.alert(t('settings.device_kicked'));
            } catch (err) {
              Alert.alert(t('settings.device_kick_failed'), errorText(err));
            }
          },
        },
      ]
    );
  };

  /** 注销除当前设备外的所有设备（服务端 DELETE /devices） */
  const revokeOtherDevices = () => {
    if (!devices.some((d) => !d.isCurrent && d.hasRefreshToken)) return;
    Alert.alert(t('settings.devices_kick_all'), t('settings.devices_kick_all_confirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('settings.devices_kick_all'),
        style: 'destructive',
        onPress: async () => {
          try {
            await api.delete('/devices');
            setDevices((prev) =>
              prev.map((d) => (d.isCurrent ? d : { ...d, hasRefreshToken: false }))
            );
            Alert.alert(t('settings.devices_kicked_all'));
          } catch (err) {
            Alert.alert(t('common.error'), errorText(err));
          }
        },
      },
    ]);
  };

  // ========== 删除账户（GDPR Article 17，两步确认） ==========
  const onDeleteAccountStep1 = () => {
    Alert.alert(t('settings.delete_account'), t('settings.delete_account_confirm_1'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('common.confirm'), style: 'destructive', onPress: onDeleteAccountStep2 },
    ]);
  };

  const onDeleteAccountStep2 = () => {
    Alert.alert(t('settings.delete_account'), t('settings.delete_account_confirm_2'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('settings.delete_account'),
        style: 'destructive',
        onPress: async () => {
          try {
            const baseUrl = resolveBaseUrl();
            const token = useAuthStore.getState().accessToken;
            const r = await fetch(`${baseUrl}/account`, {
              method: 'DELETE',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
                ...(await buildClientHeaders()),
              },
              body: JSON.stringify({ confirm: true }),
            });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            Alert.alert(t('settings.delete_account_success'));
            // 锁定清密钥 → 重新探测（服务端已无账户 → uninitialized → Setup 页）
            lock();
            void useAuthStore.getState().init();
          } catch (err) {
            Alert.alert(t('settings.delete_account_failed'), errorText(err));
          }
        },
      },
    ]);
  };

  // ========== 更新检查 ==========
  const onCheckUpdate = async () => {
    if (updateChecking) return;
    setUpdateChecking(true);
    setUpdateResult(null);
    resetUpdateCache();
    try {
      const r = await checkUpdateOnce();
      setUpdateResult(r);
      if (r.status === 'force_update' && r.updateUrl) {
        Alert.alert(
          t('settings.update_available'),
          t('settings.update_force_detail', { message: r.message ?? '' }),
          [
            { text: t('settings.update_later'), style: 'cancel' },
            {
              text: t('settings.update_download'),
              onPress: () => void Linking.openURL(r.updateUrl!),
            },
          ]
        );
      } else if (r.hasUpdate && r.manifest) {
        const latest = r.manifest.latest.version;
        Alert.alert(
          t('settings.update_available'),
          t('settings.update_detail', { latest, current: APP_VERSION }),
          [
            { text: t('settings.update_later'), style: 'cancel' },
            {
              text: t('settings.update_download'),
              onPress: () => {
                if (r.updateUrl) void Linking.openURL(r.updateUrl);
              },
            },
          ]
        );
      } else if (r.status === 'ok') {
        Alert.alert(
          t('settings.update_up_to_date'),
          t('settings.update_current_detail', { version: APP_VERSION })
        );
      } else if (r.status === 'error') {
        Alert.alert(t('settings.update_check_failed'), r.message ?? t('errors.unknown'));
      }
    } finally {
      setUpdateChecking(false);
    }
  };

  // ========== 导出 ==========
  // 使用 react-native-share 分享真实 JSON 文件。
  // 注意：RN 内置 Share.share 在 Android 上只支持文本（message），无法分享文件，
  // 会导致生成只含无关文字的 TXT。RNShare 通过 FileProvider 分享 cache 目录下的文件。
  const onExport = async () => {
    if (!masterKey) {
      Alert.alert(t('common.hint'), t('common.unlock_required'));
      return;
    }
    setBusy(true);
    try {
      const repo = createRepository({
        mode: appMode,
        serverUrl: useModeStore.getState().serverUrl,
        accessToken: useAuthStore.getState().accessToken,
        deviceId: useAuthStore.getState().deviceId,
      });
      const payload = await repo.exportBackup();
      const json = JSON.stringify(payload, null, 2);
      const ts = dateStamp();
      const filename = backupFileName(ts);
      // 写入缓存目录（RNShare 的 FileProvider 仅暴露 cache-path 与 Download/）
      const dir = RNFS.CachesDirectoryPath || RNFS.DocumentDirectoryPath;
      const path = `${dir}/${filename}`;
      await RNFS.writeFile(path, json, 'utf8');
      // 通过 react-native-share 打开分享面板，分享真实 .json 文件
      try {
        await RNShare.open({
          title: t('settings.export_title'),
          subject: t('settings.export_message', { ts }),
          url: `file://${path}`,
          type: 'application/json',
          filename,
          failOnCancel: false,
        });
      } catch (shareErr) {
        // 分享失败（非取消）：文件仍在缓存目录，提示用户
        Alert.alert(
          t('settings.export_backup_generated'),
          t('settings.export_backup_generated_detail', { filename })
        );
      }
    } catch (err) {
      Alert.alert(t('settings.export_failed'), errorText(err));
    } finally {
      setBusy(false);
    }
  };

  // ========== 导出账户数据（服务端，GDPR Article 20） ==========
  // 与上面的本地导出不同：数据直接来自服务端（账户元数据 + 密文笔记），
  // 用于换机/存档。密文只有主密码能解，导出文件不含明文。
  const onExportAccount = async () => {
    setBusy(true);
    try {
      const data = await api.get<unknown>('/account/export');
      const ts = dateStamp();
      const filename = accountFileName(ts);
      const dir = RNFS.CachesDirectoryPath || RNFS.DocumentDirectoryPath;
      const path = `${dir}/${filename}`;
      await RNFS.writeFile(path, JSON.stringify(data, null, 2), 'utf8');
      try {
        await RNShare.open({
          title: t('settings.export_account_title'),
          subject: t('settings.export_account_message', { ts }),
          url: `file://${path}`,
          type: 'application/json',
          filename,
          failOnCancel: false,
        });
      } catch {
        Alert.alert(
          t('settings.export_backup_generated'),
          t('settings.export_backup_generated_detail', { filename })
        );
      }
    } catch (err) {
      Alert.alert(t('settings.export_account_failed'), errorText(err));
    } finally {
      setBusy(false);
    }
  };

  // ========== 导入 ==========
  const onImportConfirm = async () => {
    if (!masterKey) {
      Alert.alert(t('common.hint'), t('common.unlock_required'));
      return;
    }
    if (!importJson.trim()) {
      Alert.alert(t('common.hint'), t('settings.import_paste_hint'));
      return;
    }
    setBusy(true);
    try {
      // 形状判定走 shared 单一实现：只接受密文契约备份。
      // web 明文备份（无 ciphertext）会被拒绝，避免清空本地库后写入解不开的笔记。
      const detected = detectBackup(JSON.parse(importJson) as unknown);
      if (!detected || detected.kind !== 'repository') {
        throw new Error(t('settings.import_invalid'));
      }
      const payload = detected.payload;
      Alert.alert(
        t('settings.import_confirm_title'),
        t('settings.import_confirm_detail', {
          notes: payload.notes.length,
          folders: payload.folders.length,
          tags: payload.tags.length,
        }),
        [
          { text: t('common.cancel'), style: 'cancel' },
          {
            text: t('settings.import_confirm'),
            style: 'destructive',
            onPress: async () => {
              try {
                const repo = createRepository({
                  mode: appMode,
                  serverUrl: useModeStore.getState().serverUrl,
                  accessToken: useAuthStore.getState().accessToken,
                  deviceId: useAuthStore.getState().deviceId,
                });
                await repo.clearBusinessData();
                await repo.importBackup(payload);
                Alert.alert(t('settings.import_success'), t('settings.import_success_detail'), [
                  {
                    text: t('common.ok'),
                    onPress: () => {
                      setShowImport(false);
                      setImportJson('');
                      // 重新加载数据（通过锁定 + 解锁流程）；
                      // 单机模式无 'Unlock' 路由，必须按 appMode 选择，否则导航中断
                      lock();
                      navigation.reset({
                        index: 0,
                        routes: [
                          {
                            name: appMode === 'standalone' ? 'StandaloneUnlock' : 'Unlock',
                          },
                        ],
                      });
                    },
                  },
                ]);
              } catch (err) {
                Alert.alert(t('settings.import_failed'), errorText(err));
              } finally {
                setBusy(false);
              }
            },
          },
        ]
      );
    } catch (err) {
      Alert.alert(
        t('settings.import_parse_failed'),
        t('settings.import_json_error', { reason: errorText(err) })
      );
      setBusy(false);
    }
  };

  // ========== 导出为 Markdown ==========
  // 解密所有笔记，格式化为单个 .md 文件（每篇笔记以 # 标题 + --- 分隔）
  const onExportMarkdown = async () => {
    if (!masterKey) {
      Alert.alert(t('common.hint'), t('common.unlock_required'));
      return;
    }
    setBusy(true);
    try {
      const repo = createRepository({
        mode: appMode,
        serverUrl: useModeStore.getState().serverUrl,
        accessToken: useAuthStore.getState().accessToken,
        deviceId: useAuthStore.getState().deviceId,
      });
      const snapshot = await repo.loadAll();
      const activeNotes = snapshot.notes.filter((n) => !n.deletedAt);

      // 逐条解密，拼接为 Markdown
      const parts: string[] = [];
      let ok = 0;
      for (const note of activeNotes) {
        try {
          const env = JSON.parse(note.ciphertext) as
            | { v?: number; payload?: Ciphertext }
            | Ciphertext;
          const payload: Ciphertext =
            env && typeof env === 'object' && 'payload' in env ? env.payload! : (env as Ciphertext);
          const json = await decryptString(masterKey, payload);
          const pt = JSON.parse(json) as { title: string; content: string; tags?: string[] };
          const tagsLine = buildNoteTagLine(Array.isArray(pt.tags) ? pt.tags : []);
          parts.push(`# ${pt.title || t('editor.untitled')}\n\n${pt.content}${tagsLine}\n\n---\n`);
          ok++;
        } catch {
          // 解密失败的笔记跳过
        }
      }

      const md = parts.join('\n');
      const ts = dateStamp();
      const filename = notesArchiveFileName(ts, 'md');
      const dir = RNFS.CachesDirectoryPath || RNFS.DocumentDirectoryPath;
      const path = `${dir}/${filename}`;
      // 添加 UTF-8 BOM 确保 Windows 记事本兼容
      await RNFS.writeFile(path, '\uFEFF' + md, 'utf8');

      try {
        await RNShare.open({
          title: t('settings.export_md_title'),
          subject: t('settings.export_md_message', { ts }),
          url: `file://${path}`,
          type: 'text/markdown',
          filename,
          failOnCancel: false,
        });
      } catch {
        Alert.alert(
          t('settings.export_file_generated'),
          t('settings.export_md_generated_detail', { filename })
        );
      }
      Alert.alert(
        t('settings.export_success'),
        t('settings.export_md_success_detail', { count: ok })
      );
    } catch (err) {
      Alert.alert(t('settings.export_failed'), errorText(err));
    } finally {
      setBusy(false);
    }
  };

  // ========== 从文件导入 ==========
  // 支持 .json（备份文件）和 .md/.txt（Markdown 笔记）
  const onImportFile = async () => {
    if (!masterKey) {
      Alert.alert(t('common.hint'), t('common.unlock_required'));
      return;
    }
    try {
      const result = await DocumentPicker.pick({
        type: [DocumentPicker.types.allFiles],
        copyTo: 'cachesDirectory',
      });
      if (!result || result.length === 0) return;
      const file = result[0];
      const content = await RNFS.readFile(file.fileCopyUri || file.uri, 'utf8');

      // 判断格式：JSON 备份 vs Markdown/TXT
      const trimmed = content.trim();
      if (trimmed.startsWith('{') && trimmed.includes('"notes"')) {
        // JSON 备份格式 — 走原有 importBackup 流程
        const detected = detectBackup(JSON.parse(trimmed) as unknown);
        if (!detected || detected.kind !== 'repository') {
          throw new Error(t('settings.import_invalid'));
        }
        const payload = detected.payload;
        Alert.alert(
          t('settings.import_confirm_title'),
          t('settings.import_file_json_detail', { count: payload.notes.length }),
          [
            { text: t('common.cancel'), style: 'cancel' },
            {
              text: t('settings.import_confirm'),
              style: 'destructive',
              onPress: async () => {
                setBusy(true);
                try {
                  const repo = createRepository({
                    mode: appMode,
                    serverUrl: useModeStore.getState().serverUrl,
                    accessToken: useAuthStore.getState().accessToken,
                    deviceId: useAuthStore.getState().deviceId,
                  });
                  await repo.clearBusinessData();
                  await repo.importBackup(payload);
                  Alert.alert(t('settings.import_success'), t('settings.import_restored'), [
                    {
                      text: t('common.ok'),
                      onPress: () => {
                        lock();
                        navigation.reset({
                          index: 0,
                          routes: [
                            {
                              name: appMode === 'standalone' ? 'StandaloneUnlock' : 'Unlock',
                            },
                          ],
                        });
                      },
                    },
                  ]);
                } catch (e) {
                  Alert.alert(t('settings.import_failed'), errorText(e));
                } finally {
                  setBusy(false);
                }
              },
            },
          ]
        );
      } else {
        // Markdown/TXT 格式 — 按 --- 分隔符拆分为多篇笔记
        const sections = content
          .split(/\n---+\n/)
          .map((s) => s.trim())
          .filter((s) => s.length > 0);
        if (sections.length === 0) {
          Alert.alert(t('settings.import_failed'), t('settings.import_file_empty'));
          return;
        }
        Alert.alert(
          t('settings.import_confirm_title'),
          t('settings.import_file_md_detail', { count: sections.length }),
          [
            { text: t('common.cancel'), style: 'cancel' },
            {
              text: t('settings.import_confirm'),
              onPress: async () => {
                setBusy(true);
                try {
                  const repo = createRepository({
                    mode: appMode,
                    serverUrl: useModeStore.getState().serverUrl,
                    accessToken: useAuthStore.getState().accessToken,
                    deviceId: useAuthStore.getState().deviceId,
                  });
                  let imported = 0;
                  for (const section of sections) {
                    // 解析 Markdown：第一行 # 开头为标题，其余为正文
                    const lines = section.split('\n');
                    let title = t('settings.imported_note_title');
                    let contentStart = 0;
                    if (lines[0] && lines[0].startsWith('# ')) {
                      title = lines[0].slice(2).trim();
                      contentStart = 1;
                    }
                    // 跳过标题后的空行
                    while (contentStart < lines.length && lines[contentStart].trim() === '') {
                      contentStart++;
                    }
                    const noteContent = lines.slice(contentStart).join('\n').trim();
                    // 提取 > #tags:xxx 行中的标签（兼容历史「> 标签：」/「> Tags:」）
                    const { tags, clean: cleanContent } = splitNoteTagLine(noteContent);
                    const json = JSON.stringify({ title, content: cleanContent, tags });
                    // 加密并创建笔记（createNote 直接接受 ciphertext）
                    const payload = await encryptString(masterKey, json, 1);
                    const env = { v: 1, payload };
                    await repo.createNote({
                      ciphertext: JSON.stringify(env),
                      keyVersion: 1,
                      folderId: null,
                    });
                    imported++;
                  }
                  Alert.alert(
                    t('settings.import_success'),
                    t('settings.import_md_success_detail', { count: imported })
                  );
                } catch (e) {
                  Alert.alert(t('settings.import_failed'), errorText(e));
                } finally {
                  setBusy(false);
                }
              },
            },
          ]
        );
      }
    } catch (err) {
      if (DocumentPicker.isCancel(err)) return;
      Alert.alert(t('settings.read_file_failed'), errorText(err));
    }
  };

  // ========== 模式切换 ==========
  // v2.4.4 修复「迁移后密文不可解密」：
  // 旧流程在 importBackup 后 lock() 清空 masterKey，新模式 setup/unlock 生成新 masterKey，
  // 导入的密文绑定旧 masterKey → 全部 🔒 解密失败。
  // 新流程（延迟迁移，DM-7 原子化）：
  // 1. 导出备份 → 把旧 masterKey 副本放入内存 pending + 备份持久化到 AsyncStorage
  // 2. 切换模式 + lock()（所有可能失败的步骤都发生在切换之前 → 失败可回滚到原模式）
  // 3. 新模式 setup / unlock / recover 成功后（auth store 内）自动导入待迁移数据，
  //    并用新模式 masterKey 重加密 —— 迁移后所有笔记可正常解密，不出现「🔒 解密失败」。
  const onSwitchModeConfirm = async () => {
    if (!masterKey) {
      Alert.alert(t('common.hint'), t('common.unlock_required'));
      return;
    }
    if (!switchTarget) {
      Alert.alert(t('common.hint'), t('settings.err_target_required'));
      return;
    }
    if (switchTarget === 'online' && !switchServerUrl.trim()) {
      Alert.alert(t('common.hint'), t('settings.err_server_required'));
      return;
    }
    if (switchTarget === appMode) {
      Alert.alert(t('common.hint'), t('settings.err_same_mode'));
      return;
    }
    // F9/F13（对齐 ModeSelectScreen 的 M16）：公网明文 HTTP 提示。
    // 必须放在同模式检查之后,且**阻塞等待确认**——非阻塞 Alert 会被紧随的
    // 成功弹窗顶掉,用户根本读不到警告
    if (
      switchTarget === 'online' &&
      /^http:\/\//i.test(switchServerUrl.trim()) &&
      !isPrivateAddress(switchServerUrl.trim())
    ) {
      const proceed = await new Promise<boolean>((resolve) => {
        Alert.alert(t('common.hint'), t('mode_select.warn_plain_http'), [
          { text: t('common.cancel'), style: 'cancel', onPress: () => resolve(false) },
          { text: t('common.confirm'), onPress: () => resolve(true) },
        ]);
      });
      if (!proceed) return;
    }
    setBusy(true);
    try {
      // 1. 导出当前模式数据（失败则中止，未做任何变更）
      const oldRepo = createRepository({
        mode: appMode,
        serverUrl: useModeStore.getState().serverUrl,
        accessToken: useAuthStore.getState().accessToken,
        deviceId: useAuthStore.getState().deviceId,
      });
      const backup = await oldRepo.exportBackup();

      // 2. 保留旧 masterKey（内存副本，lock() 不清除它）+ 备份持久化（失败则中止）
      useAuthStore.getState().setPendingMasterKey(masterKey);
      await savePendingMigration(backup, useAuthStore.getState().userId);

      // 3. 更新模式状态（此后不可回退，但所有可能失败的步骤都已过去）
      setAppMode(switchTarget);
      if (switchTarget === 'online') {
        setServerUrl(switchServerUrl.trim());
      } else {
        setServerUrl(null);
      }
      initialize();

      setShowSwitchMode(false);
      setSwitchTarget(null);
      setSwitchServerUrl('');

      // 4. 锁定并重新探测目标模式的鉴权状态（App.tsx 据此自动路由到 Setup / Unlock）
      lock();
      void useAuthStore.getState().init();

      Alert.alert(
        t('settings.switch_success'),
        t('settings.switch_success_migration_detail', {
          mode:
            switchTarget === 'online'
              ? t('settings.switch_mode_short_online')
              : t('settings.switch_mode_short_standalone'),
        }),
        [{ text: t('common.ok') }]
      );
    } catch (err) {
      // 失败：模式未变更，数据未受影响（DM-7 原子化回滚）
      Alert.alert(t('settings.switch_failed'), errorText(err));
    } finally {
      setBusy(false);
    }
  };

  // ========== 修改主密码 ==========
  const onChangePasswordSubmit = async () => {
    if (!pwCurrent.trim() || !pwNew.trim()) {
      Alert.alert(t('common.hint'), t('settings.change_pw_required'));
      return;
    }
    if (pwNew.length < MIN_PASSWORD_LENGTH) {
      Alert.alert(t('common.hint'), t('settings.change_pw_too_short'));
      return;
    }
    if (pwNew !== pwConfirm) {
      Alert.alert(t('common.hint'), t('settings.change_pw_mismatch'));
      return;
    }
    setPwBusy(true);
    try {
      const auth = useAuthStore.getState();
      if (appMode === 'online') {
        await auth.changePassword(pwCurrent, pwNew);
        Alert.alert(
          t('settings.change_password_success'),
          t('settings.change_password_success_detail')
        );
      } else {
        const newCode = await auth.changePasswordStandalone(pwCurrent, pwNew);
        Alert.alert(
          t('settings.change_password_success'),
          t('settings.change_password_success_standalone_detail', { code: newCode })
        );
      }
      setShowChangePassword(false);
      setPwCurrent('');
      setPwNew('');
      setPwConfirm('');
    } catch (err) {
      Alert.alert(t('settings.change_password_failed'), errorText(err));
    } finally {
      setPwBusy(false);
    }
  };

  // ========== 清空数据 ==========

  // ========== 2FA / TOTP ==========
  const [show2fa, setShow2fa] = useState(false);
  const [totpEnabled, setTotpEnabled] = useState(false);
  const [totpSecret, setTotpSecret] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [totpBusy, setTotpBusy] = useState(false);
  // 关闭 2FA 的独立验证码弹窗（此前复用 setup 的 totpCode，但那个输入框只在
  // setup 弹窗里渲染，totpEnabled 时永远拿不到 6 位码 → 关闭流程必失败）
  const [showDisable2fa, setShowDisable2fa] = useState(false);
  const [disableCode, setDisableCode] = useState('');
  const [disableBusy, setDisableBusy] = useState(false);

  // 加载2FA状态（联机模式）
  React.useEffect(() => {
    if (appMode !== 'online') return;
    get2faStatus()
      .then((r) => setTotpEnabled(r.enabled))
      .catch(() => {});
  }, [appMode]);

  const onSetup2fa = async () => {
    setTotpBusy(true);
    try {
      const r = await setup2fa();
      setTotpSecret(r.secret);
    } catch (err) {
      Alert.alert(t('common.error'), errorText(err));
    } finally {
      setTotpBusy(false);
    }
  };

  const onEnable2fa = async () => {
    if (totpCode.length !== 6) {
      Alert.alert(t('common.hint'), t('settings.totp_code_required'));
      return;
    }
    setTotpBusy(true);
    try {
      await enable2fa(totpCode);
      setTotpEnabled(true);
      setShow2fa(false);
      setTotpSecret('');
      setTotpCode('');
      Alert.alert(t('settings.totp_enabled_title'), t('settings.totp_enabled_detail'));
    } catch (err) {
      Alert.alert(t('common.error'), errorText(err));
    } finally {
      setTotpBusy(false);
    }
  };

  const onDisable2fa = async () => {
    const code = disableCode.trim();
    if (code.length !== 6) {
      Alert.alert(t('common.hint'), t('settings.totp_code_required'));
      return;
    }
    setDisableBusy(true);
    try {
      await disable2fa(code);
      setTotpEnabled(false);
      setShowDisable2fa(false);
      setDisableCode('');
      Alert.alert(t('settings.totp_disabled_title'), t('settings.totp_disabled_detail'));
    } catch (err) {
      Alert.alert(t('common.error'), errorText(err));
    } finally {
      setDisableBusy(false);
    }
  };

  // ========== 清空数据 ==========
  const onClearData = () => {
    Alert.alert(t('settings.clear_data'), t('settings.clear_data_confirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('settings.clear_data_btn'),
        style: 'destructive',
        onPress: async () => {
          setBusy(true);
          try {
            const repo = createRepository({
              mode: appMode,
              serverUrl: useModeStore.getState().serverUrl,
              accessToken: useAuthStore.getState().accessToken,
              deviceId: useAuthStore.getState().deviceId,
            });
            if (appMode === 'online') {
              // 服务端无批量清空接口，逐条永久删除 + 重置偏好
              const snapshot = await repo.loadAll();
              for (const n of snapshot.notes) {
                await repo.permanentDeleteNote(n.id);
              }
              const defaultPrefs: Preferences = {
                theme: 'liquid-glass',
                mode: 'auto',
                font: 'system',
                density: 'standard',
                autoLock: 15,
                language: 'zh-CN',
              };
              await repo.setPreferences(defaultPrefs).catch(() => undefined);
              Alert.alert(
                t('settings.clear_data_success'),
                t('settings.clear_data_success_detail')
              );
            } else {
              await repo.clearBusinessData();
              // 单机模式：一并清空本地鉴权，回到首次设置
              await clearLocalAuthBlob();
              await clearLockoutState();
              await clearPendingMigration();
              lock();
              useAuthStore.setState({ pendingMasterKey: null, authState: 'uninitialized' });
              navigation.reset({
                index: 0,
                routes: [{ name: 'StandaloneSetup' }],
              });
            }
          } catch (err) {
            Alert.alert(t('settings.clear_data_failed'), errorText(err));
          } finally {
            setBusy(false);
          }
        },
      },
    ]);
  };

  return (
    <ScrollView style={styles.container}>
      <Section title={t('settings.appearance')} colors={colors}>
        {/* 主题选择：6 主题（与 Web 端一致） */}
        <View style={styles.themeGrid}>
          {THEMES.map((opt) => {
            const active = themeId === opt.id;
            return (
              <TouchableOpacity
                key={opt.id}
                style={[
                  styles.themeChip,
                  active && {
                    backgroundColor: colors.accentSoft,
                    borderColor: colors.accent,
                  },
                ]}
                onPress={() => {
                  setThemeId(opt.id as ThemeId);
                  pushPreferences({ theme: opt.id as ThemeId });
                }}
              >
                {/* 真实配色预览（§2.6）：叶子/气泡这类 emoji 传达不了"雾霭蓝"和
                    "暮色森林"到底差在哪，选皮肤应该用眼睛而不是读名字 */}
                <View style={styles.themeSwatch}>
                  {(['light', 'dark'] as const).map((m) => {
                    const p = paletteFor(opt.id as ThemeId, m);
                    return (
                      <View
                        key={m}
                        style={[styles.themeHalf, { backgroundColor: p.bg, borderColor: p.border }]}
                      >
                        <View style={[styles.themeBar, { backgroundColor: p.accent }]} />
                        <View
                          style={[styles.themeBar, { backgroundColor: p.card, width: '70%' }]}
                        />
                        <View
                          style={[styles.themeBar, { backgroundColor: p.muted, width: '45%' }]}
                        />
                      </View>
                    );
                  })}
                </View>
                <Text
                  style={[
                    styles.themeChipText,
                    active && { color: colors.accent, fontWeight: '700' },
                  ]}
                >
                  {t(`settings.theme_${opt.id}`)}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
        {/* 模式：light / dark / auto */}
        <View style={styles.modeRow}>
          {MODE_OPTIONS.map((opt) => {
            const active = mode === opt.mode;
            return (
              <TouchableOpacity
                key={opt.mode}
                style={[
                  styles.modeChip,
                  active && { backgroundColor: colors.mint600, borderColor: colors.mint600 },
                ]}
                onPress={() => {
                  setMode(opt.mode);
                  pushPreferences({ mode: opt.mode });
                }}
              >
                <Text style={[styles.modeChipText, active && { color: colors.onAccent }]}>
                  {opt.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
        {/* 材质档：与 web 的 data-effect、小程序的 material-flat 同一语义。
            通透近似吃的是合成开销，低配机与省电模式必须有退路 */}
        <View style={[styles.modeRow, { marginTop: spacing(10) }]}>
          {MATERIAL_OPTIONS.map((opt) => {
            const active = material === opt.value;
            return (
              <TouchableOpacity
                key={opt.value}
                style={[
                  styles.modeChip,
                  active && { backgroundColor: colors.mint600, borderColor: colors.mint600 },
                ]}
                onPress={() => setMaterial(opt.value)}
              >
                <Text style={[styles.modeChipText, active && { color: colors.onAccent }]}>
                  {t(opt.key)}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
        {/* 字体档：与 web / 小程序同一套档位（shared/typography）。
            移动端此前**没有这一项**——文档 §13.5 把「主题/字体/密度」标成 ✅，
            但 mobile/src 里连一个字体设置都找不到，选了也不会有任何变化。
            现在由 components/Text 注入 fontFamily（RN 的 Text 不继承父级字体）。 */}
        <View style={[styles.modeRow, { marginTop: spacing(10) }]}>
          <Text style={styles.groupLabel}>{t('settings.font')}</Text>
          {FONT_OPTIONS.map((opt) => {
            const active = font === opt;
            return (
              <TouchableOpacity
                key={opt}
                style={[
                  styles.modeChip,
                  active && { backgroundColor: colors.mint600, borderColor: colors.mint600 },
                ]}
                onPress={() => {
                  setFont(opt);
                  pushPreferences({ font: opt });
                }}
              >
                <Text style={[styles.modeChipText, active && { color: colors.onAccent }]}>
                  {opt === 'system' ? t('settings.font_system') : 'Manrope'}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
        {/* 密度档：与 web 同一个旋钮（字号 / 行高 / 间距同乘），
            由 lib/typography 的 createSheet 在每屏样式表上生效 */}
        <View style={[styles.modeRow, { marginTop: spacing(10) }]}>
          <Text style={styles.groupLabel}>{t('settings.density')}</Text>
          {DENSITY_OPTIONS.map((opt) => {
            const active = density === opt;
            return (
              <TouchableOpacity
                key={opt}
                style={[
                  styles.modeChip,
                  active && { backgroundColor: colors.mint600, borderColor: colors.mint600 },
                ]}
                onPress={() => {
                  setDensity(opt);
                  pushPreferences({ density: opt });
                }}
              >
                <Text style={[styles.modeChipText, active && { color: colors.onAccent }]}>
                  {t(`settings.density_${opt}`)}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
        {/* 降低动效（A11Y）：RN 没有 CSS 媒体查询，显式开关由 lib/motion 消费 */}
        <View style={[styles.switchRow, { marginTop: spacing(10) }]}>
          <Text style={styles.rowLabel}>{t('settings.reduced_motion')}</Text>
          <Switch
            value={reducedMotion}
            onValueChange={(v: boolean) => {
              setReducedMotion(v);
              clientStateSync.setSettings({ reducedMotion: v });
            }}
          />
        </View>
      </Section>

      <Section title={t('settings.language_section')} colors={colors}>
        <View style={styles.modeRow}>
          {LANG_OPTIONS.map((opt) => {
            const active = language === opt.lang;
            return (
              <TouchableOpacity
                key={opt.lang}
                style={[
                  styles.modeChip,
                  active && { backgroundColor: colors.mint600, borderColor: colors.mint600 },
                ]}
                onPress={() => {
                  setLanguage(opt.lang);
                  pushPreferences({ language: opt.lang });
                }}
              >
                <Text style={[styles.modeChipText, active && { color: colors.onAccent }]}>
                  {t(opt.key)}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </Section>

      <Section title={t('settings.app_mode_section')} colors={colors}>
        <Row
          label={t('settings.current_mode')}
          detail={
            appMode === 'standalone' ? t('settings.mode_standalone') : t('settings.mode_online')
          }
          colors={colors}
        />
        {appMode === 'online' && (
          <Row
            label={t('mode_select.server_url')}
            detail={currentServerUrl ?? '-'}
            colors={colors}
          />
        )}
        <Row
          label={t('settings.switch_mode')}
          onPress={() => {
            setSwitchTarget(appMode === 'standalone' ? 'online' : 'standalone');
            // 已联机时回填当前地址，避免用户重填
            setSwitchServerUrl(useModeStore.getState().serverUrl ?? '');
            setShowSwitchMode(true);
          }}
          colors={colors}
        />
        <Text style={styles.modeHint}>{t('settings.switch_mode_hint')}</Text>
      </Section>

      <Section title={t('settings.privacy_section')} colors={colors}>
        {Platform.OS === 'android' && (
          <View style={styles.switchRow}>
            <Text style={styles.rowLabel}>{t('settings.allow_screenshot')}</Text>
            <Switch
              value={allowScreenshot}
              onValueChange={(v: boolean) => {
                // 统一存服务端 /client-state：本端立即生效并上传，其他端实时收到
                clientStateSync.setSettings({ allowScreenshot: v });
                void setScreenshotAllowed(v);
              }}
            />
          </View>
        )}
        {/* 诊断上报（P0-4）：错误只会发往用户自己的服务器；单机模式无接收方 */}
        {appMode === 'online' && (
          <>
            <View style={styles.switchRow}>
              <Text style={styles.rowLabel}>{t('settings.diagnostics_toggle')}</Text>
              <Switch
                value={diagEnabled}
                onValueChange={(v: boolean) => {
                  clientStateSync.setSettings({ diagnosticsEnabled: v });
                  void setDiagnosticsEnabled(v);
                }}
              />
            </View>
            <Text style={styles.modeHint}>{t('settings.diagnostics_toggle_detail')}</Text>
            <Row
              label={t('settings.diagnostics_view')}
              detail={t('settings.diagnostics_view_detail')}
              onPress={() => void openDiagnostics()}
              colors={colors}
            />
          </>
        )}
        {/* 自动锁屏（用户指南 §7）：空闲 N 分钟锁定；切后台仍立即锁定 */}
        <View style={styles.modeRow}>
          {AUTO_LOCK_OPTIONS.map((n) => {
            const active = autoLock === n;
            return (
              <TouchableOpacity
                key={n}
                style={[
                  styles.modeChip,
                  active && { backgroundColor: colors.mint600, borderColor: colors.mint600 },
                ]}
                onPress={() => {
                  setAutoLock(n);
                  pushPreferences({ autoLock: n });
                }}
              >
                <Text style={[styles.modeChipText, active && { color: colors.onAccent }]}>
                  {n === 0 ? t('settings.auto_lock_off') : t('settings.auto_lock_min', { n })}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
        <Text style={styles.modeHint}>{t('settings.auto_lock_hint')}</Text>
      </Section>

      <Section title={t('settings.data_section')} colors={colors}>
        <Row label={t('settings.export')} onPress={onExport} colors={colors} />
        {appMode === 'online' && (
          <Row label={t('settings.export_account')} onPress={onExportAccount} colors={colors} />
        )}
        <Row label={t('settings.export_md_row')} onPress={onExportMarkdown} colors={colors} />
        <Row
          label={t('settings.import')}
          onPress={() => {
            setImportJson('');
            setShowImport(true);
          }}
          colors={colors}
        />
        <Row label={t('settings.import_file_row')} onPress={onImportFile} colors={colors} />
        <Text style={styles.modeHint}>{t('settings.data_hint')}</Text>
      </Section>

      <Section title={t('settings.account_section')} colors={colors}>
        <Row
          label={t('settings.change_password_row')}
          onPress={() => {
            setPwCurrent('');
            setPwNew('');
            setPwConfirm('');
            setShowChangePassword(true);
          }}
          colors={colors}
        />
        {appMode === 'online' && (
          <Row
            label={totpEnabled ? t('settings.totp_row_on') : t('settings.totp_row_off')}
            onPress={() => {
              if (totpEnabled) {
                setDisableCode('');
                setShowDisable2fa(true);
              } else {
                setTotpCode('');
                void onSetup2fa();
                setShow2fa(true);
              }
            }}
            colors={colors}
          />
        )}
        {appMode === 'online' && (
          <Row
            label={t('settings.shares')}
            onPress={() => navigation.navigate('Shares')}
            colors={colors}
          />
        )}
        {appMode === 'online' && (
          <Row label={t('settings.devices')} onPress={openDevices} colors={colors} />
        )}
        <Row label={t('settings.clear_data_row')} onPress={onClearData} colors={colors} />
        {appMode === 'online' && (
          <Row
            label={t('settings.delete_account')}
            onPress={onDeleteAccountStep1}
            colors={colors}
            danger
          />
        )}
        <Row
          label={t('settings.lock')}
          onPress={() => {
            lock();
            navigation.reset({
              index: 0,
              routes: [{ name: appMode === 'standalone' ? 'StandaloneUnlock' : 'Unlock' }],
            });
          }}
          colors={colors}
        />
        {appMode === 'online' && (
          <Row
            label={t('settings.logout')}
            onPress={() => {
              Alert.alert(t('settings.logout'), t('settings.logout_confirm'), [
                { text: t('common.cancel'), style: 'cancel' },
                {
                  text: t('settings.logout'),
                  style: 'destructive',
                  onPress: () => {
                    void logout().finally(() => {
                      navigation.reset({ index: 0, routes: [{ name: 'Unlock' }] });
                    });
                  },
                },
              ]);
            }}
            colors={colors}
            danger
          />
        )}
      </Section>

      <Section title={t('settings.about_section')} colors={colors}>
        <Row label={t('settings.version')} detail={APP_VERSION} colors={colors} />
        <Row
          label={t('settings.encryption')}
          detail={t('settings.encryption_value')}
          colors={colors}
        />
        <Row label={t('settings.client')} detail={t('settings.client_value')} colors={colors} />
        <Row
          label={t('settings.mode_label')}
          detail={
            appMode === 'standalone'
              ? t('settings.mode_detail_standalone')
              : t('settings.mode_detail_online')
          }
          colors={colors}
        />
        {/* 更新检查（仅联机模式可用） */}
        <TouchableOpacity
          style={styles.row}
          onPress={() => void onCheckUpdate()}
          disabled={updateChecking || appMode === 'standalone'}
        >
          <Text style={styles.rowLabel}>
            {updateChecking ? t('settings.update_checking') : t('settings.update_check')}
          </Text>
          {appMode === 'standalone' ? (
            <Text style={styles.rowDetail}>{t('settings.update_unavailable_standalone')}</Text>
          ) : updateResult?.status === 'ok' && updateResult.manifest ? (
            <Text style={styles.rowDetail}>
              {t('settings.update_latest_short', { version: updateResult.manifest.latest.version })}
            </Text>
          ) : (
            <Text style={styles.rowDetail}>›</Text>
          )}
        </TouchableOpacity>
      </Section>

      {/* 设备管理 Modal（联机模式） */}
      <Modal visible={showDevices} animationType="slide" transparent={false}>
        <View style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>{t('settings.devices')}</Text>
            <TouchableOpacity onPress={() => setShowDevices(false)}>
              <Icon name="close" size={18} color={colors.muted} />
            </TouchableOpacity>
          </View>
          {devicesLoading ? (
            <View style={{ padding: spacing(24), alignItems: 'center' }}>
              <ActivityIndicator color={colors.mint600} />
            </View>
          ) : (
            <ScrollView>
              {devices.length === 0 && (
                <Text style={[styles.modalHint, { textAlign: 'center', marginTop: 24 }]}>
                  {t('settings.devices_empty')}
                </Text>
              )}
              {devices.map((d) => (
                <View key={d.id} style={styles.deviceRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.deviceName}>
                      {d.name}
                      {d.isCurrent ? `（${t('settings.device_current')}）` : ''}
                    </Text>
                    <Text style={styles.deviceMeta}>
                      {d.platform} · {formatDateTimeStamp(d.lastActiveAt)}
                    </Text>
                  </View>
                  {!d.isCurrent && (
                    <TouchableOpacity style={styles.kickBtn} onPress={() => kickDevice(d)}>
                      <Text style={styles.kickBtnText}>{t('settings.device_kick')}</Text>
                    </TouchableOpacity>
                  )}
                </View>
              ))}
              {devices.some((d) => !d.isCurrent && d.hasRefreshToken) && (
                <TouchableOpacity
                  style={[styles.kickBtn, { alignSelf: 'center', marginTop: 12 }]}
                  onPress={revokeOtherDevices}
                >
                  <Text style={styles.kickBtnText}>{t('settings.devices_kick_all')}</Text>
                </TouchableOpacity>
              )}
            </ScrollView>
          )}
        </View>
      </Modal>

      {/* 导入 Modal */}
      <Modal visible={showImport} animationType="slide" transparent={false}>
        <View style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>{t('settings.import_title')}</Text>
            <TouchableOpacity onPress={() => setShowImport(false)}>
              <Icon name="close" size={18} color={colors.muted} />
            </TouchableOpacity>
          </View>
          <Text style={styles.modalHint}>{t('settings.import_hint')}</Text>
          <FTextInput
            style={styles.modalInput}
            multiline
            textAlignVertical="top"
            placeholder='{"version":"2.0.0","notes":[...]...'
            value={importJson}
            onChangeText={setImportJson}
            placeholderTextColor={colors.muted}
          />
          <TouchableOpacity
            style={[styles.modalButton, busy && { opacity: 0.5 }]}
            disabled={busy}
            onPress={onImportConfirm}
          >
            {busy ? (
              <ActivityIndicator color="white" />
            ) : (
              <Text style={styles.modalButtonText}>{t('settings.import_confirm')}</Text>
            )}
          </TouchableOpacity>
        </View>
      </Modal>

      {/* 模式切换 Modal */}
      <Modal visible={showSwitchMode} animationType="slide" transparent={false}>
        <View style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>{t('settings.switch_title')}</Text>
            <TouchableOpacity onPress={() => setShowSwitchMode(false)}>
              <Icon name="close" size={18} color={colors.muted} />
            </TouchableOpacity>
          </View>
          <Text style={styles.modalHint}>
            {t('settings.switch_current')}
            {'：'}
            {appMode === 'standalone'
              ? t('settings.switch_mode_short_standalone')
              : t('settings.switch_mode_short_online')}
            {'\n'}
            {t('settings.switch_target')}
            {'：'}
            {switchTarget === 'standalone'
              ? t('settings.mode_detail_standalone')
              : t('settings.mode_detail_online')}
            {'\n\n'}
            {t('settings.switch_migrate_hint')}
          </Text>
          <View style={styles.switchModeRow}>
            <TouchableOpacity
              style={[
                styles.switchModeChip,
                switchTarget === 'standalone' && {
                  backgroundColor: colors.mint600,
                  borderColor: colors.mint600,
                },
              ]}
              onPress={() => setSwitchTarget('standalone')}
            >
              <Text
                style={[
                  styles.switchModeChipText,
                  switchTarget === 'standalone' && { color: colors.onAccent },
                ]}
              >
                <Icon name="device" size={16} color={colors.muted} />{' '}
                {t('settings.switch_mode_short_standalone')}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.switchModeChip,
                switchTarget === 'online' && {
                  backgroundColor: colors.mint600,
                  borderColor: colors.mint600,
                },
              ]}
              onPress={() => setSwitchTarget('online')}
            >
              <Text
                style={[
                  styles.switchModeChipText,
                  switchTarget === 'online' && { color: colors.onAccent },
                ]}
              >
                <Icon name="language" size={16} color={colors.muted} />{' '}
                {t('settings.switch_mode_short_online')}
              </Text>
            </TouchableOpacity>
          </View>
          {switchTarget === 'online' && (
            <FTextInput
              style={styles.modalInput}
              placeholder={t('settings.switch_server_placeholder')}
              value={switchServerUrl}
              onChangeText={setSwitchServerUrl}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              placeholderTextColor={colors.muted}
            />
          )}
          <TouchableOpacity
            style={[styles.modalButton, busy && { opacity: 0.5 }]}
            disabled={busy}
            onPress={onSwitchModeConfirm}
          >
            {busy ? (
              <ActivityIndicator color="white" />
            ) : (
              <Text style={styles.modalButtonText}>{t('settings.switch_migrate_btn')}</Text>
            )}
          </TouchableOpacity>
        </View>
      </Modal>

      {/* 修改主密码 Modal */}
      <Modal visible={showChangePassword} animationType="slide" transparent={false}>
        <View style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>{t('settings.change_password')}</Text>
            <TouchableOpacity onPress={() => setShowChangePassword(false)}>
              <Icon name="close" size={18} color={colors.muted} />
            </TouchableOpacity>
          </View>
          <Text style={styles.modalHint}>
            {appMode === 'online'
              ? t('settings.change_password_hint_online')
              : t('settings.change_password_hint_standalone')}
          </Text>
          <FTextInput
            style={styles.pwInput}
            placeholder={t('settings.change_pw_current_placeholder')}
            secureTextEntry
            value={pwCurrent}
            onChangeText={setPwCurrent}
            placeholderTextColor={colors.muted}
          />
          <FTextInput
            style={styles.pwInput}
            placeholder={t('settings.change_pw_new_placeholder')}
            secureTextEntry
            value={pwNew}
            onChangeText={setPwNew}
            placeholderTextColor={colors.muted}
          />
          <FTextInput
            style={styles.pwInput}
            placeholder={t('settings.change_pw_confirm_placeholder')}
            secureTextEntry
            value={pwConfirm}
            onChangeText={setPwConfirm}
            placeholderTextColor={colors.muted}
          />
          <TouchableOpacity
            style={[styles.modalButton, pwBusy && { opacity: 0.5 }]}
            disabled={pwBusy}
            onPress={onChangePasswordSubmit}
          >
            {pwBusy ? (
              <ActivityIndicator color="white" />
            ) : (
              <Text style={styles.modalButtonText}>{t('settings.change_pw_btn')}</Text>
            )}
          </TouchableOpacity>
        </View>
      </Modal>

      {/* 2FA 设置 Modal */}
      <Modal visible={show2fa && !totpEnabled} animationType="slide" transparent={false}>
        <View style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>{t('settings.totp_setup_title')}</Text>
            <TouchableOpacity
              onPress={() => {
                setShow2fa(false);
                setTotpSecret('');
                setTotpCode('');
              }}
            >
              <Icon name="close" size={18} color={colors.muted} />
            </TouchableOpacity>
          </View>
          <Text style={styles.modalHint}>{t('settings.totp_setup_hint')}</Text>
          {totpSecret ? (
            <>
              <View
                style={{
                  padding: spacing(16),
                  backgroundColor: colors.card,
                  borderRadius: 8,
                  marginVertical: spacing(12),
                }}
              >
                <Text
                  style={{
                    fontFamily: 'monospace',
                    fontSize: 14,
                    color: colors.fg,
                    textAlign: 'center',
                    letterSpacing: 2,
                  }}
                >
                  {totpSecret}
                </Text>
              </View>
              <Text style={[styles.modalHint, { marginBottom: 4 }]}>
                {t('settings.totp_manual_hint')}
              </Text>
              <FTextInput
                style={styles.pwInput}
                placeholder={t('settings.totp_code_placeholder')}
                keyboardType="number-pad"
                maxLength={6}
                value={totpCode}
                onChangeText={setTotpCode}
                placeholderTextColor={colors.muted}
              />
              <TouchableOpacity
                style={[styles.modalButton, totpCode.length !== 6 && { opacity: 0.5 }]}
                onPress={onEnable2fa}
                disabled={totpBusy || totpCode.length !== 6}
              >
                {totpBusy ? (
                  <ActivityIndicator color="white" />
                ) : (
                  <Text style={styles.modalButtonText}>{t('settings.totp_enable_btn')}</Text>
                )}
              </TouchableOpacity>
            </>
          ) : (
            <ActivityIndicator style={{ marginTop: spacing(24) }} />
          )}
        </View>
      </Modal>

      {/* 关闭两步验证 Modal（输入当前 6 位验证码） */}
      <Modal visible={showDisable2fa} animationType="slide" transparent={false}>
        <View style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>{t('settings.totp_disable_title')}</Text>
            <TouchableOpacity
              onPress={() => {
                if (!disableBusy) {
                  setShowDisable2fa(false);
                  setDisableCode('');
                }
              }}
            >
              <Icon name="close" size={18} color={colors.muted} />
            </TouchableOpacity>
          </View>
          <Text style={styles.modalHint}>{t('settings.totp_disable_detail')}</Text>
          <FTextInput
            style={styles.pwInput}
            placeholder={t('settings.totp_code_placeholder')}
            keyboardType="number-pad"
            maxLength={6}
            value={disableCode}
            onChangeText={setDisableCode}
            placeholderTextColor={colors.muted}
          />
          <TouchableOpacity
            style={[styles.modalButton, disableCode.length !== 6 && { opacity: 0.5 }]}
            onPress={() => void onDisable2fa()}
            disabled={disableBusy || disableCode.length !== 6}
          >
            {disableBusy ? (
              <ActivityIndicator color="white" />
            ) : (
              <Text style={styles.modalButtonText}>{t('settings.totp_disable_btn')}</Text>
            )}
          </TouchableOpacity>
        </View>
      </Modal>

      {/* 服务端诊断查看 / 清除 Modal */}
      <Modal visible={showDiagnostics} animationType="slide" transparent={false}>
        <View style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>{t('settings.diagnostics_view')}</Text>
            <TouchableOpacity onPress={() => setShowDiagnostics(false)}>
              <Icon name="close" size={18} color={colors.muted} />
            </TouchableOpacity>
          </View>
          <Text style={styles.modalHint}>{t('settings.diagnostics_view_hint')}</Text>
          {diagLoading ? (
            <View style={{ padding: spacing(24), alignItems: 'center' }}>
              <ActivityIndicator color={colors.mint600} />
            </View>
          ) : (
            <ScrollView style={{ flex: 1 }}>
              {diagEvents.length === 0 ? (
                <Text style={[styles.modalHint, { textAlign: 'center', marginTop: 24 }]}>
                  {t('settings.diagnostics_empty')}
                </Text>
              ) : (
                diagEvents.map((e) => {
                  const diagText = e.message; // error-text-scope: payload
                  return (
                    <View key={e.id} style={styles.diagRow}>
                      <Text style={styles.diagMeta}>
                        {e.kind} · {e.client_version} · {formatDateTimeStamp(e.created_at)}
                      </Text>
                      <Text style={styles.diagMessage}>{diagText}</Text>
                      {e.stack ? (
                        <Text style={styles.diagStack} numberOfLines={4}>
                          {e.stack}
                        </Text>
                      ) : null}
                    </View>
                  );
                })
              )}
            </ScrollView>
          )}
          {diagEvents.length > 0 ? (
            <TouchableOpacity
              style={[styles.modalButton, diagClearing && { opacity: 0.5 }]}
              disabled={diagClearing}
              onPress={onClearDiagnostics}
            >
              {diagClearing ? (
                <ActivityIndicator color="white" />
              ) : (
                <Text style={styles.modalButtonText}>{t('settings.diagnostics_clear_btn')}</Text>
              )}
            </TouchableOpacity>
          ) : null}
        </View>
      </Modal>
    </ScrollView>
  );
}

function Section({
  title,
  children,
  colors,
}: {
  title: string;
  children: React.ReactNode;
  colors: ReturnType<typeof useColors>;
}) {
  const styles = makeStyles(colors);
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{title}</Text>
      <View style={styles.card}>{children}</View>
    </View>
  );
}

function Row({
  label,
  detail,
  onPress,
  colors,
  danger,
}: {
  label: string;
  detail?: string;
  onPress?: () => void;
  colors: ReturnType<typeof useColors>;
  danger?: boolean;
}) {
  const styles = makeStyles(colors);
  return (
    <TouchableOpacity style={styles.row} onPress={onPress} disabled={!onPress}>
      <Text style={[styles.rowLabel, danger && { color: colors.danger }]}>{label}</Text>
      {detail && <Text style={styles.rowDetail}>{detail}</Text>}
    </TouchableOpacity>
  );
}

// 根据当前颜色生成样式；仅在 isDark 变化时重新创建
function makeStyles(c: ReturnType<typeof useColors>) {
  return createSheet({
    container: { flex: 1, backgroundColor: 'transparent' },
    section: { padding: 16 },
    sectionTitle: {
      fontSize: 12,
      fontWeight: '600',
      color: c.muted,
      marginBottom: 8,
      textTransform: 'uppercase',
    },
    card: {
      backgroundColor: c.card,
      borderRadius: 8,
      borderColor: c.border,
      borderWidth: 1,
    },
    switchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      // 与 row / modeRow 同一套内边距与分隔线：此前只有上下内边距，
      // 开关行比同页其它行更贴边，卡片里出现两种边距
      paddingHorizontal: 14,
      paddingVertical: 12,
      borderTopColor: c.border,
      borderTopWidth: 1,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: 14,
      borderBottomColor: c.border,
      borderBottomWidth: 1,
    },
    rowLabel: { fontSize: 15, color: c.fg },
    rowDetail: { fontSize: 13, color: c.muted },
    // 分组小标题：和 chips 同一个行容器（modeRow 是 flex-wrap），占满整行后
    // chips 自动换到下一行，不必再单独排版一套「标题 + 行」的间距
    groupLabel: { fontSize: 12, color: c.muted, width: '100%' },
    modeRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
      padding: 14,
      borderTopColor: c.border,
      borderTopWidth: 1,
    },
    modeChip: {
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.bg,
    },
    modeChipText: { fontSize: 13, color: c.fg },
    // 主题选择网格（2 列）
    themeGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
      padding: 14,
    },
    themeChip: {
      width: '47%',
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 12,
      paddingVertical: 12,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.bg,
      gap: 8,
    },
    themeSwatch: {
      flexDirection: 'row',
      gap: 4,
      marginBottom: 6,
    },
    themeHalf: {
      flex: 1,
      height: 34,
      borderRadius: 6,
      borderWidth: 1,
      padding: 4,
      gap: 3,
    },
    themeBar: {
      height: 4,
      borderRadius: 2,
      width: '100%',
    },
    themeChipText: { fontSize: 13, color: c.fg, flexShrink: 1 },
    modeHint: {
      fontSize: 12,
      color: c.muted,
      padding: 14,
      lineHeight: 18,
    },
    modalContainer: {
      flex: 1,
      backgroundColor: c.bg,
      padding: 16,
    },
    modalHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingVertical: 12,
      marginBottom: 16,
    },
    modalTitle: {
      fontSize: 18,
      fontWeight: '700',
      color: c.fg,
    },
    modalHint: {
      fontSize: 13,
      color: c.muted,
      lineHeight: 20,
      marginBottom: 12,
    },
    deviceRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 12,
      paddingHorizontal: 16,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
      gap: 12,
    },
    deviceName: {
      fontSize: 15,
      color: c.fg,
      fontWeight: '500',
    },
    deviceMeta: {
      fontSize: 12,
      color: c.muted,
      marginTop: 2,
    },
    kickBtn: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 8,
      backgroundColor: c.danger,
    },
    kickBtnText: {
      color: c.onAccent,
      fontSize: 13,
    },
    modalInput: {
      flex: 1,
      backgroundColor: c.card,
      borderColor: c.border,
      borderWidth: 1,
      borderRadius: 8,
      padding: 12,
      fontSize: 14,
      color: c.fg,
      marginBottom: 16,
      minHeight: 120,
    },
    modalButton: {
      backgroundColor: c.mint600,
      borderRadius: 8,
      padding: 16,
      alignItems: 'center',
    },
    modalButtonText: {
      color: c.onAccent,
      fontSize: 15,
      fontWeight: '600',
    },
    switchModeRow: {
      flexDirection: 'row',
      gap: 12,
      marginBottom: 16,
    },
    switchModeChip: {
      flex: 1,
      paddingVertical: 14,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.card,
      alignItems: 'center',
    },
    switchModeChipText: {
      fontSize: 14,
      fontWeight: '600',
      color: c.fg,
    },
    pwInput: {
      backgroundColor: c.card,
      borderColor: c.border,
      borderWidth: 1,
      borderRadius: 8,
      padding: 14,
      fontSize: 15,
      color: c.fg,
      marginBottom: 12,
    },
    diagRow: {
      paddingVertical: 10,
      borderBottomColor: c.border,
      borderBottomWidth: 1,
      gap: 4,
    },
    diagMeta: { fontSize: 11, color: c.muted },
    diagMessage: { fontSize: 13, color: c.fg },
    diagStack: { fontSize: 11, color: c.muted },
  });
}
