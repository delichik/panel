import type { DebugTaskDefinition, DebugTaskRuntime, DebugTaskSnapshot } from '@/types/debug';
import type { ClearRuntimeDataStatus } from '@/api/debug';

/** Legacy alias keys from the old diagnostics payload, in the order the old workbench showed them. */
export const TASK_METRIC_ORDER = [
  'eventRunnerRunning',
  'registeredEventTypes',
  'executableEventTypes',
  'periodicEventTypes',
  'runningEventExecutions',
  'workerRunning',
  'registeredTypes',
  'executableTypes',
  'periodicTypes',
  'runningExecutions',
] as const;

/** Payload leaf that never belongs in the scalar runtime metric grid. */
const DEFINITION_KEYS = new Set(['definitions', 'eventDefinitions']);

export interface TaskMetric {
  key: string;
  value: string;
}

function taskRuntime(snapshot: DebugTaskSnapshot): DebugTaskRuntime {
  return snapshot.eventRuntime ?? snapshot.tasks ?? {};
}

/** Scalar counters from the event runtime; definitions are rendered in their own table. */
export function taskMetrics(snapshot: DebugTaskSnapshot, notAvailable: string, yes: string, no: string): TaskMetric[] {
  const runtime = taskRuntime(snapshot);
  const keys = Object.keys(runtime).filter((key) => {
    if (DEFINITION_KEYS.has(key)) return false;
    const value = runtime[key];
    return value === null || value === undefined || ['string', 'number', 'boolean'].includes(typeof value);
  });
  const order = TASK_METRIC_ORDER as readonly string[];
  keys.sort((left, right) => {
    const leftIndex = order.indexOf(left);
    const rightIndex = order.indexOf(right);
    if (leftIndex !== -1 && rightIndex !== -1) return leftIndex - rightIndex;
    if (leftIndex !== -1) return -1;
    if (rightIndex !== -1) return 1;
    return left.localeCompare(right);
  });
  return keys.map((key) => {
    const value = runtime[key];
    let text: string;
    if (value === null || value === undefined || value === '') text = notAvailable;
    else if (typeof value === 'boolean') text = value ? yes : no;
    else text = String(value);
    return { key, value: text };
  });
}

/** Task definitions from either the current or the legacy payload key. */
export function taskDefinitions(snapshot: DebugTaskSnapshot): DebugTaskDefinition[] {
  const runtime = taskRuntime(snapshot);
  const list = runtime.eventDefinitions ?? runtime.definitions;
  return Array.isArray(list) ? list : [];
}

/** Kind flags shown in the task definitions table. */
export function taskKindKeys(definition: DebugTaskDefinition): Array<'debugPage.executable' | 'debugPage.periodic' | 'debugPage.hidden'> {
  const keys: Array<'debugPage.executable' | 'debugPage.periodic' | 'debugPage.hidden'> = [];
  if (definition.executable) keys.push('debugPage.executable');
  if (definition.periodic) keys.push('debugPage.periodic');
  if (definition.hidden) keys.push('debugPage.hidden');
  return keys;
}

/** Allowed manual actions shown in the task definitions table. */
export function taskActionKeys(definition: DebugTaskDefinition): Array<'common.runNow' | 'common.retry'> {
  const keys: Array<'common.runNow' | 'common.retry'> = [];
  if (definition.allowRunNow) keys.push('common.runNow');
  if (definition.allowRetry) keys.push('common.retry');
  return keys;
}

/** Old workbench formatting: `!value` is `0 B`, binary unit steps. */
export function formatBytes(value: unknown): string {
  const bytes = typeof value === 'number' && Number.isFinite(value) ? value : Number(value);
  if (!bytes || !Number.isFinite(bytes)) return '0 B';
  const negative = bytes < 0 ? '-' : '';
  const absolute = Math.abs(bytes);
  const units = ['B', 'KB', 'MB', 'GB'];
  let index = 0;
  let size = absolute;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${negative}${size.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

/** Human duration for `staleQueuedAfterSeconds`; `undefined` when the value is unavailable. */
export function formatSeconds(value: number | null | undefined): string | undefined {
  if (value === null || value === undefined || value < 0 || !Number.isFinite(value)) return undefined;
  if (value < 60) return `${Math.round(value)}s`;
  if (value < 3600) return `${Math.round(value / 60)}m`;
  if (value < 86400) return `${Math.round(value / 3600)}h`;
  return `${Math.round(value / 86400)}d`;
}

/** Stages the cleanup pipeline reports, newest last. */
export const CLEANUP_STAGES = [
  'stopping_workers',
  'clearing_coordination',
  'clearing_logs',
  'clearing_metrics',
  'compacting',
  'resuming_workers',
  'completed',
] as const;

export function cleanupStageKey(stage: string | undefined): string | undefined {
  if (!stage) return undefined;
  return (CLEANUP_STAGES as readonly string[]).includes(stage) ? `debugPage.cleanup.stage.${stage}` : undefined;
}

export type CleanupTone = 'neutral' | 'warning' | 'danger' | 'success';

/** Aggregate tone for the latest cleanup snapshot. */
export function cleanupTone(
  queryFailed: boolean,
  resultMissing: boolean,
  status: ClearRuntimeDataStatus | null,
): CleanupTone {
  if (queryFailed || resultMissing || status?.running) return 'warning';
  if (status?.status === 'failed') return 'danger';
  if (status?.status === 'succeeded') return 'success';
  return 'neutral';
}

/** Translation key for the latest cleanup state, including the two unconfirmed variants. */
export function cleanupLabelKey(
  queryFailed: boolean,
  resultMissing: boolean,
  status: ClearRuntimeDataStatus | null,
): string {
  if (queryFailed || resultMissing) return 'debugPage.cleanup.unconfirmed';
  if (!status) return 'debugPage.cleanup.checking';
  return `debugPage.cleanup.status.${status.status}`;
}

/** Failure hint key once a cleanup run ends in `failed`; `undefined` for other states. */
export function cleanupFailureKey(status: ClearRuntimeDataStatus | null): string | undefined {
  if (!status || status.running || status.status !== 'failed') return undefined;
  if (status.cleared) return 'debugPage.cleanup.resumeFailed';
  if (status.failedStage === 'stopping_workers') return 'debugPage.cleanup.pauseFailed';
  return 'debugPage.cleanup.partialFailure';
}

/** Address of the local pprof index; tooling accepts a bare host:port. */
export function pprofUrl(address: string | undefined): string | null {
  if (!address) return null;
  const trimmed = address.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  return /^https?:\/\//i.test(trimmed) ? `${trimmed}/debug/pprof/` : `http://${trimmed}/debug/pprof/`;
}
