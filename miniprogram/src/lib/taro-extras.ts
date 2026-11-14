/**
 * Taro 基础库已提供、但 Taro 类型定义未跟上的方法，统一在这里声明形状。
 *
 * 存在的意义是把 `as unknown as` 收敛到一处：同一种绕过散落在多个页面时，
 * 类型定义一旦跟上（或基础库接口变化）要改多处，漏一处只能等运行时才发现。
 * 新 API 请优先查 Taro 类型是否已声明，确实缺失再收进来。
 */
import Taro from '@tarojs/taro';

/** showModal editable 输入框的返回体 */
export interface EditableModalResult {
  confirm: boolean;
  content?: string;
}

/** showModal 的 editable 输入框：运行时可用，Taro 类型未声明 */
export function showEditableModal(opts: {
  title: string;
  content?: string;
  placeholderText?: string;
  confirmText?: string;
  confirmColor?: string;
}): Promise<EditableModalResult> {
  return (
    Taro.showModal as unknown as (o: Record<string, unknown>) => Promise<EditableModalResult>
  )({
    ...opts,
    editable: true,
  });
}

/** UpdateManager 在 Taro 类型里缺 checkUpdate（微信基础库本身提供） */
interface UpdateManagerExtras {
  /** 主动触发一次版本检查；冷启动本就会自动检查，这里只是显式再触发 */
  checkUpdate?: () => void;
}

export function checkMiniProgramUpdate(um: Taro.UpdateManager): void {
  (um as unknown as UpdateManagerExtras).checkUpdate?.();
}
