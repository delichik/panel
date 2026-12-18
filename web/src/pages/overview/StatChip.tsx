import type { LucideIcon } from '@/icons';
import { Skeleton } from '@/components/ui';

export type StatChipTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

export interface StatChipProps {
  label: string;
  value?: string | number;
  tone?: StatChipTone;
  icon?: LucideIcon;
  loading?: boolean;
}

const toneClass: Record<StatChipTone, string> = {
  neutral: 'ov-chip__value--neutral',
  success: 'ov-chip__value--success',
  warning: 'ov-chip__value--warning',
  danger: 'ov-chip__value--danger',
  info: 'ov-chip__value--info',
};

/**
 * Summary capsule KPI (label + value + optional semantic icon). Sits on the hero
 * surface only; it is not interactive and does not create another card layer.
 */
export function StatChip({ label, value = '—', tone = 'neutral', icon: Icon, loading = false }: StatChipProps) {
  return (
    <span className="ov-chip" data-testid="stat-chip">
      {Icon ? <Icon size={14} className="ov-chip__icon" aria-hidden="true" /> : null}
      <span className="ov-chip__label">{label}</span>
      {loading ? (
        <Skeleton width={28} height={16} className="ov-chip__skeleton" />
      ) : (
        <strong className={`ov-chip__value u-tabular ${toneClass[tone]}`}>{value}</strong>
      )}
    </span>
  );
}

export default StatChip;
