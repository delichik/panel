import { describe, expect, it } from 'vitest';
import type { ClearRuntimeDataStatus } from '@/api/debug';
import type { DebugTaskSnapshot } from '@/types/debug';
import {
  CLEANUP_STAGES,
  cleanupFailureKey,
  cleanupLabelKey,
  cleanupStageKey,
  cleanupTone,
  formatBytes,
  formatSeconds,
  pprofUrl,
  taskActionKeys,
  taskDefinitions,
  taskKindKeys,
  taskMetrics,
} from './debugModel';

describe('debug runtime metric model (UI-DBG-004)', () => {
  it('lists scalar counters in the old order and never stringifies task definitions', () => {
    const snapshot = {
      collectedAt: '2026-01-01T00:00:00Z',
      eventRuntime: {
        workerRunning: true,
        eventRunnerRunning: false,
        registeredEventTypes: 12,
        runningEventExecutions: 0,
        eventDefinitions: [{ type: 'backup' }],
        definitions: [{ type: 'legacy' }],
      },
    } as unknown as DebugTaskSnapshot;
    expect(taskMetrics(snapshot, 'n/a', 'yes', 'no')).toEqual([
      { key: 'eventRunnerRunning', value: 'no' },
      { key: 'registeredEventTypes', value: '12' },
      { key: 'runningEventExecutions', value: '0' },
      { key: 'workerRunning', value: 'yes' },
    ]);
  });

  it('supports the legacy tasks payload and missing values', () => {
    const snapshot = {
      collectedAt: '2026-01-01T00:00:00Z',
      tasks: {
        workerRunning: null,
        registeredTypes: 3,
        empty: '',
        extraMetric: 'x',
        definitions: [{ type: 'legacy', executable: true, periodic: false, hidden: false }],
      },
    } as unknown as DebugTaskSnapshot;
    expect(taskMetrics(snapshot, '—', 'yes', 'no')).toEqual([
      { key: 'workerRunning', value: '—' },
      { key: 'registeredTypes', value: '3' },
      { key: 'empty', value: '—' },
      { key: 'extraMetric', value: 'x' },
    ]);
    expect(taskDefinitions(snapshot)).toEqual([
      { type: 'legacy', executable: true, periodic: false, hidden: false },
    ]);
  });

  it('prefers eventDefinitions over legacy definitions and never invents a list', () => {
    const current = {
      eventRuntime: { eventDefinitions: [{ type: 'current', executable: true, periodic: true, allowRunNow: true }] },
    } as unknown as DebugTaskSnapshot;
    expect(taskDefinitions(current)[0].type).toBe('current');
    expect(taskDefinitions({ collectedAt: 'x' } as DebugTaskSnapshot)).toEqual([]);
    expect(taskKindKeys({ type: 't', executable: true, periodic: true, hidden: true } as never)).toEqual([
      'debugPage.executable',
      'debugPage.periodic',
      'debugPage.hidden',
    ]);
    expect(taskActionKeys({ type: 't', allowRunNow: true, allowRetry: true } as never)).toEqual([
      'common.runNow',
      'common.retry',
    ]);
    expect(taskKindKeys({ type: 't' } as never)).toEqual([]);
    expect(taskActionKeys({ type: 't' } as never)).toEqual([]);
  });
});

describe('debug formatting helpers', () => {
  it('formats byte sizes with binary steps and a zero fallback', () => {
    expect(formatBytes(undefined)).toBe('0 B');
    expect(formatBytes(null)).toBe('0 B');
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes('not-a-number')).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatBytes(3 * 1024 ** 3)).toBe('3.0 GB');
  });

  it('formats stale thresholds without pretending unknown is zero', () => {
    expect(formatSeconds(undefined)).toBeUndefined();
    expect(formatSeconds(null)).toBeUndefined();
    expect(formatSeconds(-1)).toBeUndefined();
    expect(formatSeconds(0)).toBe('0s');
    expect(formatSeconds(45)).toBe('45s');
    expect(formatSeconds(120)).toBe('2m');
    expect(formatSeconds(7200)).toBe('2h');
    expect(formatSeconds(172800)).toBe('2d');
  });

  it('builds the pprof URL from a bare or full address', () => {
    expect(pprofUrl(undefined)).toBeNull();
    expect(pprofUrl('   ')).toBeNull();
    expect(pprofUrl('127.0.0.1:6060')).toBe('http://127.0.0.1:6060/debug/pprof/');
    expect(pprofUrl('http://127.0.0.1:6060/')).toBe('http://127.0.0.1:6060/debug/pprof/');
  });
});

describe('runtime cleanup presentation model (UI-DBG-007)', () => {
  const status = (overrides: Partial<ClearRuntimeDataStatus> = {}): ClearRuntimeDataStatus =>
    ({ cleared: false, running: false, status: 'idle', ...overrides }) as ClearRuntimeDataStatus;

  it('maps every cleanup stage to a translation key only when known', () => {
    for (const stage of CLEANUP_STAGES) {
      expect(cleanupStageKey(stage)).toBe(`debugPage.cleanup.stage.${stage}`);
    }
    expect(cleanupStageKey('future_stage')).toBeUndefined();
    expect(cleanupStageKey(undefined)).toBeUndefined();
  });

  it('keeps query failures and missing results as unconfirmed warnings instead of success', () => {
    expect(cleanupTone(false, false, status({ status: 'succeeded', cleared: true }))).toBe('success');
    expect(cleanupTone(true, false, status({ status: 'succeeded' }))).toBe('warning');
    expect(cleanupTone(false, true, status({ status: 'succeeded' }))).toBe('warning');
    expect(cleanupTone(false, false, status({ status: 'running', running: true }))).toBe('warning');
    expect(cleanupTone(false, false, status({ status: 'failed' }))).toBe('danger');
    expect(cleanupTone(false, false, null)).toBe('neutral');
    expect(cleanupLabelKey(true, false, status({ status: 'succeeded' }))).toBe('debugPage.cleanup.unconfirmed');
    expect(cleanupLabelKey(false, true, status({ status: 'idle' }))).toBe('debugPage.cleanup.unconfirmed');
    expect(cleanupLabelKey(false, false, null)).toBe('debugPage.cleanup.checking');
    expect(cleanupLabelKey(false, false, status({ status: 'running' }))).toBe('debugPage.cleanup.status.running');
  });

  it('distinguishes resume, pause and partial failures using server evidence only', () => {
    expect(cleanupFailureKey(null)).toBeUndefined();
    expect(cleanupFailureKey(status({ status: 'succeeded' }))).toBeUndefined();
    expect(cleanupFailureKey(status({ status: 'failed', cleared: true }))).toBe('debugPage.cleanup.resumeFailed');
    expect(cleanupFailureKey(status({ status: 'failed', failedStage: 'stopping_workers' }))).toBe(
      'debugPage.cleanup.pauseFailed',
    );
    expect(cleanupFailureKey(status({ status: 'failed', failedStage: 'clearing_logs' }))).toBe(
      'debugPage.cleanup.partialFailure',
    );
  });
});
