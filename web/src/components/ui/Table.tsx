import { useEffect, useRef, type ComponentPropsWithRef, type CSSProperties, type ReactNode } from 'react';
import { cn } from '@/utils/cn';

export interface TableProps extends Omit<ComponentPropsWithRef<'table'>, 'className'> {
  /**
   * Wraps the table in `.ui-table-wrap` (surface, border, radius, internal
   * scroll). Defaults to true. Pass `wrapClassName="fill-scroll"` so the table
   * owns the remaining height of a flex column.
   */
  wrapped?: boolean;
  stickyHeader?: boolean;
  density?: 'md' | 'sm';
  wrapClassName?: string;
  wrapStyle?: CSSProperties;
  className?: string;
  children?: ReactNode;
}

/**
 * Semantic table with internal scrolling (never page scroll). Thin wrapper so
 * pages can keep using `thead`/`tbody`/`tr`/`th`/`td` directly.
 */
export function Table({
  wrapped = true,
  stickyHeader = false,
  density = 'md',
  wrapClassName,
  wrapStyle,
  className,
  children,
  ...tableProps
}: TableProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!wrapped || !el) return;

    const update = () => {
      const canLeft = el.scrollLeft > 1;
      const canRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      if (canLeft) el.dataset.scrollLeft = 'true';
      else delete el.dataset.scrollLeft;
      if (canRight) el.dataset.scrollRight = 'true';
      else delete el.dataset.scrollRight;
    };

    update();
    el.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);

    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(update);
      observer.observe(el);
      if (el.firstElementChild) observer.observe(el.firstElementChild);
    }

    return () => {
      el.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      observer?.disconnect();
    };
  }, [wrapped]);

  const table = (
    <table
      {...tableProps}
      className={cn(
        'ui-table',
        `ui-table--${density}`,
        stickyHeader && 'ui-table--sticky',
        className,
      )}
    >
      {children}
    </table>
  );
  if (!wrapped) return table;
  return (
    <div ref={wrapRef} className={cn('ui-table-wrap', wrapClassName)} style={wrapStyle}>
      {table}
    </div>
  );
}

export interface TableEmptyRowProps {
  colSpan: number;
  children: ReactNode;
  className?: string;
}

/** Convenience `<tr><td colSpan>` for an empty/loading row inside a Table. */
export function TableEmptyRow({ colSpan, children, className }: TableEmptyRowProps) {
  return (
    <tr className={cn('ui-table__empty-row', className)}>
      <td colSpan={colSpan}>{children}</td>
    </tr>
  );
}
