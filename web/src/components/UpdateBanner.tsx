/**
 * 更新提示：L2 强提示 / L3 软提示
 *
 * L2: 建议尽快升级（发布超 14 天）
 * L3: 有新版本可用（发布未满 14 天）
 */

import type { CheckUpdateResult } from '@dustnote/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from './Icon';

export function UpdateBanner({ result }: { result: CheckUpdateResult }) {
  const { t } = useTranslation();
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;

  // 服务端静态清单当前只产出 desktop/android 产物，web 平台没有 artifacts.web；
  // 缺下载地址时回落 release 变更日志链接，避免 L2/L3 提示永远被 url 判空吞掉
  const url =
    result.updateUrl ??
    result.manifest?.latest?.artifacts?.web?.url ??
    result.manifest?.latest?.changelogUrl;
  if (!url) return null;

  const version = result.manifest?.latest?.version;
  const level = result.forceLevel;

  // 仅 L2（强提示）和 L3（软提示）显示 banner
  if (level !== 'L2_strong_prompt' && level !== 'L3_soft_prompt') return null;

  return (
    <div className="fixed inset-x-0 bottom-4 z-40 mx-auto max-w-2xl px-4">
      <div className="flex items-center gap-3 rounded-xl border border-surface-border bg-surface-card px-4 py-3 shadow-lg">
        <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-accent-soft/60 text-lg">
          <Icon name="sparkle" size={16} />
        </div>
        <div className="flex-1">
          <div className="text-sm font-semibold text-surface-fg">
            {t('update.new_version', { version })}
          </div>
          {level === 'L2_strong_prompt' && (
            <div className="text-xs text-text-secondary">{t('update.suggest_upgrade')}</div>
          )}
          {level === 'L3_soft_prompt' && (
            <div className="text-xs text-text-secondary">{t('update.available')}</div>
          )}
        </div>
        <a
          href={url}
          className="rounded-lg bg-accent-strong px-3 py-1.5 text-xs font-semibold text-accent-strong-on transition-colors hover:bg-accent-strong-hover"
        >
          {t('update.now')}
        </a>
        <button
          onClick={() => setDismissed(true)}
          className="rounded-lg p-1.5 text-text-tertiary transition-colors hover:bg-surface-1 hover:text-text-secondary"
          aria-label={t('common.close')}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
    </div>
  );
}
