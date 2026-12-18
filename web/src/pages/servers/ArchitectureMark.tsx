import type { ServerArchitecture } from '@/types/servers';
import { resolveArchitectureMark } from './osMarkModel';

export interface ArchitectureMarkProps {
  architecture?: ServerArchitecture | null;
}

function familyMarkOf(family: string | undefined) {
  if (family === 'x86') return 'x';
  if (family === 'arm64' || family === 'arm') return 'a';
  if (family === 'riscv') return 'v';
  return '';
}

/**
 * Machine architecture chip (CPU die glyph + readable architecture label).
 * Neutral chrome only: uses text/border/surface tokens and never brand colors.
 */
export function ArchitectureMark({ architecture }: ArchitectureMarkProps) {
  const info = resolveArchitectureMark(architecture);
  if (!info) return null;
  const familyMark = familyMarkOf(info.family);

  return (
    <span
      data-testid="arch-mark"
      data-arch-family={info.family}
      title={info.title}
      className="srv-arch-mark"
    >
      <svg
        viewBox="0 0 24 24"
        className="srv-arch-mark__glyph"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <rect x="6.5" y="6.5" width="11" height="11" rx="2" />
        <path d="M9.5 3v3.5M14.5 3v3.5M9.5 17.5V21M14.5 17.5V21M3 9.5h3.5M3 14.5h3.5M17.5 9.5H21M17.5 14.5H21" />
        {familyMark === 'x' ? (
          <path d="m9.8 9.8 4.4 4.4m0-4.4-4.4 4.4" />
        ) : familyMark === 'a' ? (
          <path d="M9.8 15 12 9.5 14.2 15M10.7 12.9h2.6" />
        ) : familyMark === 'v' ? (
          <path d="M9.8 9.5 12 14.9 14.2 9.5" />
        ) : (
          <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
        )}
      </svg>
      <span className="srv-arch-mark__label u-mono">{info.label}</span>
    </span>
  );
}

export default ArchitectureMark;
