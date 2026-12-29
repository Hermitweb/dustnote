/**
 * 文件夹管理页（目录结构范式 v2.5.5）
 *
 * 功能：
 * - 列出所有文件夹（按分支 + 深度缩进展示）
 * - 新建文件夹：顶层必选分支（业务·项目 / 个人·沉淀）；作为子文件夹时继承父分支
 * - 重命名 / 移动 / 删除（长按或点击行尾菜单）
 * - 深度封顶：最多两级（顶层=1 → 子文件夹=2），代码层拦截
 *
 * 范式规范见 docs/note-system-folder-structure-spec.md：
 * - 顶层二元隔离：work（业务·项目）/ personal（个人·沉淀）
 * - 子文件夹继承父分支，不可单独修改
 *
 * v2.0.0 双模式架构：通过 createRepository 工厂按模式分流
 * - standalone → LocalRepository（AsyncStorage）
 * - online     → RemoteRepository（封装 api）
 */

import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  View,
  FlatList,
  TouchableOpacity,
  RefreshControl,
  Alert,
  Modal,
  ScrollView,
} from 'react-native';
import { createSheet, useSpacing } from '../lib/typography';
import { Text } from '../components/Text';
import { FTextInput } from '../components/FTextInput';
import { useTranslation } from 'react-i18next';
import { useModeStore } from '../lib/mode-store';
import { createRepository } from '../lib/repository';
import { errorText } from '../lib/error-text';
import { useColors } from '../theme';
import { Icon, IconOrText } from '../components/Icon';
import { MAX_FOLDER_DEPTH, isIconName, type IconName } from '@dustnote/shared';
import { StatePlate } from '../components/StatePlate';
import { LONG_LIST_PERF } from '../lib/list-perf';

interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  icon: string | null;
  sortOrder: number;
  createdAt: string;
  depth?: number;
  branch?: 'work' | 'personal' | null;
}

const BRANCH_ICON: Record<string, IconName> = { work: 'briefcase', personal: 'archive' };

/** 文件夹可选图标（emoji 文本） */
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

