import { DIAGNOSE_LOG_LEVELS, logsPath } from '@/api/activityReference';
import type { Event, EventQuery } from '@/types/events';

/** Events list page size — mirrors the old intent records page. */
export const EVENTS_PAGE_SIZE = 50;

/** Filters that participate in the query sent to `/events`. */
export const EVENTS_FILTER_KEYS = [
  'from',
  'to',
  'hadError',
  'origin',
  'module',
  'state',
  'level',
] as const;

/** Correlation context forwarded from deep links (server-side filtering where supported). */
const EVENTS_CONTEXT_KEYS = ['operationId', 'executionId', 'resourceType', 'resourceId'] as const;

type ParamReader = { get(name: string): string | null };

/**
 * Convert the URL search params into a query understood by `GET /events`.
 * Missing `from` falls back to the last 24 hours (also written back to the URL
 * by the page so a shared link keeps its window).
 */
export function readEventsQuery(params: ParamReader, fallbackFrom: string): EventQuery {
  const query: EventQuery = { limit: EVENTS_PAGE_SIZE, from: params.get('from') || fallbackFrom };
  for (const key of EVENTS_FILTER_KEYS) {
    const value = params.get(key);
    if (value) query[key] = value;
  }
  for (const key of EVENTS_CONTEXT_KEYS) {
    const value = params.get(key);
    if (value) query[key] = value;
  }
  return query;
}

/** Build a new search-param object from the current one plus filter updates. */
export function applyEventsQuery(
  current: URLSearchParams,
  updates: Record<string, string | undefined | null>,
  resetCursor = true,
): URLSearchParams {
  const next = new URLSearchParams(current);
  for (const [key, value] of Object.entries(updates)) {
    if (value === undefined || value === null || value === '') next.delete(key);
    else next.set(key, value);
  }
  if (resetCursor) {
    next.delete('cursor');
    next.delete('cursorTrail');
  }
  return next;
}

/** Read the cursor trail stack from the URL (JSON array of previous cursors). */
export function readCursorTrail(params: ParamReader): string[] {
  const raw = params.get('cursorTrail');
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((entry) => typeof entry === 'string')) {
      return parsed;
    }
  } catch {
    // Ignore a malformed trail and behave as if we are on the first page.
  }
  return [];
}

/**
 * Previous-page update. The cursor trail only holds the cursors we already
 * visited, so a deep link with `cursor` but no trail simply cannot go back.
 */
export function previousCursorUpdate(current: URLSearchParams): URLSearchParams {
  const trail = readCursorTrail(current);
  const next = new URLSearchParams(current);
  if (trail.length === 0) {
    next.delete('cursor');
    return next;
  }
  const copy = [...trail];
  const previous = copy.pop() || '';
  if (previous) next.set('cursor', previous);
  else next.delete('cursor');
  if (copy.length > 0) next.set('cursorTrail', JSON.stringify(copy));
  else next.delete('cursorTrail');
  return next;
}

/** Next-page update; remembers the current cursor so "previous" works without page numbers. */
export function nextCursorUpdate(current: URLSearchParams, nextCursor: string): URLSearchParams {
  const trail = readCursorTrail(current);
  const currentCursor = current.get('cursor');
  const next = new URLSearchParams(current);
  next.set('cursor', nextCursor);
  if (currentCursor) {
    next.set('cursorTrail', JSON.stringify([...trail, currentCursor]));
  }
  return next;
}

/** Client-side narrowing over the loaded page, matching the old page's behaviour. */
export function filterEvents(events: Event[], search: string): Event[] {
  const needle = search.trim().toLowerCase();
  if (!needle) return events;
  return events.filter((item) => {
    try {
      return JSON.stringify(item).toLowerCase().includes(needle);
    } catch {
      return false;
    }
  });
}

const KNOWN_STATES = [
  'queued',
  'running',
  'waiting',
  'ended',
  'succeeded',
  'success',
  'failed',
  'failure',
  'partial',
  'partial_success',
  'cancelled',
  'unknown',
  'superseded',
  'no_change',
] as const;

const KNOWN_LEVELS = ['debug', 'info', 'warning', 'error'] as const;

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** Human label for an event state, falling back to the raw value for new states. */
export function eventStateLabel(t: Translate, state: string): string {
  return (KNOWN_STATES as readonly string[]).includes(state)
    ? t(`activity.state.${state}`)
    : state;
}

/** Human label for a log/event level, falling back to the raw value. */
export function levelLabel(t: Translate, level: string | undefined | null): string {
  const normalized = (level || '').toLowerCase();
  if (!normalized) return t('common.notAvailable');
  return (KNOWN_LEVELS as readonly string[]).includes(normalized)
    ? t(`activity.level.${normalized}`)
    : normalized;
}

