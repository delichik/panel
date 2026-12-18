import type { ServerVariableDefinition } from '@/types/settings';

/** Parse a whole number from a text/number input; returns null when invalid. */
export function parseWholeNumber(raw: string): number | null {
  const value = raw.trim();
  if (!/^-?\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function toNumberText(value: number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value);
}

/** Age in UTC days for `HH:MM` validation. */
export function isValidScheduleTime(raw: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.trim());
}

export function isValidIpv4(value: string): boolean {
  const parts = value.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
}

export function isValidHostname(value: string): boolean {
  if (!value || value.length > 253) return false;
  if (value.endsWith('.')) value = value.slice(0, -1);
  if (value.length > 253) return false;
  const labels = value.split('.');
  if (labels.length < 2) return false;
  return labels.every(
    (label) => label.length >= 1 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label),
  );
}

/**
 * Panel domain rules (UI-SET-005): trim + lowercase; IP literal, `localhost`
 * or a hostname containing a dot; max length 253.
 */
export function normalizePanelDomain(raw: string): { value: string; valid: boolean } {
  const value = raw.trim().toLowerCase();
  if (value === 'localhost') return { value, valid: true };
  if (isValidIpv4(value)) return { value, valid: true };
  if (/^[0-9a-f:]+$/.test(value) && value.includes(':')) {
    // IPv6 literal (basic shape check; URL parsing happens server-side).
    try {
      // eslint-disable-next-line no-new
      new URL(`https://[${value}]/`);
      return { value, valid: true };
    } catch {
      return { value, valid: false };
    }
  }
  return { value, valid: isValidHostname(value) };
}

/** Empty is allowed; otherwise a basic `local@domain.tld` shape. */
export function isValidEmail(raw: string): boolean {
  const value = raw.trim();
  if (!value) return true;
  if (value.length > 254 || /\s/.test(value)) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
}

const AGENT_URL_FORBIDDEN = /[\s"'`\\;|&$<>(){}[\]*!~]/;

/**
 * Agent download base URL (UI-SET-010): empty (meaning SSH fallback) or a bare
 * `http(s)` origin — no path/query/fragment/userinfo, no whitespace, quotes,
 * backslashes or shell metacharacters. Returns the normalized origin.
 */
export function normalizeAgentBaseUrl(raw: string): { value: string; valid: boolean } {
  const value = raw.trim();
  if (!value) return { value: '', valid: true };
  if (AGENT_URL_FORBIDDEN.test(value)) return { value, valid: false };
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { value, valid: false };
    if (!parsed.hostname) return { value, valid: false };
    if (parsed.username || parsed.password) return { value, valid: false };
    if (parsed.pathname !== '' && parsed.pathname !== '/') return { value, valid: false };
    if (parsed.search || parsed.hash) return { value, valid: false };
    // Reject explicit default/odd ports that URL normalizes silently? Keep origin.
    return { value: parsed.origin, valid: true };
  } catch {
    return { value, valid: false };
  }
}

export interface ParsedServerVariables {
  definitions: ServerVariableDefinition[];
  error: { line: number; kind: 'syntax' } | { line: number; kind: 'duplicate'; key: string } | null;
}

export const SERVER_VARIABLE_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Parse server variables as `[*]KEY=Display name` lines; blank lines are
 * ignored; keys must be valid env-style identifiers and unique.
 */
export function parseServerVariables(text: string): ParsedServerVariables {
  const definitions: ServerVariableDefinition[] = [];
  const seen = new Set<string>();
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]!.trim();
    if (!raw) continue;
    const required = raw.startsWith('*');
    const body = required ? raw.slice(1) : raw;
    const sep = body.indexOf('=');
    if (sep <= 0) return { definitions: [], error: { line: index + 1, kind: 'syntax' } };
    const key = body.slice(0, sep).trim();
    const name = body.slice(sep + 1).trim();
    if (!SERVER_VARIABLE_KEY.test(key) || !name) {
      return { definitions: [], error: { line: index + 1, kind: 'syntax' } };
    }
    if (seen.has(key)) return { definitions: [], error: { line: index + 1, kind: 'duplicate', key } };
    seen.add(key);
    definitions.push({ key, name, required });
  }
  return { definitions, error: null };
}

/** Format definitions back into the editable text representation. */
export function formatServerVariables(definitions: ServerVariableDefinition[]): string {
  return definitions.map((item) => `${item.required ? '*' : ''}${item.key}=${item.name}`).join('\n');
}
