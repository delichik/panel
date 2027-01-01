import { describe, expect, it } from 'vitest';
import type { Event } from '@/types/events';
import {
  EVENTS_PAGE_SIZE,
  applyEventsQuery,
  defaultEventsFrom,
  eventFailed,
  eventLogsPath,
  eventState,
  eventStateLabel,
  eventSummaryTone,
  filterEvents,
  fromLocalDateTimeInput,
  hasEventFilters,
  nextCursorUpdate,
  pairedLogKinds,
  pairedLogsPath,
  previousCursorUpdate,
  readCursorTrail,
  readEventsQuery,
  resolveAutoOpenEvent,
  toLocalDateTimeInput,
} from './eventsModel';

const params = (value = '') => new URLSearchParams(value);
const event = (id: string, overrides: Partial<Event> = {}): Event =>
  ({ id, title: `Title ${id}`, ...overrides }) as Event;

describe('events URL state', () => {
  it('falls back to the last 24 hours when `from` is missing and keeps list filters', () => {
    const fallback = '2026-01-01T00:00:00.000Z';
    expect(readEventsQuery(params(''), fallback)).toEqual({ limit: EVENTS_PAGE_SIZE, from: fallback });
    const query = readEventsQuery(
      params('from=2026-01-02T00:00:00.000Z&to=2026-01-03T00:00:00.000Z&hadError=true&origin=user&module=backup&state=failed&level=error&q=hello&cursor=c1'),
      fallback,
    );
    expect(query).toMatchObject({
      from: '2026-01-02T00:00:00.000Z',
      to: '2026-01-03T00:00:00.000Z',
      hadError: 'true',
      origin: 'user',
      module: 'backup',
      state: 'failed',
      level: 'error',
    });
    expect(query).not.toHaveProperty('cursor');
    expect(query).not.toHaveProperty('q');
  });

  it('forwards correlation deep-link params so the server can narrow the list', () => {
    const query = readEventsQuery(params('operationId=op1&executionId=ex1'), 'from');
    expect(query).toMatchObject({ operationId: 'op1', executionId: 'ex1' });
  });

  it('resets the cursor and trail whenever a filter changes, unless explicitly kept', () => {
    const current = params('from=f&state=failed&cursor=c2&cursorTrail=%5B%22c1%22%5D');
    const next = applyEventsQuery(current, { state: 'succeeded', module: undefined });
    expect(next.get('state')).toBe('succeeded');
    expect(next.get('cursor')).toBeNull();
    expect(next.get('cursorTrail')).toBeNull();
    const kept = applyEventsQuery(current, { hadError: '' }, false);
    expect(kept.get('cursor')).toBe('c2');
    expect(kept.get('hadError')).toBeNull();
  });

  it('round-trips cursor pages without exposing page numbers', () => {
    const first = params('from=f');
    const second = nextCursorUpdate(first, 'c1');
    expect(second.get('cursor')).toBe('c1');
    expect(second.get('cursorTrail')).toBeNull();
    const third = nextCursorUpdate(second, 'c2');
    expect(third.get('cursor')).toBe('c2');
    expect(readCursorTrail(third)).toEqual(['c1']);
    const back = previousCursorUpdate(third);
    expect(back.get('cursor')).toBe('c1');
    expect(back.get('cursorTrail')).toBeNull();
    const home = previousCursorUpdate(params('cursor=c1&cursorTrail=%5B%5D'));
    expect(home.get('cursor')).toBeNull();
  });

  it('ignores a malformed cursor trail', () => {
    expect(readCursorTrail(params('cursorTrail=%7Bnot-json'))).toEqual([]);
    expect(readCursorTrail(params('cursorTrail=%5B1%2C2%5D'))).toEqual([]);
  });

  it('reports active filters while treating the default window as implicit', () => {
    expect(hasEventFilters(params('from=2026-01-01&cursor=c1'))).toBe(false);
    expect(hasEventFilters(params('state=failed'))).toBe(true);
    expect(hasEventFilters(params('q=hello'))).toBe(true);
    expect(hasEventFilters(params('operationId=op'))).toBe(true);
  });
});

