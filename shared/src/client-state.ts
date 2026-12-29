/**
 * 跨端功能配置与操作状态（服务端 GET/PATCH /api/v1/client-state）
 *
 * 两类数据统一存服务端（每用户一份文档，version 单调递增用于乐观锁）：
 * - settings：功能开关（allowScreenshot 允许截屏、diagnosticsEnabled 诊断上报、reducedMotion 降低动效…）
 * - state：操作状态（当前打开笔记 openNoteId、正在编辑的笔记 editingNoteId、editing、openFolderId…）
 *
 * 任何一端（含服务端管理台）修改后立即上传；其他端通过 WS `state_changed` 通知或
 * 启动/重连时拉取，保证多端一致。本模块提供纯函数契约：合并、补丁归一与冲突重放。
 */

export type ClientSettingValue = boolean | string | number | null;
export type ClientOperationStateValue = string | boolean | number | null;

export interface ClientSettings {
  /** 允许截屏（桌面 content protection / Android FLAG_SECURE 开关） */
  allowScreenshot?: boolean;
  /** 是否启用诊断上报 */
  diagnosticsEnabled?: boolean;
  /** 降低动效 */
  reducedMotion?: boolean;
  /** 可扩展开关（未知键原样保留，服务端按值类型校验） */
  [key: string]: ClientSettingValue | undefined;
}

export interface ClientOperationState {
  /** 当前打开的笔记 id（null = 未打开） */
  openNoteId?: string | null;
  /** 正在编辑的笔记 id（只读预览时为 null） */
  editingNoteId?: string | null;
  /** 是否处于编辑态 */
  editing?: boolean;
  /** 当前文件夹筛选 */
  openFolderId?: string | null;
  /** 当前视图 */
  activeView?: string | null;
  /** 最近一次操作时间 */
  updatedAt?: string | null;
  /** 可扩展状态 */
  [key: string]: ClientOperationStateValue | undefined;
}

export interface ClientStateDoc {
  /** 文档版本（乐观锁；0 = 尚未落库） */
  version: number;
  /** 服务端最后更新时间（ISO） */
  updatedAt: string | null;
  /** 最后修改来源：设备 id / 'server' / 'admin' */
  updatedBy: string;
  settings: ClientSettings;
  state: ClientOperationState;
}

export interface ClientStatePatch {
  settings?: Record<string, ClientSettingValue | undefined>;
  state?: Record<string, ClientOperationStateValue | undefined>;
}

export const EMPTY_CLIENT_STATE: ClientStateDoc = {
  version: 0,
  updatedAt: null,
  updatedBy: 'server',
  settings: {},
  state: {},
};

/** 仅保留已定义字段的补丁（undefined 不参与合并） */
function definedEntries<T extends Record<string, unknown>>(
  input: T | undefined
): Array<[string, T[keyof T]]> {
  if (!input) return [];
  const out: Array<[string, T[keyof T]]> = [];
  for (const [k, v] of Object.entries(input)) {
    if (v !== undefined) out.push([k, v as T[keyof T]]);
  }
  return out;
}

/**
 * 把补丁叠加到文档（本地乐观更新 / 冲突重放用）。
 * - settings 中值为 null 表示删除该开关
 * - state 中 null 是有效值（如 openNoteId: null 表示关闭笔记）
 * 不修改 version/updatedAt/updatedBy（由服务端确认后更新）。
 */
export function applyClientStatePatch(
  doc: ClientStateDoc,
  patch: ClientStatePatch
): ClientStateDoc {
  const settings: ClientSettings = { ...doc.settings };
  for (const [k, v] of definedEntries(patch.settings)) {
    if (v === null) delete settings[k];
    else settings[k] = v;
  }
  const state: ClientOperationState = { ...doc.state };
  for (const [k, v] of definedEntries(patch.state)) {
    state[k] = v;
  }
  return { ...doc, settings, state };
}

/** 补丁是否含实际字段（用于无变更时跳过上传） */
export function hasClientStatePatch(patch: ClientStatePatch): boolean {
  return definedEntries(patch.settings).length > 0 || definedEntries(patch.state).length > 0;
}

/** 合并两个补丁：后者覆盖前者（同字段后写胜出） */
export function mergeClientStatePatches(
  first: ClientStatePatch,
  second: ClientStatePatch
): ClientStatePatch {
  const settings: Record<string, ClientSettingValue | undefined> = {};
  const state: Record<string, ClientOperationStateValue | undefined> = {};
  for (const [k, v] of definedEntries(first.settings)) settings[k] = v;
  for (const [k, v] of definedEntries(second.settings)) settings[k] = v;
  for (const [k, v] of definedEntries(first.state)) state[k] = v;
  for (const [k, v] of definedEntries(second.state)) state[k] = v;
  return { settings, state };
}

/** 本地快照与待上传补丁的持久化形状（离线缓存） */
export interface ClientStateCache {
  doc: ClientStateDoc;
  pending: ClientStatePatch;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isPrimitiveValue(v: unknown): v is string | number | boolean | null {
  return (
    v === null ||
    typeof v === 'string' ||
    typeof v === 'boolean' ||
    (typeof v === 'number' && Number.isFinite(v))
  );
}

function cleanRecord(input: unknown): Record<string, string | number | boolean | null> {
  if (!isPlainObject(input)) return {};
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(input)) {
    if (isPrimitiveValue(v)) out[k] = v;
  }
  return out;
}

/** 归一服务端/缓存返回的文档（缺字段/非法值容错，不抛错） */
export function normalizeClientStateDoc(raw: unknown): ClientStateDoc {
  if (!isPlainObject(raw)) return { ...EMPTY_CLIENT_STATE, settings: {}, state: {} };
  const versionRaw = raw.version;
  const version =
    typeof versionRaw === 'number' && Number.isInteger(versionRaw) && versionRaw >= 0
      ? versionRaw
      : 0;
  const updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : null;
  const updatedBy = typeof raw.updatedBy === 'string' && raw.updatedBy ? raw.updatedBy : 'server';
  return {
    version,
    updatedAt,
    updatedBy,
    settings: cleanRecord(raw.settings) as ClientSettings,
    state: cleanRecord(raw.state) as ClientOperationState,
  };
}

/** 归一缓存（含离线待上传补丁） */
export function normalizeClientStateCache(raw: unknown): ClientStateCache | null {
  if (!isPlainObject(raw)) return null;
  if (!('doc' in raw)) return null;
  const doc = normalizeClientStateDoc(raw.doc);
  const pendingRaw = raw.pending;
  const pending: ClientStatePatch = {
    settings: cleanRecord(isPlainObject(pendingRaw) ? pendingRaw.settings : undefined),
    state: cleanRecord(isPlainObject(pendingRaw) ? pendingRaw.state : undefined),
  };
  return { doc, pending };
}