export function FoldersScreen() {
  const { t } = useTranslation();
  const colors = useColors();
  const spacing = useSpacing();
  const mode = useModeStore((s) => s.mode);
  const modeInitialized = useModeStore((s) => s.initialized);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [newName, setNewName] = useState('');
  // 创建参数：父级（null=顶层）
  const [parentSel, setParentSel] = useState<string | null>(null);
  // 顶层文件夹分支（work / personal）
  const [branchSel, setBranchSel] = useState<'work' | 'personal'>('work');
  // 新建文件夹图标
  const [createIcon, setCreateIcon] = useState('folder');
  // 重命名 / 编辑 / 移动
  const [renaming, setRenaming] = useState<Folder | null>(null);
  const [renameText, setRenameText] = useState('');
  const [renameIcon, setRenameIcon] = useState('folder');
  const [renameBranch, setRenameBranch] = useState<'work' | 'personal'>('work');
  const [moving, setMoving] = useState<Folder | null>(null);
  // 行操作菜单（自定义 Modal，可 ✕ / 遮罩关闭）
  // 树形展开状态
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  // 创建 Repository（按当前模式分流）
  // mode 可能因 hydrated 延迟而短暂为 null，使用 ?? 'online' 兜底避免类型错误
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

  const load = useCallback(async () => {
    if (!modeInitialized) return;
    setRefreshing(true);
    try {
      const snapshot = await repo.loadAll();
      setFolders(snapshot.folders);
    } catch (err) {
      console.warn('加载文件夹失败', err);
    } finally {
      setRefreshing(false);
    }
  }, [repo, modeInitialized]);

  useEffect(() => {
    void load();
  }, [load]);

  // ---------- 工具 ----------

  const findFolder = (id: string | null) => (id ? folders.find((f) => f.id === id) : undefined);

  /** targetId 是否是 folderId 的后代（含自身） */
  const isSelfOrDescendant = (targetId: string, folderId: string): boolean => {
    let cur = findFolder(targetId);
    while (cur) {
      if (cur.id === folderId) return true;
      cur = findFolder(cur.parentId);
    }
    return false;
  };

  /** 可作为新建父级的文件夹：一级文件夹（depth<2） */
  const parentCandidates = folders.filter((f) => (f.depth ?? 1) < MAX_FOLDER_DEPTH);

  /** 可作为移动目标的文件夹：排除自身/后代 + 一级文件夹；含子文件夹的被移动项只能去顶层 */
  const moveTargets = useMemo(() => {
    if (!moving) return [];
    const hasChildren = folders.some((f) => f.parentId === moving.id);
    if (hasChildren) return [];
    return folders.filter(
      (f) => !isSelfOrDescendant(f.id, moving.id) && (f.depth ?? 1) < MAX_FOLDER_DEPTH
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moving, folders]);

  // ---------- 操作 ----------

  const handleCreate = async () => {
    const name = newName.trim();
    if (!name) return;
    const parent = findFolder(parentSel);
    if (parent && (parent.depth ?? 1) >= MAX_FOLDER_DEPTH) {
      Alert.alert(t('common.hint'), t('folders.depth_limit'));
      return;
    }
    try {
      const id = await repo.createFolder({
        name,
        parentId: parentSel,
        icon: createIcon,
        ...(parent ? {} : { branch: branchSel }),
      });
      setFolders((prev) => [
        ...prev,
        {
          id,
          name,
          parentId: parentSel,
          icon: createIcon,
          sortOrder: 0,
          createdAt: new Date().toISOString(),
          depth: parent ? (parent.depth ?? 1) + 1 : 1,
          branch: parent ? (parent.branch ?? null) : branchSel,
        },
      ]);
      setNewName('');
    } catch (err) {
      Alert.alert(t('folders.create_failed'), errorText(err));
    }
  };

  const handleDelete = (folder: Folder) => {
    Alert.alert(t('folders.delete'), `${folder.name}\n${t('folders.delete_confirm')}`, [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('folders.delete'),
        style: 'destructive',
        onPress: async () => {
          try {
            await repo.deleteFolder(folder.id);
            setFolders((prev) => prev.filter((f) => f.id !== folder.id));
          } catch (err) {
            Alert.alert(t('folders.delete_failed'), errorText(err));
          }
        },
      },
    ]);
  };

  // 行内 ➕ 的创建子文件夹 Modal（在该文件夹下新建）
  const [createModal, setCreateModal] = useState<{ parentId: string } | null>(null);
  const [createName, setCreateName] = useState('');

  const handleCreateIn = async () => {
    const name = createName.trim();
    if (!name || !createModal) return;
    try {
      const id = await repo.createFolder({ name, parentId: createModal.parentId });
      const parent = findFolder(createModal.parentId);
      setFolders((prev) => [
        ...prev,
        {
          id,
          name,
          parentId: createModal.parentId,
          icon: null,
          sortOrder: 0,
          createdAt: new Date().toISOString(),
          depth: parent ? (parent.depth ?? 1) + 1 : 1,
          branch: parent ? (parent.branch ?? null) : null,
        },
      ]);
      setCreateModal(null);
      setCreateName('');
    } catch (err) {
      Alert.alert(t('folders.create_failed'), errorText(err));
    }
  };

  const handleRename = async () => {
    if (!renaming) return;
    const name = renameText.trim();
    if (!name) return;
    const isTop = renaming.parentId === null;
    try {
      if (repo.updateFolder) {
        await repo.updateFolder(renaming.id, {
          name,
          icon: renameIcon,
          ...(isTop ? { branch: renameBranch } : {}),
        });
      } else {
        await repo.renameFolder(renaming.id, name);
      }
      setFolders((prev) =>
        prev.map((f) =>
          f.id === renaming.id
            ? { ...f, name, icon: renameIcon, ...(isTop ? { branch: renameBranch } : {}) }
            : isTop && f.parentId === renaming.id
              ? { ...f, branch: renameBranch }
              : f
        )
      );
      setRenaming(null);
    } catch (err) {
      Alert.alert(t('folders.rename_failed'), errorText(err));
    }
  };

  /** 同级文件夹排序：按 sortOrder 重排后与相邻项交换 */
  const moveOrder = async (folder: Folder, delta: -1 | 1) => {
    const siblings = folders
      .filter((f) => f.parentId === folder.parentId)
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
    const idx = siblings.findIndex((f) => f.id === folder.id);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= siblings.length) return;
    const reordered = siblings.slice();
    [reordered[idx], reordered[nextIdx]] = [reordered[nextIdx], reordered[idx]];
    try {
      for (let i = 0; i < reordered.length; i++) {
        const target = reordered[i];
        if (target.sortOrder === i) continue;
        if (repo.updateFolder) {
          await repo.updateFolder(target.id, { sortOrder: i });
        }
        setFolders((prev) => prev.map((f) => (f.id === target.id ? { ...f, sortOrder: i } : f)));
      }
    } catch (err) {
      Alert.alert(t('folders.sort_failed'), errorText(err));
      void load();
    }
  };

  const sortedFolders = useMemo(
    () =>
      folders
        .slice()
        .sort(
          (a, b) =>
            a.sortOrder - b.sortOrder ||
            a.createdAt.localeCompare(b.createdAt) ||
            a.name.localeCompare(b.name)
        ),
    [folders]
  );

  const handleMove = async (targetParentId: string | null) => {
    if (!moving) return;
    const target = findFolder(targetParentId);
    if (target && isSelfOrDescendant(target.id, moving.id)) {
      Alert.alert(t('folders.move_failed'), t('folders.invalid_target'));
      return;
    }
    try {
      await repo.moveFolder(moving.id, targetParentId);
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
      setMoving(null);
    } catch (err) {
      Alert.alert(t('folders.move_failed'), errorText(err));
    }
  };

  const styles = makeStyles(colors);

  return (
    <View style={styles.container}>
      {/* 新建栏：名称 + 父级 + 分支 */}
      <View style={styles.createBar}>
        <FTextInput
          style={styles.input}
          placeholder={t('folders.name_placeholder')}
          placeholderTextColor={colors.muted}
          value={newName}
          onChangeText={setNewName}
          onSubmitEditing={() => void handleCreate()}
          returnKeyType="done"
        />
        <TouchableOpacity
          style={[styles.createBtn, !newName.trim() && { opacity: 0.5 }]}
          onPress={() => void handleCreate()}
          disabled={!newName.trim()}
        >
          <Text style={styles.createBtnText}>+</Text>
        </TouchableOpacity>
      </View>

      {/* 创建位置：父级选择 */}
      <View style={styles.metaBar}>
        <Text style={styles.metaLabel}>{t('folders.create_in')}</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll}>
          <Chip
            label={`${t('folders.parent_top')}`}
            active={parentSel === null}
            onPress={() => setParentSel(null)}
            styles={styles}
          />
          {parentCandidates.map((f) => (
            <Chip
              key={f.id}
              label={`${f.name}`}
              active={parentSel === f.id}
              onPress={() => setParentSel(f.id)}
              styles={styles}
            />
          ))}
        </ScrollView>
      </View>

      {/* 顶层文件夹分支选择（子文件夹继承父分支） */}
      {parentSel === null ? (
        <View style={styles.metaBar}>
          <Text style={styles.metaLabel}>{t('folders.branch_label')}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll}>
            {(['work', 'personal'] as const).map((b) => (
              <Chip
                key={b}
                label={t(`folders.branch_${b}`)}
                active={branchSel === b}
                onPress={() => setBranchSel(b)}
                styles={styles}
              />
            ))}
          </ScrollView>
        </View>
      ) : null}

      {/* 新建图标选择 */}
      <View style={styles.metaBar}>
        <Text style={styles.metaLabel}>{t('folders.icon_label')}</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll}>
          {FOLDER_ICONS.map((ic) => (
            <Chip
              key={ic}
              label={ic}
              active={createIcon === ic}
              onPress={() => setCreateIcon(ic)}
              styles={styles}
            />
          ))}
        </ScrollView>
      </View>

      <FlatList
        data={sortedFolders.filter((f) => {
          // 树形：只显示顶层 + 已展开的子文件夹
          if ((f.depth ?? 1) === 1) return true;
          return f.parentId && expanded.has(f.parentId);
        })}
        keyExtractor={(item) => item.id}
        {...LONG_LIST_PERF}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load()} />}
        ListEmptyComponent={
          <StatePlate illust="empty-scope" tone="guide" title={t('folders.empty')} />
        }
        renderItem={({ item }) => {
          const hasChildren = folders.some((f) => f.parentId === item.id);
          const isExpanded = expanded.has(item.id);
          return (
            <View style={[styles.row, { paddingLeft: spacing(((item.depth ?? 1) - 1) * 20) }]}>
              {/* 点击行：有子文件夹则展开/折叠 */}
              <TouchableOpacity
                style={styles.rowMain}
                onPress={() =>
                  setExpanded((prev) => {
                    const next = new Set(prev);
                    if (next.has(item.id)) next.delete(item.id);
                    else next.add(item.id);
                    return next;
                  })
                }
              >
                {hasChildren ? (
                  <Text style={{ fontSize: 12, color: colors.muted, marginRight: 4 }}>
                    {isExpanded ? '▼' : '▶'}
                  </Text>
                ) : null}
                {item.icon ? (
                  <IconOrText value={item.icon} size={18} />
                ) : (
                  <Icon
                    name={BRANCH_ICON[item.branch ?? 'work'] ?? 'folder'}
                    size={18}
                    color={colors.muted}
                  />
                )}
                <Text style={styles.rowName} numberOfLines={1}>
                  {item.name}
                  {hasChildren ? ` (${folders.filter((f) => f.parentId === item.id).length})` : ''}
                </Text>
              </TouchableOpacity>
              {/* 行内操作：添加子文件夹 / 重命名 / 移动 / 删除 */}
              <TouchableOpacity
                style={styles.rowAction}
                onPress={() => {
                  setParentSel(item.id);
                  setCreateModal({ parentId: item.id });
                }}
                hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
              >
                <Icon name="add" size={16} color={colors.muted} />
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.rowAction}
                onPress={() => void moveOrder(item, -1)}
                hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                accessibilityLabel={t('folders.move_up')}
              >
                <Text style={styles.sortArrow}>↑</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.rowAction}
                onPress={() => void moveOrder(item, 1)}
                hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                accessibilityLabel={t('folders.move_down')}
              >
                <Text style={styles.sortArrow}>↓</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.rowAction}
                onPress={() => {
                  setRenaming(item);
                  setRenameText(item.name);
                  setRenameIcon(item.icon || 'folder');
                  setRenameBranch(item.branch ?? 'work');
                }}
                hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
              >
                <Icon name="pencil" size={16} color={colors.muted} />
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.rowAction}
                onPress={() => {
                  setMoving(item);
                }}
                hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
              >
                <Icon name="folder" size={16} color={colors.muted} />
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.rowAction}
                onPress={() => handleDelete(item)}
                hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
              >
                <Icon name="trash" size={16} color={colors.muted} />
              </TouchableOpacity>
            </View>
          );
        }}
        contentContainerStyle={{ paddingBottom: spacing(20) }}
      />

      {/* 重命名 Modal */}
      <Modal visible={renaming !== null} transparent animationType="fade">
        <TouchableOpacity style={styles.modalMask} onPress={() => setRenaming(null)}>
          <View style={styles.modalCard}>
            <View
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 12,
              }}
            >
              <Text style={styles.modalTitle}>{t('folders.rename_title')}</Text>
              <TouchableOpacity onPress={() => setRenaming(null)}>
                <Icon name="close" size={18} color={colors.muted} />
              </TouchableOpacity>
            </View>
            <FTextInput
              style={styles.input}
              value={renameText}
              onChangeText={setRenameText}
              autoFocus
              returnKeyType="done"
              onSubmitEditing={() => void handleRename()}
            />
            <Text style={styles.modalHint}>{t('folders.icon_label')}</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              {FOLDER_ICONS.map((ic) => (
                <Chip
                  key={ic}
                  label={ic}
                  active={renameIcon === ic}
                  onPress={() => setRenameIcon(ic)}
                  styles={styles}
                />
              ))}
            </ScrollView>
            {renaming?.parentId === null ? (
              <>
                <Text style={styles.modalHint}>{t('folders.branch_label')}</Text>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  {(['work', 'personal'] as const).map((b) => (
                    <Chip
                      key={b}
                      label={t(`folders.branch_${b}`)}
                      active={renameBranch === b}
                      onPress={() => setRenameBranch(b)}
                      styles={styles}
                    />
                  ))}
                </View>
              </>
            ) : null}
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.modalBtn} onPress={() => setRenaming(null)}>
                <Text style={styles.modalBtnCancel}>{t('common.cancel')}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalBtn, !renameText.trim() && { opacity: 0.5 }]}
                onPress={() => void handleRename()}
                disabled={!renameText.trim()}
              >
                <Text style={styles.modalBtnOk}>{t('common.confirm')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </TouchableOpacity>
      </Modal>

      {/* 移动 Modal：选择目标父级 */}
      <Modal visible={moving !== null} transparent animationType="fade">
        <TouchableOpacity style={styles.modalMask} onPress={() => setMoving(null)}>
          <View style={[styles.modalCard, { maxHeight: 420 }]}>
            <View
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 12,
              }}
            >
              <Text style={styles.modalTitle}>
                {t('folders.move_folder')}「{moving?.name}」
              </Text>
              <TouchableOpacity onPress={() => setMoving(null)}>
                <Icon name="close" size={18} color={colors.muted} />
              </TouchableOpacity>
            </View>
            {folders.some((f) => f.parentId === moving?.id) && (
              <Text style={styles.modalHint}>{t('folders.has_children_top_only')}</Text>
            )}
            <ScrollView style={{ maxHeight: 300 }}>
              <TouchableOpacity style={styles.moveRow} onPress={() => void handleMove(null)}>
                <Icon name="folder" size={18} color={colors.muted} />
                <Text style={styles.moveRowName}>{t('folders.parent_top')}</Text>
              </TouchableOpacity>
              {moveTargets.map((f) => (
                <TouchableOpacity
                  key={f.id}
                  style={styles.moveRow}
                  onPress={() => void handleMove(f.id)}
                >
                  <Icon
                    name={BRANCH_ICON[f.branch ?? 'work'] ?? 'folder'}
                    size={18}
                    color={colors.muted}
                  />
                  <Text style={styles.moveRowName}>{f.name}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        </TouchableOpacity>
      </Modal>
      {/* 行内 ➕ 的创建子文件夹 Modal */}
      <Modal visible={createModal !== null} transparent animationType="fade">
        <TouchableOpacity style={styles.modalMask} onPress={() => setCreateModal(null)}>
          <View style={styles.modalCard}>
            <View
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 12,
              }}
            >
              <Text style={styles.modalTitle} numberOfLines={1}>
                {t('folders.create_sub_title')}
              </Text>
              <TouchableOpacity onPress={() => setCreateModal(null)}>
                <Icon name="close" size={18} color={colors.muted} />
              </TouchableOpacity>
            </View>
            <FTextInput
              style={styles.input}
              value={createName}
              onChangeText={setCreateName}
              placeholder={t('folders.name_placeholder')}
              autoFocus
              returnKeyType="done"
              onSubmitEditing={() => void handleCreateIn()}
            />
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.modalBtn} onPress={() => setCreateModal(null)}>
                <Text style={styles.modalBtnCancel}>{t('common.cancel')}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalBtn, !createName.trim() && { opacity: 0.5 }]}
                onPress={() => void handleCreateIn()}
                disabled={!createName.trim()}
              >
                <Text style={styles.modalBtnOk}>{t('common.confirm')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </TouchableOpacity>
      </Modal>
    </View>
  );
}

