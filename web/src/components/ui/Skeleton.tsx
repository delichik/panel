import type { CSSProperties } from 'react';
import { cn } from '@/utils/cn';

export interface SkeletonProps {
  width?: number | string;
  height?: number | string;
  radius?: number | string;
  lines?: number;
  className?: string;
}

function toCssSize(value: number | string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'number' ? `${value}px` : value;
}

/**
 * Loading placeholder. Decorative (`aria-hidden`); pair it with a status
 * message elsewhere when the whole region is loading. `lines > 1` renders a
 * stack of text-like bars with a shorter last line.
 */
export function Skeleton({ width, height, radius, lines = 1, className }: SkeletonProps) {
  const cssWidth = toCssSize(width);
  const cssHeight = toCssSize(height);
  const cssRadius = toCssSize(radius);

  if (lines > 1) {
    return (
      <div className={cn('ui-skeleton-lines', className)} aria-hidden="true">
        {Array.from({ length: lines }, (_, index) => {
          const style: CSSProperties = {
            height: cssHeight,
            borderRadius: cssRadius,
          };
          if (index === lines - 1) {
            style.width = cssWidth ?? '62%';
          } else if (cssWidth) {
            style.width = cssWidth;
          }
          return <span key={index} className="ui-skeleton" style={style} />;
        })}
      </div>
    );
  }

  return (
    <span
      className={cn('ui-skeleton', className)}
      style={{ width: cssWidth, height: cssHeight, borderRadius: cssRadius }}
      aria-hidden="true"
    />
  );
}