/** Human label for an event origin; unknown origins stay readable instead of being hidden. */
export function originLabel(t: Translate, origin: string | undefined | null): string {
  switch ((origin || '').toLowerCase()) {
    case 'user':
      return t('activity.trigger.user');
    case 'system':
      return t('activity.trigger.system');
    case 'process':
      return t('eventsPage.filter.process');
    default:
      return origin || t('common.notAvailable');
  }
}

/** Display state for an event record: explicit state, else derived from completion. */
export function eventState(item: Pick<Event, 'state' | 'finishedAt'>): string {
  return item.state || (item.finishedAt ? 'ended' : 'running');
}

/** Whether the record carries an error signal (retained earlier error or failed state). */
export function eventFailed(item: Pick<Event, 'state' | 'hadError'>): boolean {
  return item.hadError || item.state === 'failed';
}

export type EventSummaryTone = 'danger' | 'warning' | 'neutral';

/**
 * Tone for the summary copy, kept in step with the state badge: only a real
 * failure is danger; a record that kept earlier errors (or ended partially /
 * unknown) is a warning; a clean record stays neutral.
 */
export function eventSummaryTone(
  item: Pick<Event, 'state' | 'hadError' | 'finishedAt'>,
): EventSummaryTone {
  const state = eventState(item);
  if (state === 'failed' || state === 'failure') return 'danger';
  if (item.hadError || state === 'partial' || state === 'partial_success' || state === 'unknown') {
    return 'warning';
  }
  return 'neutral';
}

export type PairedLogKind = 'operation' | 'execution';

/**
 * Paired intent/execution log entries shown in the detail dialog: both
 * correlation ids must exist, and only ids that differ from the record's own
 * stream id get a "second entry" button.
 */
export function pairedLogKinds(item: Event): PairedLogKind[] {
  if (!item.operationId || !item.executionId) return [];
  const kinds: PairedLogKind[] = [];
  if (item.operationId !== item.id) kinds.push('operation');
  if (item.executionId !== item.id) kinds.push('execution');
  return kinds;
}

/** Logs link for an event; defaults to the diagnostic level set. */
export function eventLogsPath(
  item: Pick<Event, 'id' | 'operationId' | 'executionId'>,
  range: { from?: string | null; to?: string | null } = {},
): string {
  const query: Record<string, string | undefined> = {
    eventId: item.id,
    operationId: item.operationId,
    executionId: item.executionId,
    level: DIAGNOSE_LOG_LEVELS,
    from: range.from || undefined,
    to: range.to || undefined,
  };
  return logsPath(query);
}

/** Logs link for one correlated stream (paired entry in the detail dialog). */
export function pairedLogsPath(
  item: Pick<Event, 'operationId' | 'executionId'>,
  kind: PairedLogKind,
  range: { from?: string | null; to?: string | null } = {},
): string {
  // Only the correlation dimension is forwarded. The logs page resolves it
  // to the matching event id itself; writing an operation/execution id into
  // `eventId` would filter JSONL by a stream that does not exist.
  return logsPath({
    operationId: kind === 'operation' ? item.operationId : undefined,
    executionId: kind === 'execution' ? item.executionId : undefined,
    level: DIAGNOSE_LOG_LEVELS,
    from: range.from || undefined,
    to: range.to || undefined,
  });
}

/**
 * Pick the record a `/events?operationId=...` deep link should open once the
 * list response arrives. Prefer an exact execution match, then an operation
 * match, then the newest correlated row.
 */
export function resolveAutoOpenEvent(
  events: Event[],
  operationId: string,
  executionId: string,
): Event | undefined {
  if (!operationId && !executionId) return undefined;
  return (
    (executionId ? events.find((item) => item.id === executionId) : undefined) ||
    (operationId ? events.find((item) => item.id === operationId) : undefined) ||
    events[0]
  );
}

/** True when any filter (other than the implicit time window) is active. */
export function hasEventFilters(params: ParamReader): boolean {
  return (
    Boolean(params.get('q')) ||
    EVENTS_FILTER_KEYS.some((key) => key !== 'from' && Boolean(params.get(key))) ||
    EVENTS_CONTEXT_KEYS.some((key) => Boolean(params.get(key)))
  );
}

// ── Date range helpers (native datetime-local inputs ↔ ISO-8601 URL params) ──

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** Format a date for `<input type="datetime-local">` in the local timezone. */
export function toLocalDateTimeInput(value: Date | string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Parse a datetime-local input value into an ISO string (undefined when empty/invalid). */
export function fromLocalDateTimeInput(value: string): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

/** ISO string → datetime-local value (used to seed the range inputs from the URL). */
export function isoToLocalInput(value: string | null | undefined): string {
  return toLocalDateTimeInput(value ?? '');
}

/** Default "from" for a deep link without one: the last 24 hours. */
export function defaultEventsFrom(now: number = Date.now()): string {
  return new Date(now - 24 * 60 * 60 * 1000).toISOString();
}
