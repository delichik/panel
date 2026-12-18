import { DIAGNOSE_LOG_LEVELS } from '@/api/activityReference';
import type { LogLine, LogsQuery } from '@/types/events';

/** Lines requested per page — mirrors the old log workbench. */
export const LOGS_PAGE_SIZE = 200;

/** Preset level values offered by the workbench (URL stores the composite value). */
export const LOG_LEVEL_PRESETS = [
  DIAGNOSE_LOG_LEVELS,
  'warning,error',
  'error',
  'debug,info,warning,error',
] as const;

export interface LogsUrlState {
  eventId: string;
  levelParam: string;
  /** Effective level sent to the API: URL value or the default diagnostic set. */
  level: string;
  after: string;
  operationId: string;
  executionId: string;
  from: string;
  to: string;
}

type ParamReader = { get(name: string): string | null };

/** Parse the URL query that is the single source of truth for the workbench. */
export function readLogsState(params: ParamReader): LogsUrlState {
  const levelParam = params.get('level') || '';
  return {
    eventId: params.get('eventId') || params.get('streamId') || '',
    levelParam,
    level: levelParam || DIAGNOSE_LOG_LEVELS,
    after: params.get('after') || '',
    operationId: params.get('operationId') || '',
    executionId: params.get('executionId') || '',
    from: params.get('from') || '',
    to: params.get('to') || '',
  };
}

/** Query sent to `GET /logs`; correlation ids resolve to an event first. */
export function readLogsQuery(state: LogsUrlState): LogsQuery {
  return {
    eventId: state.eventId || undefined,
    level: state.level,
    limit: LOGS_PAGE_SIZE,
    after: state.after || undefined,
  };
}

/** Clone the current search params and apply filter/cursor updates. */
export function applyLogsQuery(
  current: URLSearchParams,
  updates: Record<string, string | undefined | null>,
  resetAfter = true,
): URLSearchParams {
  const next = new URLSearchParams(current);
  for (const [key, value] of Object.entries(updates)) {
    if (value === undefined || value === null || value === '') next.delete(key);
    else next.set(key, value);
  }
  if (resetAfter) next.delete('after');
  return next;
}

/** A level value that is not one of the presets still needs its own option. */
export function levelPresetValues(current: string): string[] {
  const values: string[] = [...LOG_LEVEL_PRESETS];
  if (current && !values.includes(current)) values.push(current);
  return values;
}

/** Read a trimmed string field from a loosely typed log line. */
export function lineField(line: LogLine, key: string): string {
  const value = line[key];
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

/** Message text shown in the row and the detail; non-string lines fall back to JSON. */
export function lineMessage(line: LogLine): string {
  if (typeof line.msg === 'string') return line.msg;
  try {
    return JSON.stringify(line);
  } catch {
    return String(line.msg ?? '');
  }
}

/** Timestamp value accepted by `formatDateTime`. */
export function lineTimestamp(line: LogLine): string | number | undefined {
  return typeof line.ts === 'string' || typeof line.ts === 'number' ? line.ts : undefined;
}

/** Whether the current view is narrowed by any filter (drives empty-state copy). */
export function hasLogFilters(state: LogsUrlState): boolean {
  return (
    Boolean(state.eventId || state.operationId || state.executionId) ||
    (Boolean(state.levelParam) && state.levelParam !== DIAGNOSE_LOG_LEVELS)
  );
}

/** Whether the workbench should resolve a correlation id into an event first. */
export function needsCorrelationResolve(state: LogsUrlState): boolean {
  return !state.eventId && Boolean(state.operationId || state.executionId);
}
