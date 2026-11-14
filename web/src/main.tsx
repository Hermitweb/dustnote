import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { isTauri, isProduction } from './lib/platform';
import { initSentry, captureException, Sentry } from './lib/sentry';
import { installErrorReporter } from './lib/error-reporter';
import { canRegisterServiceWorker } from './lib/env';
import { CARD_BTN_PRIMARY, StatePlate } from './components/StatePlate';
import i18n from './lib/i18n';
import './index.css';

// Sentry 初始化（必须在 React 渲染之前；未配置 DSN 时为 no-op）
initSentry();
// 自托管错误上报（P0-4）：不依赖 Sentry DSN，错误摘要回用户自己的服务器；
// 与下方 Sentry 监听并存，共享 localStorage 禁用开关（设置页可关）
installErrorReporter();

// 设置平台标识（供 CSS 选择器和 JS 判断使用）
document.documentElement.dataset.platform = isTauri() ? 'desktop' : 'web';
document.documentElement.dataset.env = isProduction() ? 'production' : 'development';

// 桌面端：禁用浏览器/webview 默认右键菜单（生产+开发环境均禁用，让应用更像原生软件）
// 但在可编辑元素（input/textarea/contenteditable）中保留右键菜单，
// 否则用户无法使用"剪切/复制/粘贴/全选"等编辑功能。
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
          <div className="w-full max-w-md rounded-xl border border-surface-border bg-surface-card p-8 text-center shadow-xl">
            <StatePlate
              size="card"
              illust="error"
              tone="danger"
              title={i18n.t('error_boundary.title')}
              hint={
                import.meta.env.PROD
                  ? i18n.t('error_boundary.auto_reported')
                  : (error as Error).message
              }
              actions={
                <button onClick={() => location.reload()} className={CARD_BTN_PRIMARY}>
                  {i18n.t('error_boundary.reload')}
                </button>
              }
            />
          </div>
        </div>
      )}
    >
      <App />
    </Sentry.ErrorBoundary>
  </StrictMode>
);

// 注册 Service Worker（仅安全上下文；HTTP 直连时 SW/PWA 离线不可用）
// 原先写在 index.html 的内联 <script> 里，会被 nginx CSP（script-src 'self'）拦截，故移到这里
if (canRegisterServiceWorker) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch((err) => {
      console.warn('[SW] registration failed:', err);
    });
  });
}