function Chip({
  label,
  active,
  onPress,
  styles,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
  styles: ReturnType<typeof makeStyles>;
}) {
  return (
    <TouchableOpacity style={[styles.chip, active && styles.chipActive]} onPress={onPress}>
      {isIconName(label) ? (
        <IconOrText value={label} size={14} />
      ) : (
        <Text style={[styles.chipText, active && styles.chipTextActive]} numberOfLines={1}>
          {label}
        </Text>
      )}
    </TouchableOpacity>
  );
}

function makeStyles(c: ReturnType<typeof useColors>) {
  return createSheet({
    container: { flex: 1, backgroundColor: 'transparent' },
    createBar: {
      flexDirection: 'row',
      padding: 12,
      backgroundColor: c.card,
      borderBottomColor: c.border,
      borderBottomWidth: 1,
      gap: 8,
    },
    input: {
      flex: 1,
      backgroundColor: c.bg,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 12,
      fontSize: 15,
      minHeight: 48,
      color: c.fg,
      borderWidth: 1,
      borderColor: c.border,
    },
    createBtn: {
      width: 40,
      borderRadius: 8,
      backgroundColor: c.mint600,
      justifyContent: 'center',
      alignItems: 'center',
    },
    createBtnText: { color: c.onAccent, fontSize: 22, fontWeight: '300' },
    metaBar: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 12,
      paddingVertical: 8,
      backgroundColor: c.card,
      borderBottomColor: c.border,
      borderBottomWidth: 1,
      gap: 8,
    },
    metaLabel: { fontSize: 12, color: c.muted },
    chipScroll: { flex: 1 },
    chip: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: c.border,
      marginRight: 8,
    },
    chipActive: { backgroundColor: c.mint600, borderColor: c.mint600 },
    chipText: { fontSize: 12, color: c.fg },
    chipTextActive: { color: c.onAccent },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: c.card,
      marginHorizontal: 12,
      marginTop: 8,
      padding: 14,
      borderRadius: 8,
      borderColor: c.border,
      borderWidth: 1,
    },
    rowName: { flex: 1, fontSize: 15, color: c.fg },
    modalMask: {
      flex: 1,
      backgroundColor: c.scrim,
      justifyContent: 'center',
      padding: 24,
    },
    modalCard: {
      backgroundColor: c.card,
      borderRadius: 12,
      padding: 16,
      gap: 12,
    },
    modalTitle: { fontSize: 16, fontWeight: '600', color: c.fg },
    rowMain: { flex: 1, flexDirection: 'row', alignItems: 'center', minWidth: 0 },
    rowAction: { paddingHorizontal: 3 },
    sortArrow: { fontSize: 14, color: c.muted },
    modalHint: { fontSize: 12, color: c.muted },
    modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 12 },
    modalBtn: { paddingVertical: 6, paddingHorizontal: 12 },
    modalBtnCancel: { color: c.muted, fontSize: 14 },
    modalBtnOk: { color: c.mint600, fontSize: 14, fontWeight: '600' },
    moveRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 12,
      paddingHorizontal: 8,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    moveRowName: { fontSize: 15, color: c.fg, flex: 1 },
  });
}