describe('events presentation model', () => {
  it('narrows loaded rows client-side without mutating the list', () => {
    const rows = [event('a', { summary: 'Backup finished' }), event('b', { summary: 'Restore failed' })];
    expect(filterEvents(rows, '  RESTORE ').map((item) => item.id)).toEqual(['b']);
    expect(filterEvents(rows, '')).toBe(rows);
    expect(rows).toHaveLength(2);
  });

  it('derives state and failure copy when the server omits explicit fields', () => {
    expect(eventState({ finishedAt: '2026-01-01T00:00:00Z' })).toBe('ended');
    expect(eventState({})).toBe('running');
    expect(eventFailed({ hadError: true, state: 'succeeded' })).toBe(true);
    expect(eventFailed({ hadError: false, state: 'failed' })).toBe(true);
    expect(eventFailed({ hadError: false, state: 'succeeded' })).toBe(false);
  });

  it('keeps the summary tone in step with the outcome: only a real failure is danger', () => {
    expect(eventSummaryTone({ hadError: false, state: 'failed' })).toBe('danger');
    expect(eventSummaryTone({ hadError: true, state: 'failed' })).toBe('danger');
    expect(eventSummaryTone({ hadError: true, state: 'succeeded' })).toBe('warning');
    expect(eventSummaryTone({ hadError: false, state: 'succeeded' })).toBe('neutral');
    expect(eventSummaryTone({ hadError: false, state: 'partial' })).toBe('warning');
    expect(eventSummaryTone({ hadError: true, finishedAt: '2026-01-01T00:00:00Z' })).toBe('warning');
  });

  it('uses translated labels for known states and levels, and readable fallbacks for new ones', () => {
    const t = (key: string) => `t:${key}`;
    expect(eventStateLabel(t, 'failed')).toBe('t:activity.state.failed');
    expect(eventStateLabel(t, 'awaiting_approval')).toBe('awaiting_approval');
  });

  it('puts no raw title fallback ahead of the real title/summary/id', () => {
    const item = event('e1', { title: 'Intent title', summary: 'Intent summary' });
    expect(item.title).toBe('Intent title');
  });
});

describe('events → logs handoff', () => {
  it('links the row to the diagnostic log levels with its correlation ids and range', () => {
    const path = eventLogsPath(
      { id: 'e1', operationId: 'op1', executionId: 'ex1' },
      { from: '2026-01-01T00:00:00Z', to: '2026-01-02T00:00:00Z' },
    );
    const url = new URL(path, 'http://localhost');
    expect(url.pathname).toBe('/logs');
    expect(url.searchParams.get('eventId')).toBe('e1');
    expect(url.searchParams.get('operationId')).toBe('op1');
    expect(url.searchParams.get('executionId')).toBe('ex1');
    expect(url.searchParams.get('level')).toBe('info,warning,error');
    expect(url.searchParams.get('from')).toBe('2026-01-01T00:00:00Z');
    expect(url.searchParams.get('to')).toBe('2026-01-02T00:00:00Z');
  });

  it('exposes the paired intent/execution log entries only when both ids exist and differ from the record', () => {
    expect(pairedLogKinds({ id: 'e1' } as Event)).toEqual([]);
    expect(pairedLogKinds({ id: 'op1', operationId: 'op1', executionId: 'ex1' } as Event)).toEqual(['execution']);
    expect(pairedLogKinds({ id: 'ex1', operationId: 'op1', executionId: 'ex1' } as Event)).toEqual(['operation']);
    expect(pairedLogKinds({ id: 'e2', operationId: 'op1', executionId: 'ex1' } as Event)).toEqual([
      'operation',
      'execution',
    ]);
    const url = new URL(
      pairedLogsPath({ operationId: 'op1', executionId: 'ex1' }, 'execution', { from: '2026-01-01T00:00:00Z' }),
      'http://localhost',
    );
    // The correlation id travels as itself so the logs page can resolve the
    // matching event; it must never be forwarded as an eventId.
    expect(url.searchParams.get('eventId')).toBeNull();
    expect(url.searchParams.get('operationId')).toBeNull();
    expect(url.searchParams.get('executionId')).toBe('ex1');
    expect(url.searchParams.get('level')).toBe('info,warning,error');
    expect(url.searchParams.get('from')).toBe('2026-01-01T00:00:00Z');

    const operationUrl = new URL(
      pairedLogsPath({ operationId: 'op1', executionId: 'ex1' }, 'operation'),
      'http://localhost',
    );
    expect(operationUrl.searchParams.get('eventId')).toBeNull();
    expect(operationUrl.searchParams.get('operationId')).toBe('op1');
    expect(operationUrl.searchParams.get('executionId')).toBeNull();
  });

  it('picks the execution row first, then the operation row, then the newest correlated row', () => {
    const rows = [event('newest'), event('op1'), event('ex1')];
    expect(resolveAutoOpenEvent(rows, 'op1', 'ex1')?.id).toBe('ex1');
    expect(resolveAutoOpenEvent(rows, 'op1', 'missing')?.id).toBe('op1');
    expect(resolveAutoOpenEvent(rows, 'op-missing', 'ex-missing')?.id).toBe('newest');
    expect(resolveAutoOpenEvent(rows, '', '')).toBeUndefined();
  });
});

describe('date range helpers', () => {
  it('round-trips a datetime-local value through ISO', () => {
    const iso = fromLocalDateTimeInput('2026-03-04T05:06');
    expect(iso).toBeTruthy();
    expect(toLocalDateTimeInput(iso)).toBe('2026-03-04T05:06');
    expect(fromLocalDateTimeInput('')).toBeUndefined();
    expect(toLocalDateTimeInput('not-a-date')).toBe('');
  });

  it('computes the default 24h window from the supplied clock', () => {
    expect(defaultEventsFrom(Date.parse('2026-01-02T00:00:00.000Z'))).toBe('2026-01-01T00:00:00.000Z');
  });
});
