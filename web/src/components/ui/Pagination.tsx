import { ChevronLeft, ChevronRight } from '@/icons';
import { useI18n } from '@/i18n';
import { cn } from '@/utils/cn';
import { Button } from './Button';
import { Select } from './Input';

export interface PaginationProps {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  /** When provided, renders the page-size select. */
  onPageSizeChange?: (pageSize: number) => void;
  pageSizeOptions?: number[];
  disabled?: boolean;
  className?: string;
}

/**
 * Range summary (`from–to of total`) + prev/next + optional page-size select.
 * Out-of-range page values are clamped for display; `onPageChange` is only
 * called when the target differs from the current page.
 */
export function Pagination({
  page,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions,
  disabled = false,
  className,
}: PaginationProps) {
  const { t } = useI18n();
  const safeTotal = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
  const safePageSize = Number.isFinite(pageSize) && pageSize > 0 ? Math.floor(pageSize) : 1;
  const pageCount = Math.max(1, Math.ceil(safeTotal / safePageSize));
  const current = Math.min(pageCount, Math.max(1, Number.isFinite(page) ? Math.floor(page) : 1));
  const from = safeTotal === 0 ? 0 : (current - 1) * safePageSize + 1;
  const to = Math.min(safeTotal, current * safePageSize);
  const options = Array.from(
    new Set([...(pageSizeOptions ?? [10, 20, 50]), safePageSize].filter((n) => n > 0)),
  ).sort((a, b) => a - b);

  return (
    <nav className={cn('ui-pagination', className)} aria-label={t('ui.pagination.nav')}>
      <p className="ui-pagination__summary" aria-live="polite">
        {t('v3.pagination.range', { from, to, total: safeTotal })}
      </p>
      <div className="ui-pagination__controls">
        {onPageSizeChange ? (
          <label className="ui-pagination__size">
            <span className="ui-pagination__size-label">{t('v3.pagination.rowsPerPage')}</span>
            <span className="ui-pagination__size-select">
              <Select
                className="ui-pagination__select"
                value={safePageSize}
                disabled={disabled}
                aria-label={t('ui.pagination.rowsPerPage')}
                onChange={(event) => {
                  const next = Number(event.target.value);
                  if (Number.isFinite(next) && next > 0) onPageSizeChange(next);
                }}
              >
                {options.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </Select>
            </span>
          </label>
        ) : null}
        <div className="ui-pagination__buttons">
          <Button
            variant="secondary"
            size="sm"
            disabled={disabled || current <= 1}
            onClick={() => {
              if (current > 1) onPageChange(current - 1);
            }}
          >
            <ChevronLeft aria-hidden="true" />
            {t('v3.pagination.previous')}
          </Button>
          <span className="ui-pagination__page" aria-hidden="true">
            {t('ui.pagination.pageOf', { page: current, pageCount })}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={disabled || current >= pageCount}
            onClick={() => {
              if (current < pageCount) onPageChange(current + 1);
            }}
          >
            {t('v3.pagination.next')}
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
      </div>
    </nav>
  );
}
