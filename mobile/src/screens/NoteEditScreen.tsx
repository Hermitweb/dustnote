/**
 * 笔记编辑：标题 + Markdown 内容 + 自动保存
 *
 * 加载时解密展示，保存时加密提交；解密失败的笔记禁止自动保存，避免覆盖原始密文。
 *
 * v2.0.0 双模式架构：通过 createRepository 工厂按模式分流（standalone / online）
 * 不再直接调用 api，避免单机模式下因无服务端而崩溃
 *
 * 注：DataRepository 接口未提供 getNote(id)，loadAll 后 find 是临时方案；
 * 后续可在接口补 getNote(id)，或联机模式直接 GET /notes/:id
 */

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  View,
  TouchableOpacity,
  StyleSheet,
  Alert,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  Share,
  Modal,
  ActivityIndicator,
  FlatList,
} from 'react-native';
import { createSheet, useSpacing } from '../lib/typography';
import { Text } from '../components/Text';
import { FTextInput } from '../components/FTextInput';
import { useRoute, useNavigation, RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useTranslation } from 'react-i18next';
import { errorText } from '../lib/error-text';
import type { RootStackParamList } from '../App';
import {
  decryptString,
  encryptString,
  PRESET_TEMPLATES,
  noteAad,
  type Ciphertext,
  type NoteRow,
  type NoteVersionMeta,
  type Folder,
  type Template,
  formatDateTimeStamp,
} from '@dustnote/shared';
import { useAuthStore } from '../state/auth';
import { buildClientHeaders } from '../api';

import { useModeStore } from '../lib/mode-store';
import { createRepository } from '../lib/repository';
import { MarkdownView } from '../components/MarkdownView';
import { enqueueOffline, flushOfflineQueue, isNetworkError } from '../lib/offline-queue';
import { parseEnvelope } from '../lib/envelope';
import {
  loadTemplates,
  resolveTemplateContent,
  createCustomTemplate,
  updateCustomTemplate,
  deleteCustomTemplate,
} from '../lib/templates';
import { createShareUrl, type CreateShareOptions } from '../lib/share';
import { ShareOptionsModal } from '../components/ShareOptionsModal';
import { useColors } from '../theme';
import { SlashCommandMenu } from '../components/SlashCommandMenu';
import { filterSlashCommands, resolveSlashCommand } from '../lib/slash-commands';
import { toMergeable, type ConflictContext, type NoteMetadata } from '@dustnote/client-core';
import { startVoice, stopVoice } from '../lib/voice';
import { Icon } from '../components/Icon';
import { IconOrText } from '../components/Icon';
import { COMPACT_LIST_PERF } from '../lib/list-perf';
import { clientStateSync, getOwnDeviceId, useClientState } from '../lib/client-state-sync';

interface NoteEnvelope {
  v: number;
  payload: Ciphertext;
}

