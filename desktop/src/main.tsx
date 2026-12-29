import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { isTauri, isProduction } from './lib/platform';
import { initSentry, captureException, Sentry } from './lib/sentry';
// 自托管错误上报（P0-4）：桌面入口独立于 web main.tsx，必须单独安装一次，
// 否则桌面端未捕获错误/拒绝永远不会回传用户自己的服务器
import { installErrorReporter } from '@dustnote/web/error-reporter';
// 崩溃兜底在 React 之外渲染，直接吃 web 的 i18n 实例（与 store/App 同一份，避免二次 init）
import i18n from '@dustnote/web/i18n';
import './index.css';

// Sentry 初始化（必须在 React 渲染之前；未配置 DSN 时为 no-op）
initSentry();
installErrorReporter();

// 设置平台标识（供 CSS 选择器和 JS 判断使用）
document.documentElement.dataset.platform = isTauri() ? 'desktop' : 'web';
document.documentElement.dataset.env = isProduction() ? 'production' : 'development';

// 桌面端：禁用浏览器/webview 默认右键菜单（生产+开发环境均禁用，让应用更像原生软件）
// 三重防御：window + document 双监听（capture 阶段），与 Rust eval 注入的 document 级防护互补。
// 必须保留 INPUT/TEXTAREA/contentEditable 例外（M17）：capture 阶段无条件
// preventDefault 曾把编辑器内右键剪切/复制/粘贴全部禁掉——web 版修了,桌面入口漏同步。
if (isTauri()) {
  const contextMenuHandler = (e: MouseEvent) => {
    const target = e.target as HTMLElement;
    if (
      target &&
      (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
    ) {
      return; // 允许编辑元素的右键菜单
    }
    e.preventDefault();
  };
  window.addEventListener('contextmenu', contextMenuHandler, { capture: true });
  document.addEventListener('contextmenu', contextMenuHandler, { capture: true });
}

// 桌面端：拦截浏览器默认快捷键（Ctrl+O 打开文件、Ctrl+P 打印）
if (isTauri()) {
  window.addEventListener(
    'keydown',
    (e) => {
      // 防御：部分浏览器插件派发的合成事件没有 key 属性
      if ((e.ctrlKey || e.metaKey) && ['o', 'p'].includes(e.key?.toLowerCase() ?? '')) {
        e.preventDefault();
      }
    },
    { capture: true }
  );
}

// 全局未捕获错误 & Promise 拒绝 → Sentry（未初始化时 captureException 为 no-op）
window.addEventListener('error', (e) => {
  captureException(e.error ?? e.message);
});
window.addEventListener('unhandledrejection', (e) => {
  captureException(e.reason);
});

const root = document.getElementById('root');
if (!root) throw new Error('root element not found');

createRoot(root).render(
  <StrictMode>
    <Sentry.ErrorBoundary
      fallback={({ error }) => (
        <div className="flex h-full items-center justify-center bg-surface-bg p-6">
          <div className="w-full max-w-md rounded-2xl border border-surface-border bg-surface-card p-8 text-center shadow-xl">
            <div className="mb-4 text-4xl">💥</div>
            <h2 className="mb-2 text-lg font-semibold text-surface-fg">
              {i18n.t('error_boundary.title')}
            </h2>
            <p className="mb-4 text-sm text-surface-muted">
              {import.meta.env.PROD
                ? i18n.t('error_boundary.auto_reported')
                : (error as Error).message}
            </p>
            <button
              onClick={() => location.reload()}
              className="rounded-lg bg-accent-strong px-4 py-2 text-sm font-semibold text-accent-strong-on hover:bg-accent-strong/90"
            >
              {i18n.t('error_boundary.reload')}
            </button>
          </div>
        </div>
      )}
    >
      <App />
    </Sentry.ErrorBoundary>
  </StrictMode>
);
