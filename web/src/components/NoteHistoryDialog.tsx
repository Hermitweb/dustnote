/**
 * 笔记历史版本对话框
 *
 * 列出某篇笔记的历史版本快照，支持预览（解密后渲染 Markdown）和恢复。
 * 仅联机模式可用——单机模式笔记存在本地 IndexedDB，无服务端版本快照。
 *
 * 服务端只存密文，解密在客户端完成（与正常笔记加载一致）。
 */

import { useEffect, useState, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from './Icon';
import { formatDateTimeStamp } from '@dustnote/shared';
import { marked } from 'marked';
import { decryptString, type NoteVersionMeta } from '@dustnote/shared';
import { useStore } from '../lib/store';
import { getDeviceId } from '../lib/device';
import { useModeStore } from '../lib/mode-store';
import { sanitizeHtml } from '../lib/sanitize-html';
import { restoreNoteImages, replaceMissingImageRefs } from '../lib/image-store';
import { ConfirmDialog } from './ConfirmDialog';
import { authedFetch } from '../lib/store-helpers';
import { errorText } from '../lib/error-text';

/** 拼接绝对 API 地址（桌面端 webview origin 非服务器，必须用 serverUrl） */
function apiBase(): string {
  const { serverUrl } = useModeStore.getState();
  return serverUrl ? `${serverUrl.replace(/\/+$/, '')}/api/v1` : '/api/v1';
}

interface NoteHistoryDialogProps {
  noteId: string;
  /** 当前笔记的乐观锁版本号，恢复时传给服务端 */
  currentVersion: number;
  onClose: () => void;
}

interface VersionRow extends NoteVersionMeta {}

export function NoteHistoryDialog({ noteId, currentVersion, onClose }: NoteHistoryDialogProps) {
  const { t } = useTranslation();
  const [versions, setVersions] = useState<VersionRow[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ title: string; content: string } | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [showRestoreConfirm, setShowRestoreConfirm] = useState(false);
  // 请求序号：防止快速点击多个版本时，后发请求先返回覆盖先点击的预览
  const requestSeqRef = useRef(0);
  /*
   * 「恢复成功后延迟刷新列表」的定时器必须登记并在卸载时清掉。
   * 原先是裸 setTimeout：对话框在 500ms 内关闭（用户点完恢复就关是常态），
   * 回调仍会在组件消失后 setState + 发一次无人接收的请求；
   * 测试里它更会撞上已拆除的 jsdom，抛 "window is not defined"（CI 实测复现）。
   */
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    },
    []
  );

  const fetchVersions = useCallback(async () => {
    setLoadingList(true);
    setError(null);
    try {
      const { accessToken } = useStore.getState();
      const r = await authedFetch(`${apiBase()}/notes/${noteId}/versions`, {
        headers: {
          'X-Client-Platform': 'web',
          'X-Client-Version': __APP_VERSION__,
          'X-Client-Device-Id': getDeviceId(),
          Authorization: `Bearer ${accessToken}`,
        },
      });
      // Tauri 桌面端相对路径会命中资源服务器返回 HTML，解析前先校验 content-type
      if (!r.headers.get('content-type')?.includes('application/json')) {
        throw new Error('unexpected_response');
      }
      const data = (await r.json()) as {
        versions?: VersionRow[];
        error?: string;
        message?: string;
      };
      if (!r.ok) {
        throw new Error(data.message ?? data.error ?? r.statusText);
      }
      setVersions(data.versions ?? []);
    } catch (err) {
      setError(t('history.load_fail', { reason: errorText(err) }));
    } finally {
      setLoadingList(false);
    }
  }, [noteId, t]);

  useEffect(() => {
    void fetchVersions();
  }, [fetchVersions]);

  const selectVersion = useCallback(
    async (versionId: string) => {
      const seq = ++requestSeqRef.current;
      setSelectedId(versionId);
      setPreview(null);
      setLoadingPreview(true);
      setError(null);
      try {
        const { accessToken, masterKey } = useStore.getState();
        if (!masterKey) throw new Error('not_unlocked');

        const r = await authedFetch(`${apiBase()}/notes/${noteId}/versions/${versionId}`, {
          headers: {
            'X-Client-Platform': 'web',
            'X-Client-Version': __APP_VERSION__,
            'X-Client-Device-Id': getDeviceId(),
            Authorization: `Bearer ${accessToken}`,
          },
        });
        if (!r.headers.get('content-type')?.includes('application/json')) {
          throw new Error('unexpected_response');
        }
        const data = (await r.json()) as {
          ciphertext: string;
          error?: string;
          message?: string;
        };
        if (!r.ok) {
          throw new Error(data.message ?? data.error ?? r.statusText);
        }
        // 仅应用最后一次点击的响应，避免请求乱序覆盖
        if (seq !== requestSeqRef.current) return;

        // 解密密文（与正常笔记加载流程一致）
        const envelope = JSON.parse(data.ciphertext);
        let plaintext: { title: string; content: string };
        try {
          const json = await decryptString(masterKey, envelope.payload ?? envelope);
          plaintext = JSON.parse(json);
        } catch {
          throw new Error(t('history.decrypt_fail'));
        }
        // P0-3 止血④：历史版本正文里的 dustnote-img:// 引用先尽力还原
        // （同机 IndexedDB 通常可命中），仍缺失的换成「未同步」占位而非破图
        const displayContent = replaceMissingImageRefs(await restoreNoteImages(plaintext.content));
        setPreview({ title: plaintext.title, content: displayContent });
      } catch (err) {
        if (seq === requestSeqRef.current) {
          setError(t('history.load_fail', { reason: errorText(err) }));
        }
      } finally {
        if (seq === requestSeqRef.current) {
          setLoadingPreview(false);
        }
      }
    },
    [noteId, t]
  );

  const restore = useCallback(async () => {
    if (!selectedId) return;

    setRestoring(true);
    setError(null);
    setSuccess(null);
    try {
      const { accessToken } = useStore.getState();
      const r = await authedFetch(`${apiBase()}/notes/${noteId}/versions/${selectedId}/restore`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Client-Platform': 'web',
          'X-Client-Version': __APP_VERSION__,
          'X-Client-Device-Id': getDeviceId(),
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          version: currentVersion,
          clientUpdatedAt: new Date().toISOString(),
        }),
      });
      const data = (await r.json()) as { error?: string; message?: string; version?: number };
      if (!r.ok) {
        throw new Error(data.message ?? data.error ?? r.statusText);
      }
      setSuccess(t('history.restore_success'));
      // 同步本地 store（notes/notesPlain/version）：恢复端点只返回新版本号，
      // 不拉回新密文的话编辑器仍停在旧内容与旧 version，紧接着的保存会带着
      // 旧 version 409 自愈把本地旧明文重新写回，覆盖刚恢复的快照。
      await useStore
        .getState()
        .applyRemoteNoteChanges([[noteId, 'update']])
        .catch(() => undefined);
      // 刷新版本列表（恢复操作本身也会产生一个新快照）
      refreshTimerRef.current = setTimeout(() => void fetchVersions(), 500);
    } catch (err) {
      setError(t('history.restore_fail', { reason: errorText(err) }));
    } finally {
      setRestoring(false);
    }
  }, [selectedId, noteId, currentVersion, fetchVersions, t]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center scrim p-4 backdrop-blur-[2px] sm:p-6"
      onClick={onClose}
    >
      <div
        className="flex h-[72vh] w-full max-w-2xl flex-col rounded-xl bg-surface-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 标题栏 */}
        <div className="flex items-center justify-between border-b border-surface-border p-4">
          <h2 className="text-xl font-semibold text-text-primary">{t('history.title')}</h2>
          <button
            onClick={onClose}
            aria-label={t('common.close')}
            className="rounded p-1 text-text-tertiary transition-colors hover:bg-surface-3 hover:text-text-primary"
          >
            <Icon name="close" size={16} />
          </button>
        </div>

        {/* 内容区：左侧版本列表 + 右侧预览 */}
        <div className="flex flex-1 overflow-hidden">
          {/* 版本列表 */}
          <div className="w-56 overflow-y-auto border-r border-surface-border p-2">
            {loadingList ? (
              <div className="p-4 text-center text-sm text-surface-muted">
                {t('history.loading')}
              </div>
            ) : versions && versions.length > 0 ? (
              versions.map((v) => (
                <button
                  key={v.id}
                  onClick={() => void selectVersion(v.id)}
                  className={`mb-1 block w-full rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                    selectedId === v.id
                      ? 'bg-accent-soft/60 text-accent-text '
                      : 'text-surface-fg hover:bg-surface-bg'
                  }`}
                >
                  <div className="font-medium">
                    {t('history.version_label', { n: v.noteVersion })}
                  </div>
                  <div className="mt-0.5 text-surface-muted">
                    {formatDateTimeStamp(v.createdAt)}
                  </div>
                </button>
              ))
            ) : (
              <div className="p-4 text-center text-sm text-surface-muted">{t('history.empty')}</div>
            )}
          </div>

          {/* 预览区 */}
          <div className="flex-1 overflow-y-auto p-4">
            {loadingPreview ? (
              <div className="text-center text-sm text-surface-muted">{t('history.loading')}</div>
            ) : preview ? (
              <div>
                <h3 className="mb-3 text-xl font-semibold text-text-primary">{preview.title}</h3>
                <div
                  className="prose prose-sm max-w-none text-surface-fg"
                  dangerouslySetInnerHTML={{
                    __html: sanitizeHtml(marked.parse(preview.content || '') as string),
                  }}
                />
              </div>
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-surface-muted">
                {t('history.preview')}
              </div>
            )}
          </div>
        </div>

        {/* 消息 + 操作栏 */}
        {(error || success) && (
          <div
            className={`px-4 py-2 text-xs ${
              error ? 'bg-danger-soft text-danger ' : 'bg-success-soft text-success '
            }`}
          >
            {error ?? success}
          </div>
        )}
        <div className="flex justify-end gap-2 border-t border-surface-border p-3">
          <button
            onClick={onClose}
            className="rounded-lg border border-surface-border px-4 py-2 text-sm text-surface-fg hover:bg-surface-bg"
          >
            {t('common.close')}
          </button>
          <button
            onClick={() => setShowRestoreConfirm(true)}
            disabled={!selectedId || restoring}
            className="rounded-lg bg-accent-strong px-4 py-2 text-sm font-semibold text-accent-strong-on hover:bg-accent-strong-hover disabled:opacity-50"
          >
            {restoring ? t('history.restoring') : t('history.restore')}
          </button>
        </div>
      </div>

      {showRestoreConfirm && (
        <ConfirmDialog
          title={t('history.restore')}
          message={t('history.restore_confirm')}
          variant="danger"
          confirmLabel={t('common.confirm')}
          cancelLabel={t('common.cancel')}
          onConfirm={() => {
            setShowRestoreConfirm(false);
            void restore();
          }}
          onCancel={() => setShowRestoreConfirm(false)}
        />
      )}
    </div>
  );
}
