import type { CSSProperties } from 'react';
import { useI18n } from '@/i18n';
import { cn } from '@/utils/cn';

export type ProgressTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info';

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

export interface ProgressBarProps {
  /** Current value in `0..max` (default max 100). `null` renders an indeterminate sliding bar. */
  value?: number | null;
  /** Upper bound of `value` (default 100). */
  max?: number;
  tone?: ProgressTone;
  size?: 'sm' | 'md';
  /** Accessible name for the progressbar. */
  label?: string;
  showValue?: boolean;
  className?: string;
}

/**
 * Determinate / indeterminate progress bar. When `value` is null the bar is
 * indeterminate (`aria-valuetext` instead of `aria-valuenow`).
 */
export function ProgressBar({
  value,
  max = 100,
  tone = 'accent',
  size = 'md',
  label,
  showValue = false,
  className,
}: ProgressBarProps) {
  const { t } = useI18n();
  const safeMax = Number.isFinite(max) && max > 0 ? max : 100;
  const indeterminate =
    value === null || value === undefined || (typeof value === 'number' && Number.isNaN(value));
  const percent = indeterminate ? 0 : clampPercent((value / safeMax) * 100);

  return (
    <div
      className={cn('ui-progress', `ui-progress--${size}`, `ui-progress--${tone}`, className)}
      role="progressbar"
      aria-label={label ?? t('ui.progress')}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : Math.round(percent)}
      aria-valuetext={indeterminate ? t('ui.indeterminate') : undefined}
    >
      <div className="ui-progress__track">
        {indeterminate ? (
          <span className="ui-progress__indeterminate" />
        ) : (
          <span
            className="ui-progress__fill"
            style={{ width: `${percent}%` } as CSSProperties}
          />
        )}
      </div>
      {showValue && !indeterminate ? (
        <span className="ui-progress__value" aria-hidden="true">
          {Math.round(percent)}%
        </span>
      ) : null}
    </div>
  );
}

export interface RatioRingProps {
  /** 0–100; `null` shows an empty track and a dash. */
  value: number | null;
  size?: number;
  strokeWidth?: number;
  tone?: ProgressTone;
  label?: string;
  className?: string;
}

/**
 * Small circular ratio indicator. Shows the percentage in the centre for
 * sizes >= 36px; `label` is its accessible name.
 */
export function RatioRing({
  value,
  size = 48,
  strokeWidth = 5,
  tone = 'accent',
  label,
  className,
}: RatioRingProps) {
  const { t } = useI18n();
  const safeSize = Number.isFinite(size) && size > 0 ? size : 48;
  const safeStroke = Number.isFinite(strokeWidth) && strokeWidth > 0 ? Math.min(strokeWidth, safeSize / 2) : 5;
  const radius = (safeSize - safeStroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const known = value !== null && Number.isFinite(value);
  const percent = known ? clampPercent(value) : 0;
  const dash = (percent / 100) * circumference;
  const center = safeSize / 2;
  const showText = safeSize >= 36;
  const fontSize = Math.max(9, Math.min(16, Math.round(safeSize * 0.24)));

  return (
    <span
      className={cn('ui-ring', `ui-ring--${tone}`, className)}
      role="progressbar"
      aria-label={label ?? t('ui.progress')}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={known ? Math.round(percent) : undefined}
      aria-valuetext={known ? undefined : t('ui.indeterminate')}
      style={{ width: safeSize, height: safeSize }}
    >
      <svg
        width={safeSize}
        height={safeSize}
        viewBox={`0 0 ${safeSize} ${safeSize}`}
        aria-hidden="true"
        focusable="false"
      >
        <circle
          className="ui-ring__track"
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          strokeWidth={safeStroke}
        />
        {known && dash > 0 ? (
          <circle
            className="ui-ring__arc"
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            strokeWidth={safeStroke}
            strokeLinecap="round"
            strokeDasharray={`${dash} ${circumference - dash}`}
            transform={`rotate(-90 ${center} ${center})`}
          />
        ) : null}
      </svg>
      {showText ? (
        <span className="ui-ring__text" style={{ fontSize }} aria-hidden="true">
          {known ? `${Math.round(percent)}%` : '—'}
        </span>
      ) : null}
    </span>
  );
}
