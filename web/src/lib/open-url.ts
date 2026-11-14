/**
 * 打开外部 URL：Tauri 下走 opener 插件（系统默认浏览器），Web 下走 window.open。
 *
 * 此前 AboutDialog 与 ProjectInfoPanel 各存一份完全相同的实现，还各自
 * `window as unknown as { ... }` 读桥；收拢到这里并改用 shared 的
 * getWindowBridge()，桥名或签名变化只会在这一处报出来。
 */
import { getWindowBridge } from '@dustnote/shared';
import { isTauri } from './platform';

export async function openExternalUrl(url: string): Promise<void> {
  const openUrlFn = getWindowBridge().__dustnoteOpenUrl;
  if (isTauri() && openUrlFn) {
    try {
      await openUrlFn(url);
      return;
    } catch {
      // opener 插件失败时回退到 window.open
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}
