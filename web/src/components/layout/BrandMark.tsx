interface BrandMarkProps {
  size?: number;
  className?: string;
}

/**
 * Seamark brand mark from the v1.1 design (30px rounded navy tile with a
 * teal lighthouse beam). Brand artwork keeps its own fixed colours; it is an
 * illustration, not a semantic UI token.
 */
export default function BrandMark({ size = 30, className }: BrandMarkProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <rect width="32" height="32" rx="8" fill="#102E47" />
      <path d="M3 7L14 10V12L3 15V7ZM29 7L18 10V12L29 15V7Z" fill="#65DCE2" />
      <path d="M11 9L16 5L21 9H11Z" fill="#FFFFFF" />
      <rect x="14" y="10" width="4" height="3" fill="#FFFFFF" />
      <path d="M13 14H19L21 24H11L13 14Z" fill="#FFFFFF" />
      <path
        d="M4 25Q10 23 16 25T28 25"
        stroke="#52BDDA"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}
