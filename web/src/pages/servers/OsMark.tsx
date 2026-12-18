import { Server } from '@/icons';
import { cn } from '@/utils/cn';
import type { ServerOsRelease } from '@/types/servers';
import { resolveOsMark } from './osMarkModel';

export interface OsMarkProps {
  os?: Pick<ServerOsRelease, 'id' | 'prettyName'> | null;
  /** Badge edge length: 28 / 36 / 44px. */
  size?: 'sm' | 'md' | 'lg';
}

/**
 * Linux distribution identification mark (24x24 glyph on the official brand
 * color). Decorative by design: adjacent text always names the OS.
 */
export function OsMark({ os = null, size = 'md' }: OsMarkProps) {
  const mark = resolveOsMark(os);
  const badgeStyle = mark ? { backgroundColor: mark.color } : undefined;
  const glyphStyle = mark?.glyph === 'dark'
    ? { fill: 'var(--srv-mark-on-light)' }
    : { fill: 'var(--srv-mark-on-brand)' };

  return (
    <span
      data-testid="os-mark"
      data-os={mark?.key ?? 'unknown'}
      title={mark?.title}
      aria-hidden="true"
      className={cn('srv-os-mark', `srv-os-mark--${size}`, !mark && 'srv-os-mark--unknown')}
      style={badgeStyle}
    >
      {mark ? (
        <svg viewBox="0 0 24 24" className="srv-os-mark__glyph" style={glyphStyle} focusable="false">
          <path d={mark.path} />
        </svg>
      ) : (
        <Server className="srv-os-mark__fallback" aria-hidden="true" />
      )}
    </span>
  );
}

export default OsMark;
