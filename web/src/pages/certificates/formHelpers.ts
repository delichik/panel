import type { DomainCertificateDto } from '@/types/certificates';

/**
 * Pure helpers shared by the certificate list / dialogs. They mirror the old
 * console's prefix handling so certificates created by the old UI round-trip
 * with the same coverage (`@` = apex, `*` = wildcard, anything else = prefix).
 */

export function cleanEntries(values: string[]): string[] {
  const next: string[] = [];
  for (const value of values) {
    for (const part of String(value ?? '').split(/[\n,]+/)) {
      const trimmed = part.trim();
      if (trimmed) next.push(trimmed);
    }
  }
  return next;
}

export function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const next: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    next.push(value);
  }
  return next;
}

export function appendEntry(values: string[]): string[] {
  return [...values, ''];
}

export function removeEntry(values: string[], index: number): string[] {
  const next = values.filter((_, position) => position !== index);
  return next.length ? next : [''];
}

/** Turn a covered FQDN back into a prefix relative to the managed domain. */
export function prefixFromCoveredDomain(raw: string, managedDomain: string): string {
  const value = String(raw ?? '').trim().toLowerCase();
  const domain = String(managedDomain ?? '').trim().toLowerCase();
  if (!value) return '';
  if (!domain) return value;
  if (value === domain) return '@';
  if (value === `*.${domain}`) return '*';
  if (value.endsWith(`.${domain}`)) return value.slice(0, -(domain.length + 1));
  return value;
}

export function prefixesFromCertificate(certificate: DomainCertificateDto): string[] {
  const stored = String(certificate.prefix ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (stored.length) return uniqueStrings(stored);
  const covered = Array.isArray(certificate.domains) ? certificate.domains : [];
  const mapped = covered.map((item) => prefixFromCoveredDomain(item, certificate.domain)).filter(Boolean);
  return uniqueStrings(mapped.length ? mapped : ['@']);
}

/** Normalise a subdomain field ("api", "API", ".api", "api.example.com"). */
export function prefixFromInput(raw: string, managedDomain: string): string {
  let value = String(raw ?? '').trim().toLowerCase();
  const domain = String(managedDomain ?? '').trim().toLowerCase();
  value = value.replace(/^\.+/, '').replace(/\.+$/, '');
  if (!value) return '';
  if (!domain) return value;
  if (value === domain) return '@';
  if (value.endsWith(`.${domain}`)) {
    const stripped = value.slice(0, -(domain.length + 1));
    return stripped || '@';
  }
  return value;
}

export function prefixToDomain(prefix: string, managedDomain: string): string {
  const value = prefix.trim();
  const domain = managedDomain.trim();
  if (!value || !domain) return '';
  if (value === '@') return domain;
  if (value === '*') return `*.${domain}`;
  return `${value}.${domain}`;
}

/** Stable DOM-safe token for aria wiring inside list editors. */
export function slugId(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '-');
}
