import type { HttpHeader, HttpRouteOptions } from '@/types/applications';

/**
 * Per-route reverse-proxy advanced options ("高级选项").
 *
 * The facilities record editor edits `FacilityRoutePath.options`; the same
 * `HttpRouteOptions` DTO is also used by the gateway application page. These
 * helpers are pure so both the record editor and unit tests can reason about
 * the exact payload. Limits mirror the backend
 * `internal/modules/applications/reverse_proxy_options.go`:
 *   body size <= 10240 MB, connect timeout <= 300 s, read/send <= 3600 s,
 *   at most 32 custom headers per direction, header names are RFC tokens and
 *   header values must not contain CR/LF/NUL/`$`.
 */

export const MAX_BODY_SIZE_MB = 10240;
export const MAX_CONNECT_TIMEOUT_SECONDS = 300;
export const MAX_READ_TIMEOUT_SECONDS = 3600;
export const MAX_SEND_TIMEOUT_SECONDS = 3600;

export type ProxyMode = 'inherit' | 'on' | 'off';
export type ProxyWebSocketMode = 'auto' | 'on' | 'off';

export interface ProxyAdvancedForm {
  gzipMode: ProxyMode;
  bufferingMode: ProxyMode;
  webSocketMode: ProxyWebSocketMode;
  clientMaxBodySizeMb: string;
  connectTimeoutSeconds: string;
  readTimeoutSeconds: string;
  sendTimeoutSeconds: string;
  requestHeaders: HttpHeader[];
  responseHeaders: HttpHeader[];
}

export interface ProxyAdvancedErrors {
  clientMaxBodySizeMb?: string;
  connectTimeoutSeconds?: string;
  readTimeoutSeconds?: string;
  sendTimeoutSeconds?: string;
  requestHeaders?: string;
  responseHeaders?: string;
}

/**
 * Error identifiers returned by `validateProxyAdvanced`. They are i18n keys
 * (same convention as `validateFacilityPathFields`), so callers can store
 * them in `PathErrorMap` and translate at render time.
 */
const KEYS = {
  nonNegativeInteger: 'appsUi.validation.nonNegativeInteger',
  outOfRange: 'appsUi.validation.outOfRange',
  headerInvalid: 'applicationsPage.facilityRecordHeaderInvalid',
  duplicateHeader: 'applicationsPage.facilityRecordHeaderDuplicate',
  tooManyHeaders: 'applicationsPage.facilityRecordHeadersTooMany',
} as const;

/**
 * Backend validation (Go `reverseProxyOptions.go`) accepts any RFC token
 * header name: letters, digits and `!#$%&'*+-.^_`|~`.
 */
// eslint-disable-next-line no-useless-escape
const HEADER_NAME_PATTERN = /^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/;
const MAX_HEADER_NAME_LENGTH = 128;
const MAX_HEADER_VALUE_LENGTH = 2048;
const MAX_HEADERS = 32;

function mode(value: unknown): ProxyMode {
  return value === 'on' || value === 'off' ? value : 'inherit';
}

function webSocketMode(value: unknown): ProxyWebSocketMode {
  return value === 'auto' || value === 'on' ? value : 'off';
}

export function emptyProxyAdvancedForm(): ProxyAdvancedForm {
  return {
    gzipMode: 'inherit',
    bufferingMode: 'inherit',
    webSocketMode: 'off',
    clientMaxBodySizeMb: '',
    connectTimeoutSeconds: '',
    readTimeoutSeconds: '',
    sendTimeoutSeconds: '',
    requestHeaders: [],
    responseHeaders: [],
  };
}

