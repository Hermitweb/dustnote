/**
 * 小程序文件夹管理页（目录结构范式 v2.5.5）
 *
 * 功能：
 * - 列出所有文件夹（分支 emoji + 深度缩进）
 * - 新建：顶层必选分支（业务·项目 / 个人·沉淀）；子文件夹继承父分支
 * - 重命名 / 移动 / 删除（点击行弹 ActionSheet）
 * - 深度封顶：最多两级，代码层拦截
 *
 * 范式规范见 docs/note-system-folder-structure-spec.md
 * 复用 settings 页 topbar + settings-row 样式
 */
import React, { useRef, useState } from 'react';
import { View, Text, Input, ScrollView } from '@tarojs/components';
import { FInput } from '../../components/FInput';
import Taro, { useDidShow } from '@tarojs/taro';
import { ThemeVars, useThemeDarkClass } from '../../components/ThemeVars';
import { getRepo } from '../../lib/get-repo';
import { confirmDangerColor } from '../../lib/confirm-color';
import { t, useLanguage } from '../../lib/i18n';
import { Icon, IconOrText } from '../../components/Icon';
import { StatePlate } from '../../components/StatePlate';
import { MAX_FOLDER_DEPTH, type IconName } from '@dustnote/shared';
import { enqueueOffline, isNetworkError } from '../../lib/offline-queue';
import { useModeStore } from '../../lib/mode-store';

interface Folder {
  id: string;
  name: string;
  parentId?: string | null;
  icon: string | null;
  sortOrder?: number;
  createdAt: string;
  depth?: number;
  branch?: 'work' | 'personal' | null;
}

const BRANCH_ICON: Record<string, IconName> = { work: 'briefcase', personal: 'archive' };
const FOLDER_ICONS = [
  'folder',
  'note',
  'briefcase',
  'archive',
  'star',
  'tag',
  'layers',
  'cloud',
  'rocket',
  'shield-check',
];

