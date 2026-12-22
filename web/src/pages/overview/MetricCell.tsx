import type { LucideIcon } from '@/icons';
import { ProgressBar } from '@/components/ui';
import { percentTone } from './model';
import HistoryStrip from './HistoryStrip';
import type { HistoryKind } from './model';

export type MetricValueTone = 'neutral' | 'success' | 'warning' | 'danger';

export interface MetricCellProps {
  label: string;
  icon?: LucideIcon;
  text: string;
  tone?: MetricValueTone;
  muted?: boolean;
  /** Probe-source placeholders render a dashed strip instead of history. */
  placeholder?: boolean;
  plain?: boolean;
  hint?: string;
  ariaLabel: string;
  kind?: HistoryKind;
  history?: Array<number | null>;
  /** Warning threshold from facility config; only the history strip uses it. */
  threshold?: number | null;
  percent?: number | null;
}

const valueToneClass: Record<MetricValueTone, string> = {
  neutral: 'ov-metric__value--neutral',
  success: 'ov-metric__value--success',
  warning: 'ov-metric__value--warning',
  danger: 'ov-metric__value--danger',
};

export function MetricCell({
  label,
  icon: Icon,
  text,
  tone = 'neutral',
  muted = false,
  placeholder = false,
  plain = false,
  hint,
  ariaLabel,
  kind,
  history,
  threshold,
  percent,
}: MetricCellProps) {
  return (
    <div className={`ov-metric${muted ? ' ov-metric--muted' : ''}`} data-testid="metric-cell">
      <div className="ov-metric__head">
        <span className="ov-metric__label">
          {Icon ? <Icon size={14} className="ov-metric__icon" aria-hidden="true" /> : null}
          <span className="ov-metric__label-text">{label}</span>
        </span>
        <span
          className={`ov-metric__value ${valueToneClass[muted ? 'neutral' : tone]}`}
          title={hint}
          data-testid="metric-value"
        >
          {text}
        </span>
      </div>
      {plain ? null : placeholder || (muted && (!history || history.every((point) => point === null))) ? (
        <div
          className="ov-metric__placeholder"
          role="img"
          aria-label={ariaLabel}
          data-testid="metric-placeholder"
        />
      ) : kind ? (
        <HistoryStrip kind={kind} values={history ?? []} label={ariaLabel} threshold={threshold} />
      ) : (
        <ProgressBar
          value={percent ?? 0}
          size="sm"
          tone={percentTone(percent ?? null) ?? 'accent'}
          label={ariaLabel}
        />
      )}
    </div>
  );
}

export default MetricCell;