/** Convert persisted options (possibly undefined) into editable strings. */
export function readProxyAdvanced(options?: HttpRouteOptions | null): ProxyAdvancedForm {
  const source = options ?? {};
  return {
    gzipMode: mode(source.gzipMode),
    bufferingMode: mode(source.bufferingMode),
    webSocketMode: webSocketMode(source.webSocketMode),
    clientMaxBodySizeMb: typeof source.clientMaxBodySizeMb === 'number' && source.clientMaxBodySizeMb > 0 ? String(source.clientMaxBodySizeMb) : '',
    connectTimeoutSeconds: typeof source.connectTimeoutSeconds === 'number' && source.connectTimeoutSeconds > 0 ? String(source.connectTimeoutSeconds) : '',
    readTimeoutSeconds: typeof source.readTimeoutSeconds === 'number' && source.readTimeoutSeconds > 0 ? String(source.readTimeoutSeconds) : '',
    sendTimeoutSeconds: typeof source.sendTimeoutSeconds === 'number' && source.sendTimeoutSeconds > 0 ? String(source.sendTimeoutSeconds) : '',
    requestHeaders: (source.requestHeaders ?? []).map((header) => ({ name: header.name ?? '', value: header.value ?? '' })),
    responseHeaders: (source.responseHeaders ?? []).map((header) => ({ name: header.name ?? '', value: header.value ?? '' })),
  };
}

export function isAdvancedFormDirty(form: ProxyAdvancedForm): boolean {
  const base = emptyProxyAdvancedForm();
  return (
    form.gzipMode !== base.gzipMode ||
    form.bufferingMode !== base.bufferingMode ||
    form.webSocketMode !== base.webSocketMode ||
    form.clientMaxBodySizeMb !== '' ||
    form.connectTimeoutSeconds !== '' ||
    form.readTimeoutSeconds !== '' ||
    form.sendTimeoutSeconds !== '' ||
    form.requestHeaders.length > 0 ||
    form.responseHeaders.length > 0
  );
}

function parseInteger(
  raw: string,
  key: keyof ProxyAdvancedErrors,
  max: number,
  errors: ProxyAdvancedErrors,
): number | undefined {
  const value = raw.trim();
  if (!value) return undefined;
  if (!/^\d+$/.test(value)) {
    errors[key] = KEYS.nonNegativeInteger;
    return undefined;
  }
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num < 0) {
    errors[key] = KEYS.nonNegativeInteger;
    return undefined;
  }
  if (num > max) {
    errors[key] = KEYS.outOfRange;
    return undefined;
  }
  return num;
}

function validateHeaders(
  rows: HttpHeader[],
  key: 'requestHeaders' | 'responseHeaders',
  errors: ProxyAdvancedErrors,
  allowEmptyValue: boolean,
): HttpHeader[] {
  if (rows.length > MAX_HEADERS) {
    errors[key] = KEYS.tooManyHeaders;
    return [];
  }
  const result: HttpHeader[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const name = (row.name ?? '').trim();
    const value = row.value ?? '';
    const trimmedValue = value.trim();
    // A wholly empty row (name and value both blank) is an unfinished draft
    // and is ignored; a value without a name is still an error.
    if (!name && !trimmedValue) continue;
    if (
      !name ||
      name.length > MAX_HEADER_NAME_LENGTH ||
      !HEADER_NAME_PATTERN.test(name) ||
      value.length > MAX_HEADER_VALUE_LENGTH ||
      /[\r\n\x00$]/.test(value) ||
      (!allowEmptyValue && !trimmedValue)
    ) {
      errors[key] = KEYS.headerInvalid;
      return [];
    }
    if (seen.has(name.toLowerCase())) {
      errors[key] = KEYS.duplicateHeader;
      return [];
    }
    seen.add(name.toLowerCase());
    result.push({ name, value: value.trim() });
  }
  return result;
}

/**
 * Validate form values. Empty numbers mean "inherit" (omitted from payload).
 * Header rows may be empty drafts and are ignored; duplicate names, invalid
 * tokens/values and over-long lists fail before any API call.
 */
export function validateProxyAdvanced(form: ProxyAdvancedForm): ProxyAdvancedErrors {
  const errors: ProxyAdvancedErrors = {};
  parseInteger(form.clientMaxBodySizeMb, 'clientMaxBodySizeMb', MAX_BODY_SIZE_MB, errors);
  parseInteger(form.connectTimeoutSeconds, 'connectTimeoutSeconds', MAX_CONNECT_TIMEOUT_SECONDS, errors);
  parseInteger(form.readTimeoutSeconds, 'readTimeoutSeconds', MAX_READ_TIMEOUT_SECONDS, errors);
  parseInteger(form.sendTimeoutSeconds, 'sendTimeoutSeconds', MAX_SEND_TIMEOUT_SECONDS, errors);
  validateHeaders(form.requestHeaders, 'requestHeaders', errors, true);
  validateHeaders(form.responseHeaders, 'responseHeaders', errors, false);
  return errors;
}

