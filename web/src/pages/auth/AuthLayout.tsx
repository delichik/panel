import type { ReactNode } from 'react';
import BrandMark from '@/components/layout/BrandMark';
import './auth.css';

interface AuthLayoutProps {
  children: ReactNode;
  /** Wider card for the recovery console, which shows status and metadata. */
  wide?: boolean;
}

/**
 * Shared standalone frame for the sign-in, first-run setup and restore console
 * pages (Seamark v1.1 SM-04 + UI-AUTH-004): no AppShell, a full-viewport deep
 * sea gradient with the lighthouse coast artwork, one centred card and the
 * Seamark wordmark below it in normal flow (so it never covers the form).
 */
export default function AuthLayout({ children, wide = false }: AuthLayoutProps) {
  return (
    <main className="auth-page">
      <CoastArt />
      <section className={`auth-card${wide ? ' auth-card--wide' : ''}`}>{children}</section>
      <footer className="auth-footer">
        <BrandMark size={22} />
        <span>Seamark</span>
      </footer>
    </main>
  );
}

/** Brand lockup that opens every auth card: mark + Seamark wordmark. */
export function AuthBrand() {
  return (
    <div className="auth-brand">
      <BrandMark size={30} />
      <span>Seamark</span>
    </div>
  );
}

function CoastArt() {
  return (
    <svg
      className="auth-coast"
      viewBox="0 0 370 160"
      preserveAspectRatio="xMaxYMax slice"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id="auth-beam" x1="0" y1="0" x2="1" y2="0">
          <stop stopColor="#C5FFFB" stopOpacity="0" />
          <stop offset="1" stopColor="#CBFFF6" stopOpacity=".82" />
        </linearGradient>
        <radialGradient id="auth-glow">
          <stop stopColor="#94FFF1" stopOpacity=".7" />
          <stop offset="1" stopColor="#8AEFFD" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="267" cy="48" r="86" fill="url(#auth-glow)" />
      <g fill="none" stroke="#A0F6FF" opacity=".22">
        <circle cx="267" cy="48" r="62" />
        <circle cx="267" cy="48" r="90" />
        <circle cx="267" cy="48" r="122" />
        <path d="M267 0V160M85 48H370" strokeDasharray="2 5" />
      </g>
      <path d="M267 46L29 1V76L267 50Z" fill="url(#auth-beam)" />
      <path d="M0 142L87 123L128 128L181 109L215 120L269 110L320 98L370 104V160H0Z" fill="#216581" />
      <path d="M0 146L132 134L213 136L370 116V160H0Z" fill="#4095A6" />
      <path d="M248 126L259 61H275L286 126Z" fill="#E1F5EF" />
      <path d="M270 61L274 125H286L275 61Z" fill="#7AB3BF" />
      <path
        fill="#103453"
        d="M253 55H281V62H253ZM253 42L267 31L281 42ZM265 26H268V35H265ZM264 73H268V80H264ZM263 93H268V101H263Z"
      />
      <path fill="#FFFED6" d="M259 43H275V54H259Z" />
      <path d="M125 160L208 137L232 119L278 116L303 125L340 106L370 108V160" fill="#123953" />
      <path d="M184 160L268 138L300 145L370 117V160" fill="#0C2942" />
      <path
        d="M58 148L149 143M102 154L160 148M310 28q5-4 10 1q4-7 9-5M186 83q4-3 8 1q4-6 8-4"
        stroke="#B5EDEF"
        fill="none"
        opacity=".8"
      />
    </svg>
  );
}
