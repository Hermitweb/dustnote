/**
 * 分享管理页 — 支持多选批量吊销
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { View, Text, ScrollView } from '@tarojs/components';
import Taro, { useDidShow } from '@tarojs/taro';
import { ThemeVars, useThemeDarkClass } from '../../components/ThemeVars';
import { getApi, useAuthStore, decryptNote, parseEnvelope } from '../../state/auth';
import {
  unwrapKey,
  toBase64Url,
  noteAad,
  type Ciphertext,
  formatDateTimeStamp,
} from '@dustnote/shared';
import { getRepo } from '../../lib/get-repo';
import { confirmDangerColor } from '../../lib/confirm-color';
import { getCachedPlain, putCachedPlain } from '../../lib/plain-cache';
import { useModeStore } from '../../lib/mode-store';
import { t, useLanguage } from '../../lib/i18n';
import { errorText } from '../../lib/error-text';
import { parseServerDate } from '../../lib/date-parse';
import { Icon } from '../../components/Icon';
import { StatePlate } from '../../components/StatePlate';

interface ShareItem {
  id: string;
  noteId: string;
  token: string;
  wrappedShareKey: Ciphertext;
  hasPassword: boolean;
  expiresAt: string | null;
  viewCount: number;
  revoked: boolean;
  createdAt: string;
}

function isExpired(e: string | null): boolean {
  return e ? parseServerDate(e).getTime() < Date.now() : false;
}

/** 复制访客可直开的分享链接：本地解封 shareKey，key 走 URL hash 不经过服务端 */
const copyShareLink = async (s: ShareItem): Promise<void> => {
  try {
    const mk = useAuthStore.getState().masterKey;
    if (!mk) return;
    const shareKey = await unwrapKey(mk, s.wrappedShareKey);
    const key = toBase64Url(shareKey);
    const shareUrl =
      process.env.TARO_ENV === 'h5'
        ? `${window.location.origin}/#/pages/share/index?token=${s.token}&key=${key}`
        : `${(useModeStore.getState().serverUrl ?? '').replace(/\/+$/, '')}/share/${s.token}#${key}`;
    await Taro.setClipboardData({ data: shareUrl });
    Taro.showToast({ title: t('common.link_copied'), icon: 'success' });
  } catch {
    Taro.showToast({ title: t('common.operation_failed'), icon: 'none' });
  }
};

