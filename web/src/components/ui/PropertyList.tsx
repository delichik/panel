import type { CSSProperties, ReactNode } from 'react';
import { cn } from '@/utils/cn';

export interface PropertyListItem {
  label: ReactNode;
  value: ReactNode;
  /** Render the value in the monospace face (IDs, paths, hosts…). */
  mono?: boolean;
  /** Span the full row regardless of the column count. */
  wide?: boolean;
}

export interface PropertyListProps {
  items: PropertyListItem[];
  /** Number of label/value pairs per row on desktop (default 2). */
  columns?: 1 | 2 | 3;
  className?: string;
}

/**
 * Definition-style responsive label/value grid. Collapses to a single column
 * on narrow screens and lets `wide` items span the full row.
 */
export function PropertyList({ items, columns = 2, className }: PropertyListProps) {
  const style = { '--ui-property-columns': String(columns) } as CSSProperties;
  return (
    <dl className={cn('ui-property-list', `ui-property-list--cols-${columns}`, className)} style={style}>
      {items.map((item, index) => (
        <div
          key={index}
          className={cn(
            'ui-property-list__item',
            item.wide && 'ui-property-list__item--wide',
            item.mono && 'ui-property-list__item--mono',
          )}
        >
          <dt className="ui-property-list__label">{item.label}</dt>
          <dd className={cn('ui-property-list__value', item.mono && 'u-mono')}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export default PropertyList;
