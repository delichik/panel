import type { ComponentPropsWithRef, CSSProperties, ReactNode } from 'react';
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
    <div className={cn('ui-table-wrap', wrapClassName)} style={wrapStyle}>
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