export default function Shares() {
  const [shares, setShares] = useState<ShareItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false); // batchBusy 见下方批量按钮的禁用判断
  const [titles, setTitles] = useState<Record<string, string>>({});
  const lang = useLanguage();

  // 语言切换后同步原生导航栏标题
  useEffect(() => {
    Taro.setNavigationBarTitle({ title: t('app.name') });
  }, [lang]);

  /**
   * Bug 修（返回本页/后台事件触发 load 时列表被拽回顶、刷新圈卡死不收——weapp 的
   * refresherTriggered=true 会强制撑开下拉头，绑在共享 loading 上时任何后台 load
   * 一翻就触发；与首页同源同修（2026-10-07 批次））。refreshing 只由用户主动下拉翻转；
   * load 加尾随补跑锁：并发时记一笔、前一次跑完补跑一次，操作后的重载
   * 不会被并发窗口吞掉。
   */
  const [refreshing, setRefreshing] = useState(false);
  const loadInFlightRef = useRef(false);
  const loadQueuedRef = useRef(false);
  const load = useCallback(async () => {
    if (loadInFlightRef.current) {
      loadQueuedRef.current = true;
      return;
    }
    loadInFlightRef.current = true;
    setLoading(true);
    try {
      const r = await getApi().get<{ shares: ShareItem[] }>('/shares');
      setShares(r.shares);
      // 标题映射：明文缓存优先，未命中解密（E2EE 下服务端无标题，对齐安卓端）
      try {
        const mk = useAuthStore.getState().masterKey;
        if (mk) {
          const aadUserId = useAuthStore.getState().userId ?? '';
          const snapshot = await getRepo().loadAll();
          const map: Record<string, string> = {};
          for (const n of snapshot.notes as Array<{
            id: string;
            ciphertext: string;
            deletedAt?: string | null;
          }>) {
            if (n.deletedAt) continue;
            const cached = getCachedPlain(n.id, n.ciphertext);
            if (cached) {
              map[n.id] = cached.title;
              continue;
            }
            try {
              const env = parseEnvelope(n.ciphertext);
              const pt = await decryptNote(
                mk,
                env,
                env.payload.a === 1 ? noteAad(n.id, aadUserId) : undefined
              );
              map[n.id] = pt.title;
              putCachedPlain(n.id, n.ciphertext, pt.title, pt.content, pt.tags);
            } catch {
              /* 单条解密失败跳过 */
            }
          }
          setTitles(map);
        }
      } catch {
        /* 标题加载失败不阻塞列表 */
      }
    } catch (err: any) {
      Taro.showToast({
        title: t('share_mgr.load_failed', {
          msg: errorText(err),
        }),
        icon: 'none',
        duration: 3000,
      });
    } finally {
      loadInFlightRef.current = false;
      setLoading(false);
      if (loadQueuedRef.current) {
        loadQueuedRef.current = false;
        void load();
      }
    }
  }, []);
  const onPullRefresh = async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void load();
  }, [load]);

  useDidShow(() => {
    void load();
  });

  const enterSelect = useCallback((id: string) => {
    setSelecting(true);
    setSelectedIds(new Set([id]));
  }, []);
  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
        if (next.size === 0) setSelecting(false);
        return next;
      }
      next.add(id);
      return next;
    });
  }, []);
  const toggleAll = useCallback(() => {
    const active = shares.filter((s) => !s.revoked && !isExpired(s.expiresAt));
    if (selectedIds.size === active.length) {
      setSelecting(false);
      setSelectedIds(new Set());
    } else setSelectedIds(new Set(active.map((s) => s.id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedIds.size, shares]);
  const exitSelect = useCallback(() => {
    setSelecting(false);
    setSelectedIds(new Set());
  }, []);

  const batchRevoke = async () => {
    const ids = Array.from(selectedIds);
    if (!ids.length) return;
    const r = await Taro.showModal({
      title: t('share_mgr.revoke_title'),
      content: t('share_mgr.revoke_content', { count: ids.length }),
      confirmText: t('share_mgr.revoke'),
      confirmColor: confirmDangerColor(),
    });
    if (!r.confirm) return;
    setBatchBusy(true);
    let ok = 0;
    for (const id of ids) {
      try {
        await getApi().delete(`/shares/${id}`);
        ok++;
      } catch {
        /* skip */
      }
    }
    setBatchBusy(false);
    Taro.showToast({ title: t('share_mgr.revoked_count', { count: ok }), icon: 'success' });
    exitSelect();
    await load();
  };

  const hasAllSelected =
    selectedIds.size > 0 &&
    selectedIds.size === shares.filter((s) => !s.revoked && !isExpired(s.expiresAt)).length;
  const selCount = selectedIds.size;

  const darkClass = useThemeDarkClass();
  return (
    <>
      <ThemeVars />
      <View className={`page ${darkClass}`}>
        <View className="topbar">
          {selecting ? (
            <>
              <Text className="topbar-back" onClick={exitSelect}>
                <Icon name="close" size={16} />
              </Text>
              <Text className="topbar-title" onClick={toggleAll}>
                {hasAllSelected
                  ? t('common.deselect_all')
                  : selCount
                    ? t('common.select_all_n', { count: selCount })
                    : t('common.select_all')}
              </Text>
              <View className="topbar-actions" />
            </>
          ) : (
            <>
              <Text className="topbar-title">{t('share_mgr.title')}</Text>
            </>
          )}
        </View>

        <ScrollView
          scrollY
          className="flex-1"
          enhanced
          enablePassive
          scrollAnchoring
          refresherEnabled
          refresherTriggered={refreshing}
          onRefresherRefresh={() => void onPullRefresh()}
        >
          {loading && shares.length === 0 && <View className="loading">{t('common.loading')}</View>}
          {!loading && shares.length === 0 && (
            <StatePlate illust="plain" tone="guide" title={t('share_mgr.empty')} />
          )}
          {shares.map((s) => {
            const expired = isExpired(s.expiresAt);
            const status = s.revoked
              ? t('share_mgr.status_revoked')
              : expired
                ? t('share_mgr.status_expired')
                : t('share_mgr.status_valid');
            const canAct = !s.revoked && !expired;
            const checked = selectedIds.has(s.id);
            return (
              <View
                key={s.id}
                className={`share-row${selecting ? ' select-mode' : ''}${checked ? ' note-row-checked' : ''}`}
              >
                <View className="share-row-head">
                  {selecting && (
                    <View
                      className={`checkbox${checked ? ' checkbox-checked' : ''}`}
                      onClick={() => toggleSelect(s.id)}
                    >
                      {checked && <Icon name="check" size={12} className="checkbox-mark" />}
                    </View>
                  )}
                  <Text
                    className="share-title"
                    onClick={() => (selecting ? toggleSelect(s.id) : undefined)}
                    onLongPress={() => {
                      if (!selecting && canAct) enterSelect(s.id);
                    }}
                  >
                    {titles[s.noteId] || t('share_mgr.no_title')}
                  </Text>
                  {!selecting && canAct && (
                    <View className="share-actions">
                      <Text className="btn btn-sm btn-ghost" onClick={() => void copyShareLink(s)}>
                        {t('share_mgr.copy_link')}
                      </Text>
                      <Text
                        className="btn btn-sm btn-danger"
                        onClick={async () => {
                          try {
                            await getApi().delete(`/shares/${s.id}`);
                            Taro.showToast({ title: t('share_mgr.revoked'), icon: 'success' });
                            await load();
                          } catch {
                            Taro.showToast({ title: t('common.operation_failed'), icon: 'none' });
                          }
                        }}
                      >
                        {t('share_mgr.revoke')}
                      </Text>
                    </View>
                  )}
                </View>
                <Text className="share-meta">
                  {formatDateTimeStamp(s.createdAt)}
                  {t('share_mgr.views', { count: s.viewCount })}
                  {s.hasPassword ? t('share_mgr.encrypted') : t('share_mgr.public')}
                  {s.revoked
                    ? ''
                    : s.expiresAt
                      ? t('share_mgr.expires_at', {
                          time: formatDateTimeStamp(s.expiresAt),
                        })
                      : t('share_mgr.never_expires')}
                </Text>
                <Text className="share-meta">{t('share_mgr.status_label', { status })}</Text>
              </View>
            );
          })}
        </ScrollView>

        {selecting && (
          <View className="batch-bar">
            <Text className="batch-bar-count">
              {t('common.selected_count', { count: selCount })}
            </Text>
            <View className="batch-bar-actions">
              <Text
                className={`batch-btn batch-btn-danger${batchBusy ? ' batch-btn-disabled' : ''}`}
                onClick={() => {
                  if (!batchBusy) void batchRevoke();
                }}
              >
                {t('share_mgr.batch_revoke')}
              </Text>
            </View>
          </View>
        )}
      </View>
    </>
  );
}
