import { describe, expect, it } from 'vitest';
import { DIAGNOSE_LOG_LEVELS } from '@/api/activityReference';
import type { LogLine } from '@/types/events';
import {
  LOGS_PAGE_SIZE,
  applyLogsQuery,
  hasLogFilters,
  levelPresetValues,
  lineField,
  lineMessage,
  lineTimestamp,
  needsCorrelationResolve,
  readLogsQuery,
  readLogsState,
} from './logsModel';

const params = (value = '') => new URLSearchParams(value);

describe('logs URL state', () => {
  it('uses the URL as source of truth and defaults to diagnostic levels for a global scan', () => {
    const state = readLogsState(params(''));
    expect(state).toMatchObject({
      eventId: '',
      levelParam: '',
      level: DIAGNOSE_LOG_LEVELS,
      after: '',
      operationId: '',
      executionId: '',
    });
    expect(readLogsQuery(state)).toEqual({
      eventId: undefined,
      level: DIAGNOSE_LOG_LEVELS,
      limit: LOGS_PAGE_SIZE,
      after: undefined,
    });
  });

  it('reads eventId, level, after and correlation filters from the URL', () => {
    const state = readLogsState(
      params('eventId=e1&level=error&after=2026-01-01T00%3A00%3A00Z&operationId=op1&executionId=ex1&from=f&to=t'),
    );
    expect(state).toMatchObject({
      eventId: 'e1',
      levelParam: 'error',
      level: 'error',
      after: '2026-01-01T00:00:00Z',
      operationId: 'op1',
      executionId: 'ex1',
      from: 'f',
      to: 't',
    });
    expect(readLogsQuery(state)).toEqual({
      eventId: 'e1',
      level: 'error',
      limit: LOGS_PAGE_SIZE,
      after: '2026-01-01T00:00:00Z',
    });
  });

  it('accepts the old streamId alias', () => {
    expect(readLogsState(params('streamId=s1')).eventId).toBe('s1');
    expect(readLogsState(params('eventId=e1&streamId=s1')).eventId).toBe('e1');
  });

  it('clears the older cursor by default when filters change, but keeps it on page moves', () => {
    const current = params('eventId=e1&level=error&after=c2');
    const filtered = applyLogsQuery(current, { eventId: 'e2' });
    expect(filtered.get('eventId')).toBe('e2');
    expect(filtered.get('level')).toBe('error');
    expect(filtered.get('after')).toBeNull();
    const moved = applyLogsQuery(current, { after: '' }, false);
    expect(moved.get('after')).toBeNull();
    const next = applyLogsQuery(current, { after: 'c3' }, false);
    expect(next.get('after')).toBe('c3');
  });

  it('only offers custom level values as an extra option', () => {
    expect(levelPresetValues('error')).not.toContain('error,debug');
    expect(levelPresetValues('error')).toHaveLength(4);
    expect(levelPresetValues('error,debug')).toContain('error,debug');
    expect(levelPresetValues(DIAGNOSE_LOG_LEVELS)).toHaveLength(4);
  });

  it('detects active narrowing and pending correlation resolution', () => {
    expect(hasLogFilters(readLogsState(params('')))).toBe(false);
    expect(hasLogFilters(readLogsState(params('level=' + DIAGNOSE_LOG_LEVELS)))).toBe(false);
    expect(hasLogFilters(readLogsState(params('level=error')))).toBe(true);
    expect(hasLogFilters(readLogsState(params('eventId=e1')))).toBe(true);
    expect(needsCorrelationResolve(readLogsState(params('operationId=op1')))).toBe(true);
    expect(needsCorrelationResolve(readLogsState(params('operationId=op1&eventId=e1')))).toBe(false);
    expect(needsCorrelationResolve(readLogsState(params('')))).toBe(false);
  });
});

describe('log line helpers', () => {
  it('reads structured fields defensively', () => {
    const line = {
      ts: '2026-01-01T00:00:00Z',
      level: 'error',
      eventId: 'e1',
      errorCode: ' E_TIMEOUT ',
      error: 'Gateway timeout',
      detail: 'node did not answer',
      attempt: 2,
      retry: false,
      nested: { a: 1 },
      msg: 'failed',
    } as unknown as LogLine;
    expect(lineField(line, 'errorCode')).toBe('E_TIMEOUT');
    expect(lineField(line, 'attempt')).toBe('2');
    expect(lineField(line, 'retry')).toBe('false');
    expect(lineField(line, 'nested')).toBe('');
    expect(lineField(line, 'missing')).toBe('');
    expect(lineMessage(line)).toBe('failed');
    expect(lineTimestamp(line)).toBe('2026-01-01T00:00:00Z');
  });

  it('keeps non-string messages readable by falling back to JSON', () => {
    const line = { msg: { error: 'boom' }, ts: 1735689600000 } as unknown as LogLine;
    expect(lineMessage(line)).toBe('{"msg":{"error":"boom"},"ts":1735689600000}');
    expect(lineTimestamp(line)).toBe(1735689600000);
    expect(lineTimestamp({} as LogLine)).toBeUndefined();
  });
});
