import type { ReactNode } from 'react';
import { cn } from '@/utils/cn';
import { EmptyState, Skeleton } from '@/components/ui';

export interface ChartCardProps {
  title: ReactNode;
  icon?: ReactNode;
  value?: ReactNode;
  valueLabel?: ReactNode;
  empty?: boolean;
  emptyText?: string;
  emptyAction?: ReactNode;
  loading?: boolean;
  actions?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  className?: string;
}

/**
 * Card frame used by the server metrics dashboard and probe charts: title +
 * current value header, chart body, optional footer hints. Keeps the height
 * stable between loading / empty / data states so the chart area never jumps.
 */
export function ChartCard({
  title,
  icon,
  value,
  valueLabel,
  empty = false,
  emptyText,
  emptyAction,
  loading = false,
  actions,
  children,
  footer,
  className,
}: ChartCardProps) {
  const showSkeleton = loading && empty && !children;
  return (
    <section className={cn('srv-chart-card', className)} data-empty={empty || undefined}>
      <header className="srv-chart-card__head">
        <div className="srv-chart-card__title">
          {icon ? <span className="srv-chart-card__icon" aria-hidden="true">{icon}</span> : null}
          <h3 className="srv-chart-card__heading">{title}</h3>
        </div>
        {value !== undefined && value !== null ? (
          <div className="srv-chart-card__value">
            <span className="srv-chart-card__value-main u-tabular">{value}</span>
            {valueLabel ? <span className="srv-chart-card__value-label">{valueLabel}</span> : null}
          </div>
        ) : null}
        {actions ? <div className="srv-chart-card__actions">{actions}</div> : null}
      </header>
      <div className="srv-chart-card__body">
        {showSkeleton ? (
          <Skeleton height="100%" radius="sm" className="srv-chart-card__skeleton" />
        ) : empty ? (
          <div className="srv-chart-card__empty">
            <EmptyState compact title={emptyText ?? '—'} action={emptyAction} />
          </div>
        ) : (
          children
        )}
      </div>
      {footer ? <footer className="srv-chart-card__footer">{footer}</footer> : null}
    </section>
  );
}

export default ChartCard;