export default function Folders() {
  const lang = useLanguage();
  const [folders, setFolders] = useState<Folder[]>([]);
  const [newName, setNewName] = useState('');
  const [loading, setLoading] = useState(false);
  // 创建参数：父级（顶层分支已废弃——与 web/mobile 对齐，创建不传分支）
  const [parentSel, setParentSel] = useState<string | null>(null);
  // 移动模式：movingId 非空时列表变为「选择目标父级」
  const [movingId, setMovingId] = useState<string | null>(null);
  // 重命名弹层（页面内实现：weapp 的 showModal editable 在 H5 端不可用）
  const [renameTarget, setRenameTarget] = useState<Folder | null>(null);
  const [renameText, setRenameText] = useState('');
  const [renameIcon, setRenameIcon] = useState('folder');
  const [createIcon, setCreateIcon] = useState('folder');
  const online = useModeStore((s) => s.mode) === 'online';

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
  const load = async () => {
    if (loadInFlightRef.current) {
      loadQueuedRef.current = true;
      return;
    }
    loadInFlightRef.current = true;
    setLoading(true);
    try {
      const snapshot = await getRepo().loadAll();
      setFolders(snapshot.folders as Folder[]);
    } catch {
      Taro.showToast({ title: t('common.load_failed'), icon: 'none' });
    } finally {
      loadInFlightRef.current = false;
      setLoading(false);
      if (loadQueuedRef.current) {
        loadQueuedRef.current = false;
        void load();
      }
    }
  };
  const onPullRefresh = async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  };

  React.useEffect(() => {
    void load();
    // load 是每次渲染的新函数，进依赖会无限重拉（与 trash 页同款处理）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 离线队列重放成功后立即校正
  React.useEffect(() => {
    const handler = () => void load();
    Taro.eventCenter.on('dustnote:data-changed', handler);
    return () => {
      Taro.eventCenter.off('dustnote:data-changed', handler);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useDidShow(() => {
    void load();
  });

  // 语言切换后同步原生导航栏标题
  React.useEffect(() => {
    Taro.setNavigationBarTitle({ title: t('app.name') });
  }, [lang]);

  const findFolder = (id: string | null) => (id ? folders.find((f) => f.id === id) : undefined);

  /** targetId 是否是 folderId 的后代（含自身） */
  const isSelfOrDescendant = (targetId: string, folderId: string): boolean => {
    let cur = findFolder(targetId);
    while (cur) {
      if (cur.id === folderId) return true;
      cur = findFolder(cur.parentId ?? null);
    }
    return false;
  };

  /** 可作为父级的一级文件夹 */
  const parentCandidates = folders.filter((f) => (f.depth ?? 1) < MAX_FOLDER_DEPTH);

  // 树形列表：已展开的文件夹 id 集合（默认收起，只显示顶层——对齐安卓端）
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // 新建名称输入框的受控聚焦（<Icon name="add" size={18} /> 行内按钮点击后弹键盘）
  const [nameFocus, setNameFocus] = useState(false);
  const toggleExpanded = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  /** 目录树行序：顶层按 sortOrder 排序，已展开的父级后紧跟其子级 */
  const treeRows: Folder[] = [];
  {
    const byParent = new Map<string | null, Folder[]>();
    for (const f of folders) {
      const pid = (f.parentId ?? null) as string | null;
      const list = byParent.get(pid);
      if (list) list.push(f);
      else byParent.set(pid, [f]);
    }
    for (const list of byParent.values()) {
      list.sort(
        (a, b) =>
          (a.sortOrder ?? 0) - (b.sortOrder ?? 0) ||
          a.createdAt.localeCompare(b.createdAt) ||
          a.name.localeCompare(b.name)
      );
    }
    const walk = (pid: string | null) => {
      for (const f of byParent.get(pid) ?? []) {
        treeRows.push(f);
        if (expanded.has(f.id)) walk(f.id);
      }
    };
    walk(null);
  }

  /** 正在移动的文件夹（含子文件夹时只能移到顶层） */
  const moving = movingId ? findFolder(movingId) : undefined;
  const movingHasChildren = moving ? folders.some((f) => f.parentId === moving.id) : false;
  const moveTargets = moving
    ? folders.filter(
        (f) => !isSelfOrDescendant(f.id, moving.id) && (f.depth ?? 1) < MAX_FOLDER_DEPTH
      )
    : [];

  const handleCreate = async () => {
    const name = newName.trim();
    if (!name) return;
    const parent = findFolder(parentSel);
    if (parent && (parent.depth ?? 1) >= MAX_FOLDER_DEPTH) {
      Taro.showToast({ title: t('folders.max_depth'), icon: 'none' });
      return;
    }
    try {
      const id = await getRepo().createFolder({
        name,
        parentId: parentSel,
        icon: createIcon,
        // 分支概念已从创建流程移除：子文件夹由服务端继承父分支，顶层为 null
        branch: parent ? (parent.branch ?? null) : null,
      });
      // 父级行保持展开，新建的子文件夹立即可见
      if (parentSel) {
        setExpanded((prev) => {
          const next = new Set(prev);
          next.add(parentSel);
          return next;
        });
      }
      setFolders((prev) => [
        ...prev,
        {
          id,
          name,
          parentId: parentSel,
          icon: createIcon,
          sortOrder: prev.length,
          createdAt: new Date().toISOString(),
          depth: parent ? (parent.depth ?? 1) + 1 : 1,
          branch: parent ? (parent.branch ?? null) : null,
        },
      ]);
      setNewName('');
      Taro.showToast({ title: t('folders.created'), icon: 'success' });
    } catch (err) {
      if (online && isNetworkError(err)) {
        try {
          await enqueueOffline('POST', '/folders', {
            name,
            parentId: parentSel,
            icon: createIcon,
            branch: parent ? (parent.branch ?? null) : null,
          });
          Taro.showToast({ title: t('folders.queued_offline'), icon: 'none' });
          setNewName('');
          return;
        } catch {
          /* 队列失败按普通创建失败提示 */
        }
      }
      Taro.showToast({ title: t('common.create_failed'), icon: 'none' });
    }
  };

  const handleDelete = async (folder: Folder) => {
    const r = await Taro.showModal({
      title: t('folders.delete_title'),
      content: t('folders.delete_content', { name: folder.name }),
      confirmText: t('common.delete'),
      confirmColor: confirmDangerColor(),
    });
    if (!r.confirm) return;
    try {
      await getRepo().deleteFolder(folder.id);
      setFolders((prev) => prev.filter((f) => f.id !== folder.id));
      Taro.showToast({ title: t('common.deleted'), icon: 'success' });
    } catch (err) {
      if (online && isNetworkError(err)) {
        try {
          await enqueueOffline('DELETE', `/folders/${folder.id}`, undefined);
          setFolders((prev) => prev.filter((f) => f.id !== folder.id));
          Taro.showToast({ title: t('folders.queued_offline'), icon: 'none' });
          return;
        } catch {
          /* fallthrough */
        }
      }
      Taro.showToast({ title: t('common.delete_failed'), icon: 'none' });
    }
  };

  /** 同级文件夹排序（按 sortOrder 与相邻项交换） */
  const moveOrder = async (folder: Folder, delta: -1 | 1) => {
    const siblings = folders
      .filter((f) => (f.parentId ?? null) === (folder.parentId ?? null))
      .slice()
      .sort(
        (a, b) =>
          (a.sortOrder ?? 0) - (b.sortOrder ?? 0) ||
          a.createdAt.localeCompare(b.createdAt) ||
          a.name.localeCompare(b.name)
      );
    const idx = siblings.findIndex((f) => f.id === folder.id);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= siblings.length) return;
    const reordered = siblings.slice();
    [reordered[idx], reordered[nextIdx]] = [reordered[nextIdx], reordered[idx]];
    const updates = reordered.map((f, i) => ({ id: f.id, sortOrder: i }));
    try {
      const repo = getRepo();
      const updateFolder = repo.updateFolder;
      if (updateFolder) {
        for (const u of updates) {
          await updateFolder.call(repo, u.id, { sortOrder: u.sortOrder });
        }
      }
      setFolders((prev) =>
        prev.map((f) => {
          const u = updates.find((x) => x.id === f.id);
          return u ? { ...f, sortOrder: u.sortOrder } : f;
        })
      );
    } catch (err) {
      if (online && isNetworkError(err)) {
        try {
          for (const u of updates) {
            await enqueueOffline('PATCH', `/folders/${u.id}`, { sortOrder: u.sortOrder });
          }
          setFolders((prev) =>
            prev.map((f) => {
              const u = updates.find((x) => x.id === f.id);
              return u ? { ...f, sortOrder: u.sortOrder } : f;
            })
          );
          Taro.showToast({ title: t('folders.queued_offline'), icon: 'none' });
          return;
        } catch {
          /* fallthrough */
        }
      }
      Taro.showToast({ title: t('folders.sort_failed'), icon: 'none' });
      void load();
    }
  };

  /** 提交重命名（页面内弹层） */
  const submitRename = async () => {
    if (!renameTarget) return;
    const name = renameText.trim();
    if (!name || (name === renameTarget.name && renameIcon === (renameTarget.icon || 'folder'))) {
      setRenameTarget(null);
      return;
    }
    try {
      const repo = getRepo();
      const updateFolder = repo.updateFolder;
      if (updateFolder) {
        await updateFolder.call(repo, renameTarget.id, { name, icon: renameIcon });
      } else {
        await repo.renameFolder(renameTarget.id, name);
      }
      setFolders((prev) =>
        prev.map((f) => (f.id === renameTarget.id ? { ...f, name, icon: renameIcon } : f))
      );
      setRenameTarget(null);
      Taro.showToast({ title: t('folders.renamed'), icon: 'success' });
    } catch (err) {
      if (online && isNetworkError(err)) {
        try {
          await enqueueOffline('PATCH', `/folders/${renameTarget.id}`, { name, icon: renameIcon });
          setFolders((prev) =>
            prev.map((f) => (f.id === renameTarget.id ? { ...f, name, icon: renameIcon } : f))
          );
          setRenameTarget(null);
          Taro.showToast({ title: t('folders.queued_offline'), icon: 'none' });
          return;
        } catch {
          /* fallthrough */
        }
      }
      Taro.showToast({ title: t('folders.rename_failed'), icon: 'none' });
    }
  };

  const handleMove = async (targetParentId: string | null) => {
    if (!moving) return;
    const target = findFolder(targetParentId);
    if (target && isSelfOrDescendant(target.id, moving.id)) {
      Taro.showToast({ title: t('folders.move_self_error'), icon: 'none' });
      return;
    }
    try {
      await getRepo().moveFolder(moving.id, targetParentId);
      setFolders((prev) =>
        prev.map((f) =>
          f.id === moving.id
            ? {
                ...f,
                parentId: targetParentId,
                depth: target ? (target.depth ?? 1) + 1 : 1,
                branch: target ? (target.branch ?? null) : f.branch,
              }
            : f
        )
      );
      setMovingId(null);
      Taro.showToast({ title: t('folders.moved'), icon: 'success' });
    } catch (err) {
      if (online && isNetworkError(err)) {
        try {
          await enqueueOffline('PATCH', `/folders/${moving.id}`, { parentId: targetParentId });
          setFolders((prev) =>
            prev.map((f) =>
              f.id === moving.id
                ? {
                    ...f,
                    parentId: targetParentId,
                    depth: target ? (target.depth ?? 1) + 1 : 1,
                    branch: target ? (target.branch ?? null) : f.branch,
                  }
                : f
            )
          );
          setMovingId(null);
          Taro.showToast({ title: t('folders.queued_offline'), icon: 'none' });
          return;
        } catch {
          /* fallthrough */
        }
      }
      Taro.showToast({ title: t('folders.move_failed'), icon: 'none' });
    }
  };

  const darkClass = useThemeDarkClass();
  return (
    <>
      <ThemeVars />
      <View className={`page ${darkClass}`}>
        <View className="topbar topbar-center">
          <Text className="topbar-title">
            {moving ? t('folders.moving_title') : t('folders.title')}
          </Text>
        </View>

        {/* 移动模式：选择目标父级 */}
        {moving && (
          <ScrollView scrollY className="flex-1" enhanced enablePassive scrollAnchoring>
            <View className="settings-group">
              <Text className="settings-group-title">
                {t('folders.move_to', { name: moving.name })}
                {movingHasChildren ? t('folders.move_children_note') : ''}
              </Text>
              <View className="settings-row" onClick={() => void handleMove(null)}>
                <View className="settings-row-label">
                  <Text>{t('folders.top_level')}</Text>
                </View>
              </View>
              {!movingHasChildren &&
                moveTargets.map((f) => (
                  <View key={f.id} className="settings-row" onClick={() => void handleMove(f.id)}>
                    <View className="settings-row-label">
                      <Icon name={BRANCH_ICON[f.branch ?? 'work'] ?? 'folder'} size={16} />
                      <Text>{f.name}</Text>
                    </View>
                  </View>
                ))}
              <View className="settings-row" onClick={() => setMovingId(null)}>
                <View className="settings-row-label">
                  <Text className="text-muted">{t('folders.cancel_move')}</Text>
                </View>
              </View>
            </View>
          </ScrollView>
        )}

        {/* 常规模式：创建 + 列表 */}
        {!moving && (
          <>
            <View className="settings-group">
              <View className="folder-input-row">
                <FInput
                  className="folder-input"
                  placeholder={t('folders.input_placeholder')}
                  value={newName}
                  focus={nameFocus}
                  onBlur={() => setNameFocus(false)}
                  onInput={(e) => setNewName(e.detail.value)}
                  onConfirm={() => void handleCreate()}
                />
                <Text
                  className={`btn btn-sm${!newName.trim() ? ' btn-disabled' : ''}`}
                  onClick={() => void handleCreate()}
                >
                  {t('folders.add')}
                </Text>
              </View>

              {/* 创建位置：父级 chips（一级文件夹；二级不可再嵌套） */}
              <Text className="folder-create-label">{t('folders.create_in')}</Text>
              <View className="folder-chip-row">
                <Text
                  className={`folder-chip${parentSel === null ? ' folder-chip-active' : ''}`}
                  onClick={() => setParentSel(null)}
                >
                  {t('folders.top_level')}
                </Text>
                {parentCandidates.map((f) => (
                  <View
                    key={f.id}
                    className={`folder-chip${parentSel === f.id ? ' folder-chip-active' : ''}`}
                    onClick={() => setParentSel(f.id)}
                  >
                    <Icon name="folder" size={16} />
                    <Text>{f.name}</Text>
                  </View>
                ))}
              </View>

              {/* 新建图标选择 */}
              <Text className="folder-create-label">{t('folders.icon_label')}</Text>
              <View className="folder-chip-row">
                {FOLDER_ICONS.map((ic) => (
                  <View
                    key={ic}
                    className={`folder-chip${createIcon === ic ? ' folder-chip-active' : ''}`}
                    onClick={() => setCreateIcon(ic)}
                  >
                    <IconOrText value={ic} size={16} />
                  </View>
                ))}
              </View>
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
              {loading && folders.length === 0 && (
                <View className="loading">{t('common.loading')}</View>
              )}
              {!loading && folders.length === 0 && (
                <StatePlate illust="empty-scope" tone="guide" title={t('folders.empty')} />
              )}
              {/* 目录树：顶层 + 已展开层的子文件夹；行内 加/改/移入子目录/删 四个动作图标（对齐安卓端） */}
              {treeRows.map((f) => {
                const children = folders.filter((x) => x.parentId === f.id);
                const hasChildren = children.length > 0;
                const isExpanded = expanded.has(f.id);
                return (
                  <View
                    key={f.id}
                    className="settings-row folder-row"
                    style={{ paddingLeft: ((f.depth ?? 1) - 1) * 24 }}
                  >
                    <View
                      className="folder-row-main"
                      onClick={() => hasChildren && toggleExpanded(f.id)}
                    >
                      {hasChildren ? (
                        <Text className="folder-caret">{isExpanded ? '▼' : '▶'}</Text>
                      ) : null}
                      <View
                        className="folder-row-name"
                        style={{ display: 'flex', alignItems: 'center', gap: '8rpx' }}
                      >
                        <IconOrText value={f.icon || 'folder'} size={16} />
                        <Text
                          style={{
                            minWidth: 0,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {f.name}
                          {hasChildren ? ` (${children.length})` : ''}
                        </Text>
                      </View>
                    </View>
                    <View className="folder-row-actions">
                      {(f.depth ?? 1) < MAX_FOLDER_DEPTH && (
                        <Text
                          className="folder-row-btn"
                          onClick={() => {
                            // 选中父级 + 展开该行 + 聚焦输入框，明确反馈「在哪建」
                            setParentSel(f.id);
                            setExpanded((prev) => {
                              const next = new Set(prev);
                              next.add(f.id);
                              return next;
                            });
                            setNewName('');
                            setNameFocus(true);
                            Taro.showToast({
                              title: t('folders.create_in_toast', { name: f.name }),
                              icon: 'none',
                            });
                          }}
                        >
                          <Icon name="add" size={18} />
                        </Text>
                      )}
                      <Text className="folder-row-btn" onClick={() => void moveOrder(f, -1)}>
                        <Text>↑</Text>
                      </Text>
                      <Text className="folder-row-btn" onClick={() => void moveOrder(f, 1)}>
                        <Text>↓</Text>
                      </Text>
                      <Text
                        className="folder-row-btn"
                        onClick={() => {
                          setRenameTarget(f);
                          setRenameText(f.name);
                          setRenameIcon(f.icon || 'folder');
                        }}
                      >
                        <Icon name="pencil" size={16} />
                      </Text>
                      <Text className="folder-row-btn" onClick={() => setMovingId(f.id)}>
                        <Icon name="folder" size={16} />
                      </Text>
                      <Text className="folder-row-btn" onClick={() => void handleDelete(f)}>
                        <Icon name="trash" size={16} />
                      </Text>
                    </View>
                  </View>
                );
              })}
            </ScrollView>
          </>
        )}
        {/* 重命名弹层（页面内实现，双端一致） */}
        {renameTarget && (
          <View className="modal-mask" onClick={() => setRenameTarget(null)}>
            <View className="modal-card" onClick={(e) => e.stopPropagation()}>
              <Text className="modal-title">{t('folders.rename_title')}</Text>
              <Input
                className="input"
                value={renameText}
                focus
                onInput={(e) => setRenameText(e.detail.value)}
                onConfirm={() => void submitRename()}
              />
              <Text className="folder-create-label">{t('folders.icon_label')}</Text>
              <View className="folder-chip-row">
                {FOLDER_ICONS.map((ic) => (
                  <View
                    key={ic}
                    className={`folder-chip${renameIcon === ic ? ' folder-chip-active' : ''}`}
                    onClick={() => setRenameIcon(ic)}
                  >
                    <IconOrText value={ic} size={16} />
                  </View>
                ))}
              </View>
              <View className="row gap-m">
                <View className="btn btn-ghost flex-1" onClick={() => setRenameTarget(null)}>
                  {t('common.cancel')}
                </View>
                <View
                  className={`btn flex-1${!renameText.trim() ? ' btn-disabled' : ''}`}
                  onClick={() => void submitRename()}
                >
                  {t('common.confirm')}
                </View>
              </View>
            </View>
          </View>
        )}
      </View>
    </>
  );
}