export function NoteEditScreen() {
  const route = useRoute<RouteProp<RootStackParamList, 'NoteEdit'>>();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const colors = useColors();
  const spacing = useSpacing();
  const { t } = useTranslation();
  const masterKey = useAuthStore((s) => s.masterKey);
  const mode = useModeStore((s) => s.mode);
  const { noteId } = route.params;
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  // 语音听写状态
  const [listening, setListening] = useState(false);
  // 听写中卸载页面:结束识别会话,防全局回调指向已卸载组件(审计 M3)
  useEffect(
    () => () => {
      void stopVoice();
    },
    []
  );
  const [voiceText, setVoiceText] = useState('');
  const [note, setNote] = useState<NoteRow | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** 解密是否失败；失败时禁止自动保存，避免覆盖原始密文 */
  const [decryptFailed, setDecryptFailed] = useState(false);
  // 模板选择 Modal
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  // 预设 + 联机自定义模板（M5：此前只用内置预设，web 创建的自定义模板不可见）
  const [templates, setTemplates] = useState<Template[]>(PRESET_TEMPLATES);
  // 自定义模板元数据编辑（创建 / 编辑）
  const [templateEditor, setTemplateEditor] = useState<{
    mode: 'create' | 'edit';
    id?: string;
    name: string;
    description: string;
    icon: string;
    includeContent: boolean;
  } | null>(null);
  const [templateBusy, setTemplateBusy] = useState(false);
  // 分享选项（密码 / 有效期）
  const [showShareOptions, setShowShareOptions] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  // 历史版本 Modal
  const [showHistory, setShowHistory] = useState(false);
  const [versions, setVersions] = useState<NoteVersionMeta[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  // 移动到文件夹 Modal
  const [showFolders, setShowFolders] = useState(false);
  const [folders, setFolders] = useState<Folder[]>([]);
  // 斜杠命令
  const [showSlash, setShowSlash] = useState(false);
  const [slashQuery, setSlashQuery] = useState('');
  const slashCommands = useMemo(() => filterSlashCommands(slashQuery), [slashQuery]);
  const [foldersLoading, setFoldersLoading] = useState(false);
  // Markdown 预览（v2.4.4）。默认进预览：从列表点开笔记是「看」的场景，
  // 改字必须显式点「编辑」；新建笔记走 startInEdit 直接进编辑。
  const [preview, setPreview] = useState(!route.params.startInEdit);
  // 离线入队标记（保存失败且网络不可用）
  const [offlineQueued, setOfflineQueued] = useState(false);
  // 跨端操作状态（服务端 /client-state）：打开/编辑笔记双向同步
  const clientState = useClientState();
  useEffect(() => {
    clientStateSync.setState({
      openNoteId: noteId,
      editingNoteId: preview ? null : noteId,
      editing: !preview,
    });
  }, [noteId, preview]);
  // 离开编辑页 → 标记未打开（注意：只在卸载时执行，不随 preview 切换触发）
  useEffect(
    () => () => {
      clientStateSync.setState({ openNoteId: null, editingNoteId: null, editing: false });
    },
    []
  );
  // 远端操作状态：其他端（或服务端管理台）切换编辑/预览 → 同步本端模式
  useEffect(() => {
    if (clientState.updatedBy === getOwnDeviceId()) return;
    if (clientState.state.openNoteId !== noteId) return;
    if (typeof clientState.state.editing !== 'boolean') return;
    const wantPreview = !clientState.state.editing;
    setPreview((prev) => (prev === wantPreview ? prev : wantPreview));
  }, [clientState, noteId]);
  // 反向链接：引用当前笔记标题的其他笔记（预览模式底部展示）
  const [backlinks, setBacklinks] = useState<{ id: string; title: string }[]>([]);

  // 最近一次成功同步的明文（作为 409 三方合并的 base）；加载/保存成功后更新
  const basePlainRef = useRef<{ title: string; content: string; tags: string[] } | null>(null);

  // 创建 Repository（按当前模式分流）
  const repo = useMemo(
    () =>
      createRepository({
        mode: mode ?? 'online',
        serverUrl: null,
        accessToken: null,
        deviceId: null,
      }),
    [mode]
  );

  useEffect(() => {
    void (async () => {
      try {
        const snapshot = await repo.loadAll();
        const n = snapshot.notes.find((x) => x.id === noteId);
        if (!n) {
          setLoadError(t('editor.note_not_found'));
          return;
        }
        setNote(n);
        if (masterKey) {
          try {
            const env = parseEnvelope(n.ciphertext);
            // 新密文（AAD 绑定）需传 noteId||userId（§2.2）
            const aad = noteAad(noteId, useAuthStore.getState().userId ?? '');
            const json = await decryptString(
              masterKey,
              env.payload,
              env.payload.a === 1 ? aad : undefined
            );
            const pt = JSON.parse(json) as { title: string; content: string; tags?: string[] };
            setTitle(pt.title);
            setContent(pt.content);
            setTags(Array.isArray(pt.tags) ? pt.tags : []);
            setDecryptFailed(false);
            // 记录 base 明文（三方合并的公共祖先）
            basePlainRef.current = {
              title: pt.title,
              content: pt.content,
              tags: Array.isArray(pt.tags) ? pt.tags : [],
            };
            // 反向链接：解密全部笔记一次，找出引用了本标题的（与 web/小程序语义一致）
            const userId = useAuthStore.getState().userId ?? '';
            const bl: { id: string; title: string }[] = [];
            for (const other of snapshot.notes) {
              if (other.id === noteId || other.deletedAt) continue;
              try {
                const oEnv = parseEnvelope(other.ciphertext);
                const oPt = await decryptString(
                  masterKey,
                  oEnv.payload,
                  oEnv.payload.a === 1 ? noteAad(other.id, userId) : undefined
                );
                const otherPlain = JSON.parse(oPt) as { title: string; content: string };
                if (
                  otherPlain.content.includes(`[[${pt.title}]]`) ||
                  otherPlain.content.includes(`[[${pt.title}|`)
                ) {
                  bl.push({ id: other.id, title: otherPlain.title });
                }
              } catch {
                // 单条解密失败（密钥轮换等）不阻塞反向链接构建
              }
            }
            setBacklinks(bl);
          } catch {
            setTitle(t('editor.decrypt_failed_title'));
            setContent('');
            setTags([]);
            setDecryptFailed(true);
          }
        }
      } catch (err) {
        setLoadError(errorText(err));
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteId, masterKey]);

  // ========== wikilink 跳转与反向链接（预览模式） ==========

  /** [[标题]] 点击：解密全库建标题索引 -> 命中则替换当前编辑页栈导航到目标笔记 */
  const onWikilink = useCallback(
    async (targetTitle: string) => {
      if (!masterKey) {
        Alert.alert(t('common.hint'), t('editor.decrypt_failed'));
        return;
      }
      try {
        const snapshot = await repo.loadAll();
        const userId = useAuthStore.getState().userId ?? '';
        for (const other of snapshot.notes) {
          if (other.deletedAt) continue;
          try {
            const oEnv = parseEnvelope(other.ciphertext);
            const oPt = await decryptString(
              masterKey,
              oEnv.payload,
              oEnv.payload.a === 1 ? noteAad(other.id, userId) : undefined
            );
            const plain = JSON.parse(oPt) as { title: string };
            if (plain.title === targetTitle) {
              if (other.id === noteId) {
                Alert.alert(t('common.hint'), t('editor.current_note'));
                return;
              }
              // replace 而非 push：跳转链路可回退，避免无限堆栈
              navigation.replace('NoteEdit', { noteId: other.id });
              return;
            }
          } catch {
            // 单条解密失败跳过
          }
        }
        Alert.alert(t('common.hint'), t('editor.wikilink_not_found', { title: targetTitle }));
      } catch {
        Alert.alert(t('common.hint'), t('editor.jump_failed'));
      }
    },
    [masterKey, repo, noteId, navigation, t]
  );

  const onBacklinkTap = useCallback(
    (targetId: string) => {
      navigation.replace('NoteEdit', { noteId: targetId });
    },
    [navigation]
  );

  const save = useCallback(async () => {
    if (!masterKey || !note) return;
    // 解密失败的笔记禁止自动保存，避免覆盖原始密文
    if (decryptFailed) return;
    setSaving(true);
    try {
      const json = JSON.stringify({ title, content, tags });
      const payload = await encryptString(masterKey, json, 1);
      const env: NoteEnvelope = { v: 1, payload };
      const nextVersion = await repo.updateNote(noteId, {
        ciphertext: JSON.stringify(env),
        keyVersion: 1,
        isPinned: !!note.isPinned,
        isFavorite: !!note.isFavorite,
        version: note.version,
      });
      setNote({ ...note, version: nextVersion });
      setOfflineQueued(false);
      // 保存成功：更新 base 明文（本次编辑成为新的公共祖先）
      basePlainRef.current = { title, content, tags };
      // 网络恢复：顺手重放离线队列中的未同步修改
      if (mode === 'online') void flushOfflineQueue();
    } catch (err) {
      // 409 自愈:服务端 409 响应带 current(密文+版本)。基线未变(仅版本落后)
      // 则用最新版本重放本地内容;真冲突才提示(修 1.5s 循环弹窗+版本卡死)
      const apiErr = err as {
        err?: { status?: number; data?: { current?: { version?: number; ciphertext?: string } } };
      };
      const curRow = apiErr?.err?.data?.current;
      const curCipher = curRow?.ciphertext;
      const curVersion = curRow?.version;
      if (mode === 'online' && apiErr?.err?.status === 409 && typeof curCipher === 'string') {
        try {
          const oEnv = JSON.parse(curCipher) as NoteEnvelope;
          const aadUserId = useAuthStore.getState().userId ?? '';
          const oJson = await decryptString(
            masterKey as Uint8Array,
            oEnv.payload,
            oEnv.payload.a === 1 ? noteAad(noteId, aadUserId) : undefined
          );
          const oPt = JSON.parse(oJson) as { title: string; content: string; tags?: string[] };
          const base = basePlainRef.current;
          const serverUnchanged =
            !!base &&
            oPt.title === base.title &&
            oPt.content === base.content &&
            JSON.stringify(oPt.tags ?? []) === JSON.stringify(base.tags ?? []);
          if (serverUnchanged && typeof curVersion === 'number') {
            const json = JSON.stringify({ title, content, tags });
            const payload = await encryptString(masterKey, json, 1);
            const env: NoteEnvelope = { v: 1, payload };
            const nextVersion = await repo.updateNote(noteId, {
              ciphertext: JSON.stringify(env),
              keyVersion: 1,
              isPinned: !!note.isPinned,
              isFavorite: !!note.isFavorite,
              version: curVersion,
            });
            setNote({ ...note, version: nextVersion });
            basePlainRef.current = { title, content, tags };
            setSaving(false);
            if (mode === 'online') void flushOfflineQueue();
            return;
          }
        } catch {
          /* 自愈失败按普通冲突处理 */
        }
        Alert.alert(t('editor.save_failed'), t('editor.version_conflict'));
        setSaving(false);
        return;
      }
      // 联机模式网络不可用：入队待同步，不再直接弹错误（v2.4.4 离线队列简化版）
      if (mode === 'online' && isNetworkError(err)) {
        try {
          const json = JSON.stringify({ title, content, tags });
          const payload = await encryptString(masterKey, json, 1);
          const env: NoteEnvelope = { v: 1, payload };
          // 构造三方合并上下文：base = 最近一次成功同步的明文，local = 当前编辑
          const meta: NoteMetadata = {
            isPinned: !!note.isPinned,
            isFavorite: !!note.isFavorite,
            deletedAt: note.deletedAt ?? null,
            folderId: note.folderId ?? null,
            clientUpdatedAt: note.clientUpdatedAt,
          };
          const conflictCtx: ConflictContext | undefined = basePlainRef.current
            ? {
                noteId,
                baseVersion: note.version,
                base: toMergeable(noteId, basePlainRef.current, meta),
                local: toMergeable(noteId, { title, content, tags }, meta),
              }
            : undefined;
          await enqueueOffline(
            'PATCH',
            `/notes/${noteId}`,
            {
              ciphertext: JSON.stringify(env),
              keyVersion: 1,
              isPinned: !!note.isPinned,
              isFavorite: !!note.isFavorite,
              version: note.version,
              clientUpdatedAt: new Date().toISOString(),
            },
            { noteId, ...(conflictCtx ? { conflictCtx } : {}) }
          );
          setOfflineQueued(true);
        } catch (queueErr) {
          // 用入队本身的错误（队列已满/存储失败）,而不是外层那个网络错误——
          // 两者文案不同,拿错变量会把「队列已满」显示成「网络不可达」
          Alert.alert(t('editor.save_failed'), errorText(queueErr));
        }
      } else {
        Alert.alert(t('editor.save_failed'), errorText(err));
      }
    } finally {
      setSaving(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [masterKey, note, noteId, title, content, tags, decryptFailed, repo, mode]);

  // 用 ref 持有最新 save，从 useEffect deps 移除 save 本身。
  // 否则 save 依赖 note，save 成功后 setNote 改变 note → save 重建 → effect 重跑 →
  // 每 1.5s 永久循环（即使无输入），version 无限自增、AsyncStorage/网络风暴。
  const saveRef = useRef(save);
  saveRef.current = save;

  // dirty 守卫：与 base 明文（上次保存/加载）比对，无变化不触发保存——
  // 修复「打开笔记 1.5s 后必触发一次无变更 PATCH」（白白推进 version、
  // 在服务端产生多余历史快照）
  useEffect(() => {
    const timer = setTimeout(() => {
      const base = basePlainRef.current;
      if (!base) return;
      if (
        base.title === title &&
        base.content === content &&
        JSON.stringify(base.tags) === JSON.stringify(tags)
      ) {
        return;
      }
      void saveRef.current();
    }, 1500);
    return () => clearTimeout(timer);
  }, [title, content, tags]);

  // 仅在组件真正卸载（返回/切走）时 flush 防抖窗口内的未保存修改，
  // 通过 ref 拿到最新 save；空依赖保证不会在每次键入时触发。
  useEffect(() => {
    return () => {
      void saveRef.current();
    };
  }, []);

  const onDelete = () => {
    Alert.alert(t('common.confirm'), t('editor.confirm_delete'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: async () => {
          try {
            await repo.deleteNote(noteId);
            navigation.goBack();
          } catch (err) {
            Alert.alert(t('editor.delete_failed'), errorText(err));
          }
        },
      },
    ]);
  };

  // 收藏/置顶切换（PRD §2.3 主页分类：收藏；此前移动端无任何切换入口）
  const togglePin = useCallback(async () => {
    if (!note || saving) return;
    const next = !note.isPinned;
    try {
      const version = await repo.updateNote(noteId, {
        isPinned: next,
        isFavorite: note.isFavorite,
      });
      setNote({ ...note, isPinned: next, version });
    } catch (err) {
      Alert.alert(t('editor.operation_failed'), errorText(err));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note, noteId, saving, repo, t]);

  const toggleFavorite = useCallback(async () => {
    if (!note || saving) return;
    const next = !note.isFavorite;
    try {
      const version = await repo.updateNote(noteId, {
        isFavorite: next,
        isPinned: note.isPinned,
      });
      setNote({ ...note, isFavorite: next, version });
    } catch (err) {
      Alert.alert(t('editor.operation_failed'), errorText(err));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note, noteId, saving, repo, t]);

  const openShareOptions = useCallback(() => {
    if (!masterKey || !note) {
      Alert.alert(t('common.hint'), t('editor.share_unlock_required'));
      return;
    }
    // 联机模式才可分享（单机模式无服务端）
    if (mode !== 'online') {
      Alert.alert(t('common.hint'), t('editor.share_online_only'));
      return;
    }
    setShowShareOptions(true);
  }, [masterKey, note, mode, t]);

  const onShare = useCallback(
    async (opts: CreateShareOptions) => {
      if (!masterKey || !note) return;
      setShareBusy(true);
      try {
        const shareUrl = await createShareUrl(
          masterKey,
          noteId,
          { title: title || t('editor.untitled'), content, tags },
          opts
        );
        setShowShareOptions(false);
        await Share.share({ message: shareUrl, title: title || t('editor.share_title') });
      } catch (err) {
        Alert.alert(t('editor.share_failed'), errorText(err));
      } finally {
        setShareBusy(false);
      }
    },
    [masterKey, note, noteId, title, content, tags, t]
  );

  // ========== 模板选择（预设 + 联机自定义） ==========
  const onApplyTemplate = useCallback(
    (tpl: Template) => {
      Alert.alert(t('common.hint'), t('templates.apply_confirm'), [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.confirm'),
          onPress: () => {
            void (async () => {
              try {
                // 自定义模板是 E2EE 密文，需先解密；预设直接取明文
                const filled = await resolveTemplateContent(tpl, masterKey);
                setContent(filled);
                // 标题为空时用模板名填充
                if (!title.trim()) setTitle(tpl.name);
                setShowTemplates(false);
                Alert.alert(t('templates.applied'));
              } catch (err) {
                Alert.alert(t('templates.apply_failed'), errorText(err));
              }
            })();
          },
        },
      ]);
    },
    [t, title, masterKey]
  );

  /** 打开模板弹窗时刷新列表（联机模式拉取用户自定义模板） */
  const openTemplatePicker = useCallback(() => {
    setShowTemplates(true);
    void loadTemplates()
      .then(setTemplates)
      .catch(() => undefined);
  }, []);

  const openCreateTemplate = useCallback(() => {
    if (mode !== 'online') {
      Alert.alert(t('common.hint'), t('templates.standalone_hint'));
      return;
    }
    setTemplateEditor({
      mode: 'create',
      name: title.trim() || t('editor.untitled'),
      description: '',
      icon: 'note',
      includeContent: true,
    });
  }, [mode, title, t]);

  const openEditTemplate = useCallback((tpl: Template) => {
    setTemplateEditor({
      mode: 'edit',
      id: tpl.id,
      name: tpl.name,
      description: tpl.description,
      icon: tpl.icon || 'note',
      includeContent: false,
    });
  }, []);

  const submitTemplateEditor = useCallback(async () => {
    if (!templateEditor || templateBusy) return;
    const name = templateEditor.name.trim();
    if (!name) return;
    if (!masterKey) {
      Alert.alert(t('common.hint'), t('common.not_unlocked'));
      return;
    }
    setTemplateBusy(true);
    try {
      const meta = {
        name,
        description: templateEditor.description.trim(),
        icon: templateEditor.icon.trim() || 'note',
      };
      if (templateEditor.mode === 'create') {
        await createCustomTemplate(masterKey, meta, content);
      } else if (templateEditor.id) {
        await updateCustomTemplate(
          templateEditor.id,
          meta,
          templateEditor.includeContent ? content : undefined,
          masterKey
        );
      }
      setTemplateEditor(null);
      setTemplates(await loadTemplates());
    } catch (err) {
      Alert.alert(t('templates.save_failed'), errorText(err));
    } finally {
      setTemplateBusy(false);
    }
  }, [templateEditor, templateBusy, masterKey, content, t]);

  const confirmDeleteTemplate = useCallback(
    (tpl: Template) => {
      Alert.alert(t('templates.delete_title'), t('templates.delete_confirm', { name: tpl.name }), [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.delete'),
          style: 'destructive',
          onPress: () => {
            void (async () => {
              try {
                await deleteCustomTemplate(tpl.id);
                setTemplates(await loadTemplates());
              } catch (err) {
                Alert.alert(t('templates.delete_failed'), errorText(err));
              }
            })();
          },
        },
      ]);
    },
    [t]
  );

  // ========== 历史版本（简化版：联机模式直接调 API） ==========
  const onLoadHistory = useCallback(async () => {
    if (mode !== 'online') {
      Alert.alert(t('common.hint'), t('templates.standalone_hint'));
      return;
    }
    setShowHistory(true);
    setHistoryLoading(true);
    try {
      const { resolveBaseUrl } = await import('../lib/mode-store');
      const baseUrl = resolveBaseUrl();
      const token = useAuthStore.getState().accessToken;
      const clientHeaders = await buildClientHeaders();
      const r = await fetch(`${baseUrl}/notes/${noteId}/versions`, {
        headers: { Authorization: `Bearer ${token}`, ...clientHeaders },
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = (await r.json()) as { versions: NoteVersionMeta[] };
      setVersions(data.versions ?? []);
    } catch (err) {
      Alert.alert(t('history.load_failed'), errorText(err));
      setShowHistory(false);
    } finally {
      setHistoryLoading(false);
    }
  }, [mode, noteId, t]);

  const onRestoreVersion = useCallback(
    async (versionId: string) => {
      Alert.alert(t('history.restore'), t('history.restore_confirm'), [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.confirm'),
          onPress: async () => {
            try {
              if (!masterKey) throw new Error('no masterKey');
              const { resolveBaseUrl } = await import('../lib/mode-store');
              const baseUrl = resolveBaseUrl();
              const token = useAuthStore.getState().accessToken;
              const ch = await buildClientHeaders();
              // 1. 拉取版本密文
              const r = await fetch(`${baseUrl}/notes/${noteId}/versions/${versionId}`, {
                headers: { Authorization: `Bearer ${token}`, ...ch },
              });
              if (!r.ok) throw new Error(`HTTP ${r.status}`);
              const data = (await r.json()) as { ciphertext: string };
              // 2. 解密预览（新密文 AAD 绑定需传 noteId||userId，§2.2）
              const env = parseEnvelope(data.ciphertext);
              const aad = noteAad(noteId, useAuthStore.getState().userId ?? '');
              const json = await decryptString(
                masterKey,
                env.payload,
                env.payload.a === 1 ? aad : undefined
              );
              const pt = JSON.parse(json) as { title: string; content: string };
              // 3. 调用服务端 restore（乐观锁：带当前 version）
              const restoreR = await fetch(
                `${baseUrl}/notes/${noteId}/versions/${versionId}/restore`,
                {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                    ...ch,
                  },
                  body: JSON.stringify({
                    version: note?.version ?? 1,
                    clientUpdatedAt: new Date().toISOString(),
                  }),
                }
              );
              if (!restoreR.ok) throw new Error(`HTTP ${restoreR.status}`);
              const restored = (await restoreR.json()) as { version: number };
              // 4. 更新本地 UI
              setTitle(pt.title);
              setContent(pt.content);
              if (note) setNote({ ...note, version: restored.version });
              setShowHistory(false);
              Alert.alert(t('history.restore_success'));
            } catch (err) {
              Alert.alert(t('history.restore_failed'), errorText(err));
            }
          },
        },
      ]);
    },
    [masterKey, noteId, note, t]
  );

  /** 预览指定历史版本：拉密文 -> 解密 -> 展示（只读，不覆盖编辑器） */
  const onPreviewVersion = useCallback(
    async (v: NoteVersionMeta) => {
      try {
        if (!masterKey) throw new Error('no masterKey');
        const { resolveBaseUrl } = await import('../lib/mode-store');
        const baseUrl = resolveBaseUrl();
        const token = useAuthStore.getState().accessToken;
        const r = await fetch(`${baseUrl}/notes/${noteId}/versions/${v.id}`, {
          headers: { Authorization: `Bearer ${token}`, ...(await buildClientHeaders()) },
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const data = (await r.json()) as { ciphertext: string };
        const env = parseEnvelope(data.ciphertext);
        const aad = noteAad(noteId, useAuthStore.getState().userId ?? '');
        const json = await decryptString(
          masterKey,
          env.payload,
          env.payload.a === 1 ? aad : undefined
        );
        const pt = JSON.parse(json) as { title: string; content: string };
        // 轻量预览：标题 + 前 600 字内容（移动端全屏预览页较重，恢复走独立按钮）
        const body = pt.content.length > 600 ? `${pt.content.slice(0, 600)}…` : pt.content;
        Alert.alert(pt.title || t('editor.untitled'), body, [
          { text: t('common.close') },
          {
            text: t('history.restore'),
            style: 'destructive',
            onPress: () => void onRestoreVersionRef.current?.(v.id),
          },
        ]);
      } catch (err) {
        Alert.alert(t('history.load_failed'), errorText(err));
      }
    },
    [masterKey, noteId, t]
  );

  // onRestoreVersion 是 useCallback,预览回调里引用最新版避免依赖循环
  const onRestoreVersionRef = useRef<((versionId: string) => Promise<void>) | null>(null);
  onRestoreVersionRef.current = onRestoreVersion;

  // ========== 移动到文件夹 ==========
  const onLoadFolders = useCallback(async () => {
    setShowFolders(true);
    setFoldersLoading(true);
    try {
      const snapshot = await repo.loadAll();
      setFolders(snapshot.folders ?? []);
    } catch (err) {
      Alert.alert(t('folders.move_failed'), errorText(err));
      setShowFolders(false);
    } finally {
      setFoldersLoading(false);
    }
  }, [repo, t]);

  const onMoveToFolder = useCallback(
    async (folderId: string | null) => {
      if (!note) return;
      try {
        await repo.moveNote(noteId, folderId);
        // 更新本地 note 状态（version 由后端/local-repo 递增）
        setNote({ ...note, folderId, version: note.version + 1 });
        setShowFolders(false);
        const folderName =
          folderId === null
            ? t('folders.move_none')
            : (folders.find((f) => f.id === folderId)?.name ?? '');
        Alert.alert(t('folders.move_success'), folderName);
      } catch (err) {
        Alert.alert(t('folders.move_failed'), errorText(err));
      }
    },
    [note, noteId, repo, folders, t]
  );

  const styles = makeStyles(colors);

  if (loadError) {
    return (
      <View style={styles.center}>
        <Text style={{ color: colors.fg }}>{loadError}</Text>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={styles.container}
    >
      <View style={styles.toolbar}>
        {/* 返回走原生导航头箭头；离开时 unmount flush 兜底未保存修改 */}
        {/* 状态词本身已表意（保存中 / 已保存 / 解密失败 / 已离线），色彩只负责"要紧的那两种跳出来" */}
        <Text
          style={[
            styles.toolbarStatus,
            decryptFailed
              ? { color: colors.danger }
              : offlineQueued
                ? { color: colors.warn }
                : null,
          ]}
        >
          {offlineQueued
            ? t('editor.offline_queued')
            : decryptFailed
              ? t('editor.status_decrypt_failed')
              : saving
                ? t('editor.status_saving')
                : t('editor.status_saved')}
        </Text>
        <View style={{ flexDirection: 'row' }}>
          {/* 预览 / 编辑切换（v2.4.4 Markdown 预览） */}
          {!decryptFailed && (
            <TouchableOpacity onPress={() => setPreview((v) => !v)} disabled={saving}>
              <Text style={styles.toolbarBtn}>
                {preview ? t('editor.edit') : t('editor.preview')}
              </Text>
            </TouchableOpacity>
          )}
          {/* 模板选择（预设 + 联机自定义） */}
          {!decryptFailed && (
            <TouchableOpacity onPress={openTemplatePicker} disabled={saving}>
              <Text style={styles.toolbarBtn}>{t('editor.templates')}</Text>
            </TouchableOpacity>
          )}
          {/* 语音听写(点按开始/停止,识别结果实时追加到正文;onFinal 后由
              dirty 守卫的 base 更新接管) */}
          {!decryptFailed && !preview && (
            <TouchableOpacity
              onPress={async () => {
                if (listening) {
                  await stopVoice();
                  return;
                }
                const ok = await startVoice({
                  onPartial: (text) => setVoiceText(text),
                  onFinal: (text) => {
                    if (text) setContent((c) => (c ? `${c}\n${text}` : text));
                    setVoiceText('');
                  },
                  onError: (m) => Alert.alert(t('editor.voice_error'), m),
                  onEnd: () => setListening(false),
                });
                if (ok) {
                  setListening(true);
                  setVoiceText('');
                } else {
                  Alert.alert(t('editor.voice_error'), t('editor.voice_unavailable'));
                }
              }}
              disabled={saving}
            >
              <Text style={styles.toolbarBtn}>
                {listening ? (voiceText ? voiceText.slice(-18) : '…') : '…'}
              </Text>
            </TouchableOpacity>
          )}
          {/* 收藏/置顶(高频,保留在工具栏) */}
          {!decryptFailed && (
            <TouchableOpacity onPress={() => void togglePin()} disabled={saving}>
              <Text style={[styles.toolbarBtn, note?.isPinned && { color: colors.mint600 }]}>
                <Icon name="pin" size={16} color={colors.muted} />
              </Text>
            </TouchableOpacity>
          )}
          {!decryptFailed && (
            <TouchableOpacity onPress={() => void toggleFavorite()} disabled={saving}>
              <Text style={[styles.toolbarBtn, note?.isFavorite && { color: colors.mint600 }]}>
                <Icon name="star" size={16} color={colors.muted} />
              </Text>
            </TouchableOpacity>
          )}
          {/* 低频操作(移动/历史/分享/删除)收进「…」更多菜单(小屏防拥挤) */}
          <TouchableOpacity onPress={() => setShowMoreMenu(true)}>
            <Text style={styles.toolbarBtn}>…</Text>
          </TouchableOpacity>
        </View>
      </View>

      <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled">
        {preview ? (
          // Markdown 预览（只读，v2.4.4）
          <>
            <MarkdownView
              title={title}
              content={content}
              colors={colors}
              onWikilink={(target) => void onWikilink(target)}
            />
            {backlinks.length > 0 && (
              <View style={styles.backlinksCard}>
                <Text style={[styles.backlinksTitle, { color: colors.muted }]}>
                  {t('editor.backlinks')} ({backlinks.length})
                </Text>
                {backlinks.map((bl) => (
                  <TouchableOpacity key={bl.id} onPress={() => onBacklinkTap(bl.id)}>
                    <Text style={[styles.backlinkItem, { color: colors.mint600 }]}>{bl.title}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}
          </>
        ) : (
          <>
            <FTextInput
              style={styles.title}
              value={title}
              onChangeText={setTitle}
              placeholder={t('editor.title_placeholder')}
              placeholderTextColor={colors.muted}
              editable={!decryptFailed}
            />
            <FTextInput
              style={styles.content}
              value={content}
              onChangeText={(val) => {
                setContent(val);
                // 斜杠命令检测：行首输入 `/` 时弹出菜单
                // React Native TextInput 没有 selectionStart，用末尾检测
                const lastNewline = val.lastIndexOf('\n');
                const currentLine = val.slice(lastNewline + 1);
                if (currentLine.startsWith('/') && !currentLine.includes(' ')) {
                  setShowSlash(true);
                  setSlashQuery(currentLine.slice(1));
                } else {
                  setShowSlash(false);
                }
              }}
              placeholder={t('editor.content_placeholder')}
              placeholderTextColor={colors.muted}
              multiline
              textAlignVertical="top"
              editable={!decryptFailed}
            />
            <SlashCommandMenu
              commands={slashCommands}
              visible={showSlash}
              colors={colors}
              onSelect={(cmd) => {
                const resolved = resolveSlashCommand(cmd.insert);
                // 替换当前行的 /query 为命令内容
                const lastNewline = content.lastIndexOf('\n');
                const before = content.slice(0, lastNewline + 1);
                setContent(before + resolved);
                setShowSlash(false);
              }}
            />
          </>
        )}
      </ScrollView>

      {/* ========== 模板选择 Modal ========== */}
      {/* 「…」更多菜单(低频操作:移动/历史/分享/删除) */}
      <Modal
        visible={showMoreMenu}
        transparent
        animationType="fade"
        onRequestClose={() => setShowMoreMenu(false)}
      >
        <TouchableOpacity
          style={styles.menuOverlay}
          activeOpacity={1}
          onPress={() => setShowMoreMenu(false)}
        >
          <TouchableOpacity
            activeOpacity={1}
            style={[styles.menuSheet, { paddingVertical: spacing(8) }]}
          >
            {!decryptFailed && (
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => {
                  setShowMoreMenu(false);
                  void onLoadFolders();
                }}
              >
                <Text style={styles.menuItemText}>{t('editor.move')}</Text>
              </TouchableOpacity>
            )}
            {mode === 'online' && !decryptFailed && (
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => {
                  setShowMoreMenu(false);
                  void onLoadHistory();
                }}
              >
                <Text style={styles.menuItemText}>{t('editor.history')}</Text>
              </TouchableOpacity>
            )}
            {mode === 'online' && !decryptFailed && (
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => {
                  setShowMoreMenu(false);
                  openShareOptions();
                }}
              >
                <Text style={styles.menuItemText}>{t('editor.share')}</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={styles.menuItem}
              onPress={() => {
                setShowMoreMenu(false);
                onDelete();
              }}
            >
              <Text style={[styles.menuItemText, { color: colors.danger }]}>
                {t('editor.delete')}
              </Text>
            </TouchableOpacity>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      <Modal visible={showTemplates} animationType="slide" transparent={false}>
        <View style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>{t('templates.title')}</Text>
            <View style={styles.modalHeaderActions}>
              {mode === 'online' ? (
                <TouchableOpacity onPress={openCreateTemplate}>
                  <Text style={styles.modalHeaderAction}>{t('templates.new_btn')}</Text>
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity onPress={() => setShowTemplates(false)}>
                <Icon name="close" size={18} color={colors.muted} />
              </TouchableOpacity>
            </View>
          </View>
          <Text style={styles.modalHint}>{t('templates.subtitle')}</Text>
          <FlatList
            data={templates}
            keyExtractor={(item) => item.id}
            {...COMPACT_LIST_PERF}
            renderItem={({ item }) => (
              <TouchableOpacity style={styles.templateRow} onPress={() => onApplyTemplate(item)}>
                <IconOrText value={item.icon} size={22} color={colors.muted} />
                <View style={styles.templateInfo}>
                  <Text style={styles.templateName}>{item.name}</Text>
                  <Text style={styles.templateDesc}>{item.description}</Text>
                </View>
                {!item.isPreset ? (
                  <>
                    <TouchableOpacity
                      style={styles.templateAction}
                      onPress={() => openEditTemplate(item)}
                      hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                    >
                      <Icon name="pencil" size={16} color={colors.muted} />
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.templateAction}
                      onPress={() => confirmDeleteTemplate(item)}
                      hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                    >
                      <Icon name="trash" size={16} color={colors.danger} />
                    </TouchableOpacity>
                  </>
                ) : null}
              </TouchableOpacity>
            )}
          />
        </View>
      </Modal>

      {/* 自定义模板元数据编辑 Modal */}
      <Modal visible={templateEditor !== null} transparent animationType="fade">
        <TouchableOpacity
          style={styles.menuOverlay}
          activeOpacity={1}
          onPress={() => setTemplateEditor(null)}
        >
          <View style={styles.templateEditorCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {templateEditor?.mode === 'create'
                  ? t('templates.create_title')
                  : t('templates.edit_title')}
              </Text>
              <TouchableOpacity onPress={() => setTemplateEditor(null)}>
                <Icon name="close" size={18} color={colors.muted} />
              </TouchableOpacity>
            </View>
            <FTextInput
              style={styles.templateInput}
              value={templateEditor?.icon ?? ''}
              onChangeText={(v) => setTemplateEditor((p) => (p ? { ...p, icon: v } : p))}
              placeholder={t('templates.icon_placeholder')}
              placeholderTextColor={colors.muted}
            />
            <FTextInput
              style={styles.templateInput}
              value={templateEditor?.name ?? ''}
              onChangeText={(v) => setTemplateEditor((p) => (p ? { ...p, name: v } : p))}
              placeholder={t('templates.name_placeholder')}
              placeholderTextColor={colors.muted}
            />
            <FTextInput
              style={styles.templateInput}
              value={templateEditor?.description ?? ''}
              onChangeText={(v) => setTemplateEditor((p) => (p ? { ...p, description: v } : p))}
              placeholder={t('templates.description_placeholder')}
              placeholderTextColor={colors.muted}
            />
            {templateEditor?.mode === 'edit' ? (
              <TouchableOpacity
                style={styles.templateCheckRow}
                onPress={() =>
                  setTemplateEditor((p) => (p ? { ...p, includeContent: !p.includeContent } : p))
                }
              >
                <Icon
                  name={templateEditor.includeContent ? 'check' : 'minus'}
                  size={18}
                  color={colors.muted}
                />
                <Text style={styles.templateCheckText}>{t('templates.replace_content')}</Text>
              </TouchableOpacity>
            ) : null}
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.modalBtn} onPress={() => setTemplateEditor(null)}>
                <Text style={styles.modalBtnCancel}>{t('common.cancel')}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.modalBtn,
                  styles.modalBtnPrimary,
                  (!templateEditor?.name.trim() || templateBusy) && { opacity: 0.5 },
                ]}
                onPress={() => void submitTemplateEditor()}
                disabled={!templateEditor?.name.trim() || templateBusy}
              >
                <Text style={styles.modalBtnPrimaryText}>{t('common.save')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </TouchableOpacity>
      </Modal>

      <ShareOptionsModal
        visible={showShareOptions}
        busy={shareBusy}
        onClose={() => {
          if (!shareBusy) setShowShareOptions(false);
        }}
        onConfirm={(opts) => void onShare(opts)}
      />

      {/* ========== 历史版本 Modal ========== */}
      <Modal visible={showHistory} animationType="slide" transparent={false}>
        <View style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>{t('history.title')}</Text>
            <TouchableOpacity onPress={() => setShowHistory(false)}>
              <Icon name="close" size={18} color={colors.muted} />
            </TouchableOpacity>
          </View>
          {historyLoading ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color={colors.mint600} />
              <Text style={{ marginTop: 12, color: colors.muted }}>{t('history.loading')}</Text>
            </View>
          ) : versions.length === 0 ? (
            <View style={styles.center}>
              <Icon name="history" size={40} color={colors.accent} />
              <Text style={{ color: colors.muted }}>{t('history.empty')}</Text>
            </View>
          ) : (
            <FlatList
              data={versions}
              keyExtractor={(item) => item.id}
              {...COMPACT_LIST_PERF}
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={styles.templateRow}
                  onPress={() => void onPreviewVersion(item)}
                >
                  <Icon name="history" size={22} color={colors.muted} />
                  <View style={styles.templateInfo}>
                    <Text style={styles.templateName}>
                      {t('history.version_label', { n: item.noteVersion })}
                    </Text>
                    <Text style={styles.templateDesc}>{formatDateTimeStamp(item.createdAt)}</Text>
                  </View>
                  <TouchableOpacity
                    style={styles.restoreBtnWrap}
                    onPress={() => void onRestoreVersion(item.id)}
                  >
                    <Text style={styles.restoreBtn}>{t('history.restore')}</Text>
                  </TouchableOpacity>
                </TouchableOpacity>
              )}
              ListEmptyComponent={
                <View style={styles.center}>
                  <Text style={{ color: colors.muted }}>{t('history.empty')}</Text>
                </View>
              }
            />
          )}
        </View>
      </Modal>

      {/* ========== 移动到文件夹 Modal ========== */}
      <Modal visible={showFolders} animationType="slide" transparent={false}>
        <View style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>{t('folders.move_title')}</Text>
            <TouchableOpacity onPress={() => setShowFolders(false)}>
              <Icon name="close" size={18} color={colors.muted} />
            </TouchableOpacity>
          </View>
          {foldersLoading ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color={colors.mint600} />
              <Text style={{ marginTop: 12, color: colors.muted }}>
                {t('folders.move_loading')}
              </Text>
            </View>
          ) : folders.length === 0 ? (
            <View style={styles.center}>
              <Icon name="folder" size={40} color={colors.accent} />
              <Text style={{ color: colors.muted }}>{t('folders.move_empty')}</Text>
            </View>
          ) : (
            <FlatList
              data={folders}
              keyExtractor={(item) => item.id}
              {...COMPACT_LIST_PERF}
              renderItem={({ item }) => {
                const active = note?.folderId === item.id;
                return (
                  <TouchableOpacity
                    style={[styles.templateRow, active && { backgroundColor: colors.accentSoft }]}
                    onPress={() => void onMoveToFolder(item.id)}
                  >
                    <Icon name="folder" size={22} color={colors.muted} />
                    <View style={styles.templateInfo}>
                      <Text style={styles.templateName}>{item.name}</Text>
                    </View>
                    {active && (
                      <Text style={[styles.restoreBtn, { color: colors.accent }]}>
                        {t('folders.move_current')}
                      </Text>
                    )}
                  </TouchableOpacity>
                );
              }}
            />
          )}
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

// 根据当前颜色生成样式；仅在 isDark 变化时重新创建
function makeStyles(c: ReturnType<typeof useColors>) {
  return createSheet({
    container: { flex: 1, backgroundColor: 'transparent' },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    toolbar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 12,
      paddingVertical: 8,
      backgroundColor: c.card,
      borderBottomColor: c.border,
      borderBottomWidth: 1,
    },
    toolbarBtn: {
      fontSize: 20,
      padding: 12,
      minHeight: 44,
      minWidth: 44,
      textAlign: 'center',
      color: c.fg,
    },
    toolbarStatus: { fontSize: 12, color: c.muted },
    scroll: { flex: 1 },
    backlinksCard: {
      marginTop: 8,
      borderTopColor: c.border,
      borderTopWidth: StyleSheet.hairlineWidth * 2,
      paddingHorizontal: 16,
      paddingVertical: 12,
    },
    backlinksTitle: {
      fontSize: 11,
      fontWeight: '700',
      letterSpacing: 1,
      marginBottom: 6,
    },
    backlinkItem: {
      fontSize: 14,
      paddingVertical: 6,
    },
    title: {
      fontSize: 24,
      fontWeight: '700',
      color: c.fg,
      paddingHorizontal: 16,
      paddingTop: 16,
      paddingBottom: 8,
    },
    content: {
      fontSize: 16,
      color: c.fg,
      paddingHorizontal: 16,
      paddingBottom: 100,
      minHeight: 400,
      lineHeight: 24,
    },
    // 标签编辑
    // Modal 通用样式
    modalContainer: { flex: 1, backgroundColor: c.bg, padding: 16 },
    modalHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingVertical: 12,
      marginBottom: 8,
    },
    modalTitle: { fontSize: 18, fontWeight: '700', color: c.fg },
    modalHint: { fontSize: 13, color: c.muted, marginBottom: 12, lineHeight: 18 },
    modalHeaderActions: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    modalHeaderAction: { fontSize: 14, color: c.mint600, fontWeight: '600' },
    templateAction: { paddingHorizontal: 6 },
    templateEditorCard: {
      backgroundColor: c.card,
      borderTopLeftRadius: 16,
      borderTopRightRadius: 16,
      padding: 16,
      gap: 10,
      marginTop: 'auto',
    },
    templateInput: {
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: 15,
      color: c.fg,
      backgroundColor: c.bg,
    },
    templateCheckRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
    templateCheckText: { fontSize: 13, color: c.fg },
    modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 12, marginTop: 4 },
    modalBtn: { paddingVertical: 8, paddingHorizontal: 12 },
    modalBtnCancel: { color: c.muted, fontSize: 14 },
    modalBtnPrimary: { backgroundColor: c.mint600, borderRadius: 8 },
    modalBtnPrimaryText: { color: c.onAccent, fontSize: 14, fontWeight: '600' },
    // 模板 / 历史列表行
    templateRow: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: 14,
      borderBottomColor: c.border,
      borderBottomWidth: 1,
    },
    templateInfo: { flex: 1 },
    templateName: { fontSize: 15, fontWeight: '600', color: c.fg, marginBottom: 2 },
    templateDesc: { fontSize: 12, color: c.muted },
    restoreBtn: { fontSize: 13, color: c.mint600, fontWeight: '600' },
    restoreBtnWrap: { padding: 8 },
    // 「…」更多菜单
    menuOverlay: { flex: 1, backgroundColor: c.scrim, justifyContent: 'flex-end' },
    menuSheet: {
      backgroundColor: c.card,
      borderTopLeftRadius: 16,
      borderTopRightRadius: 16,
      paddingVertical: 8,
    },
    menuItem: { paddingVertical: 14, paddingHorizontal: 24 },
    menuItemText: { fontSize: 16, color: c.fg },
  });
}
