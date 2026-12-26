/**
 * 样式化确认对话框 — 替换原生 confirm() 弹窗
 *
 * 原生 confirm() 在 Tauri 桌面端可能阻塞主线程或样式不一致，
 * 此组件提供统一的 modal 确认弹窗，支持异步确认。
 */

import { useTranslation } from 'react-i18next';
import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface Props {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'default';
  /** 确认按钮禁用：用于「必须键入确认串」这类防手滑场景 */
  confirmDisabled?: boolean;
  /** 消息下方的附加控件（如确认串输入框） */
  children?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  cancelLabel,
  variant = 'default',
  confirmDisabled = false,
  children,
  onConfirm,
  onCancel,
}: Props) {
  const { t } = useTranslation();

  // a11y + UX: Esc 关闭（与点击遮罩一致）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  /**
   * 为什么挂到 body：宿主可能是 `glass-1`/`glass-2`（backdrop-filter）容器，而
   * backdrop-filter 会给 `position: fixed` 的后代造出新的包含块——直接嵌在里面的
   * 遮罩会被裁到宿主的盒子大小。实测形态：侧栏（216px）里的「删除文件夹」确认框
   * 被压成一条竖条贴在左侧栏里。RailLabelTip 头注释记的是同一类事故，做法一致。
   */
  return createPortal(
    <div
      className="fixed inset-0 z-confirm flex items-center justify-center scrim p-4 backdrop-blur-[2px] sm:p-6"
      onClick={onCancel}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
    >
      <div
        className="w-full max-w-sm rounded-xl bg-surface-card p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="confirm-dialog-title" className="mb-2 text-sm font-semibold text-surface-fg">
          {title}
        </h3>
        <p className="mb-4 text-sm text-surface-muted">{message}</p>
        {children}
        <div className="flex gap-2">
          <button
            onClick={onCancel}
            className="flex-1 rounded-lg border border-surface-border px-4 py-2 text-sm text-surface-fg hover:bg-surface-bg"
          >
            {cancelLabel ?? t('common.cancel')}
          </button>
          <button
            onClick={onConfirm}
            disabled={confirmDisabled}
            className={`flex-1 rounded-lg px-4 py-2 text-sm font-semibold text-on-danger-solid transition-colors ${
              variant === 'danger'
                ? 'bg-danger-solid hover:bg-danger-solid-hover'
                : 'bg-accent-strong hover:bg-accent-strong-hover'
            }`}
          >
            {confirmLabel ?? t('common.confirm')}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