/**
 * Serialize form values back into `HttpRouteOptions` while preserving fields
 * this form does not own. `original` may contain future/unknown keys; those
 * are copied as-is so a round-trip through the record editor is lossless.
 */
export function buildProxyAdvanced(form: ProxyAdvancedForm, original?: HttpRouteOptions | null): HttpRouteOptions | undefined {
  const base: Record<string, unknown> = { ...(original ?? {}) };
  // Fields owned by this form are replaced; defaults are omitted so payloads
  // stay compact and match `defaultRouteOptions()` semantics.
  if (form.gzipMode === 'inherit') delete base.gzipMode;
  else base.gzipMode = form.gzipMode;

  if (form.bufferingMode === 'inherit') delete base.bufferingMode;
  else base.bufferingMode = form.bufferingMode;

  // WebSocket default is "off" (see `defaultRouteOptions`), so only include
  // non-default modes.
  if (form.webSocketMode === 'off') delete base.webSocketMode;
  else base.webSocketMode = form.webSocketMode;

  const bodySize = /^\d+$/.test(form.clientMaxBodySizeMb.trim()) ? Number(form.clientMaxBodySizeMb.trim()) : 0;
  if (bodySize > 0) base.clientMaxBodySizeMb = bodySize;
  else delete base.clientMaxBodySizeMb;

  const connect = /^\d+$/.test(form.connectTimeoutSeconds.trim()) ? Number(form.connectTimeoutSeconds.trim()) : 0;
  if (connect > 0) base.connectTimeoutSeconds = connect;
  else delete base.connectTimeoutSeconds;

  const read = /^\d+$/.test(form.readTimeoutSeconds.trim()) ? Number(form.readTimeoutSeconds.trim()) : 0;
  if (read > 0) base.readTimeoutSeconds = read;
  else delete base.readTimeoutSeconds;

  const send = /^\d+$/.test(form.sendTimeoutSeconds.trim()) ? Number(form.sendTimeoutSeconds.trim()) : 0;
  if (send > 0) base.sendTimeoutSeconds = send;
  else delete base.sendTimeoutSeconds;

  const requestHeaders = form.requestHeaders
    .map((header) => ({ name: header.name.trim(), value: header.value.trim() }))
    .filter((header) => header.name || header.value);
  if (requestHeaders.length) base.requestHeaders = requestHeaders;
  else delete base.requestHeaders;

  const responseHeaders = form.responseHeaders
    .map((header) => ({ name: header.name.trim(), value: header.value.trim() }))
    .filter((header) => header.name || header.value);
  if (responseHeaders.length) base.responseHeaders = responseHeaders;
  else delete base.responseHeaders;

  return Object.keys(base).length ? (base as HttpRouteOptions) : undefined;
}

/** Whether the options form has any non-default value (for the summary badge). */
export function countAdvancedSettings(options?: HttpRouteOptions | null): number {
  if (!options) return 0;
  const form = readProxyAdvanced(options);
  return (
    (form.gzipMode !== 'inherit' ? 1 : 0) +
    (form.bufferingMode !== 'inherit' ? 1 : 0) +
    (form.webSocketMode !== 'off' ? 1 : 0) +
    (form.clientMaxBodySizeMb ? 1 : 0) +
    (form.connectTimeoutSeconds ? 1 : 0) +
    (form.readTimeoutSeconds ? 1 : 0) +
    (form.sendTimeoutSeconds ? 1 : 0) +
    (form.requestHeaders.some((header) => header.name.trim() || header.value.trim()) ? 1 : 0) +
    (form.responseHeaders.some((header) => header.name.trim() || header.value.trim()) ? 1 : 0)
  );
}
