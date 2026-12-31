/**
 * Readable labels for raw application/runtime enums and common error text.
 *
 * Backend DTOs carry machine values (`partially_deployed`, `exited`, operation
 * stages, ...). Known values are translated through existing dictionary keys;
 * unknown values fall back to the original text so no state is ever hidden.
 */
export type TranslateFn = (key: string, params?: Record<string, string | number>) => string;

function tryTranslate(t: TranslateFn, key: string): string | null {
  const label = t(key);
  return label && label !== key ? label : null;
}

const RUNTIME_STATUS_KEYS: Record<string, string> = {
  partially_deployed: 'appsUi.status.partiallyDeployed',
  running: 'applicationsPage.instanceStatus.running',
  exited: 'applicationsPage.instanceStatus.exited',
  stopped: 'applicationsPage.instanceStatus.stopped',
};

/** Localized runtime/deployment status; unknown values stay raw. */
export function runtimeStatusLabel(raw: string | null | undefined, t: TranslateFn): string {
  const value = (raw ?? '').trim();
  if (!value) return '';
  const normalized = value.toLowerCase();
  const key = RUNTIME_STATUS_KEYS[normalized] ?? `applicationsPage.status.${normalized}`;
  return tryTranslate(t, key) ?? tryTranslate(t, `applicationOperationsPage.status.${normalized}`) ?? value;
}

/** Localized instance/container status; unknown values stay raw. */
export function instanceStatusLabel(raw: string | null | undefined, t: TranslateFn): string {
  const value = (raw ?? '').trim();
  if (!value) return '';
  return tryTranslate(t, `applicationsPage.instanceStatus.${value.toLowerCase()}`) ?? value;
}

/** Localized lifecycle operation status; unknown values stay raw. */
export function operationStatusLabel(raw: string | null | undefined, t: TranslateFn): string {
  const value = (raw ?? '').trim();
  if (!value) return '';
  const normalized = value.toLowerCase();
  if (normalized === 'waiting') return tryTranslate(t, 'appsUi.status.waiting') ?? value;
  if (normalized === 'execution_monitoring') return tryTranslate(t, 'appsUi.runtime.monitoring') ?? value;
  return tryTranslate(t, `applicationsPage.operationStatus.${normalized}`)
    ?? tryTranslate(t, `applicationOperationsPage.status.${normalized}`)
    ?? tryTranslate(t, `applicationsPage.status.${normalized}`)
    ?? value;
}

/** Localized operation type (`apply`, `deploy`, ...); unknown values stay raw. */
export function operationTypeLabel(raw: string | null | undefined, t: TranslateFn): string {
  const value = (raw ?? '').trim();
  if (!value) return '';
  return tryTranslate(t, `applicationOperationsPage.action.${value.toLowerCase()}`) ?? value;
}

/** Localized operation stage (`verify_running`, `create_container`, ...); unknown values stay raw. */
export function operationStageLabel(raw: string | null | undefined, t: TranslateFn): string {
  const value = (raw ?? '').trim();
  if (!value) return '';
  const normalized = value.toLowerCase();
  if (normalized === 'cleanup_legacy_workspace') return tryTranslate(t, 'appsUi.stage.cleanupLegacyWorkspace') ?? value;
  return tryTranslate(t, `applicationOperationsPage.stage.${normalized}`)
    ?? tryTranslate(t, `applicationOperationsPage.action.${normalized}`)
    ?? value;
}

export type AppErrorInput = string | null | undefined | Array<string | null | undefined>;

export interface AppErrorDescription {
  /** Short readable headline in the current language. */
  summary: string;
  /** Original messages kept behind a disclosure when a summary replaces them. */
  raw: string[];
}

interface ErrorPattern {
  pattern: RegExp;
  key: string;
  params?: (match: RegExpExecArray) => Record<string, string | number>;
}

const ERROR_PATTERNS: ErrorPattern[] = [
  { pattern: /^health check timed out\.?$/i, key: 'appsUi.error.healthCheckTimedOut' },
  { pattern: /^(?:.*\s)?agent report (?:is stale|stale|stream timed out).*$/i, key: 'appsUi.error.agentReportStale' },
  { pattern: /^(?:the )?worker exited after retry budget (?:was )?exhausted\.?$/i, key: 'appsUi.error.retryBudgetExhausted' },
  {
    pattern: /^(?:(?:the )?(?:app|container|process|worker) exited with (?:exit )?code|exit code) (?<code>-?\d+)\.?$/i,
    key: 'appsUi.error.exitCode',
    params: (match) => ({ code: match.groups?.code ?? '' }),
  },
  { pattern: /^(?:the )?readiness probe failed\.?$/i, key: 'appsUi.error.readinessProbeFailed' },
  {
    pattern: /^(?:canary )?probe failed: (?<path>\S+) returned (?<status>\d+) for (?<count>\d+) consecutive checks\.?$/i,
    key: 'appsUi.error.probeFailed',
    params: (match) => ({
      path: match.groups?.path ?? '',
      status: match.groups?.status ?? '',
      count: match.groups?.count ?? '',
    }),
  },
  { pattern: /^(?:canary )?(?:health )?probe failed\.?$/i, key: 'appsUi.error.probeFailedShort' },
  { pattern: /^(?:failed to fetch|networkerror|network request failed|load failed)\.?$/i, key: 'appsUi.error.network' },
  { pattern: /^(?:request|operation|connection|deployment) timed out(?: after .+)?\.?$/i, key: 'appsUi.error.timedOut' },
  { pattern: /^context deadline exceeded\.?$/i, key: 'appsUi.error.timedOut' },
];

/**
 * Turns one or more raw error messages into a readable summary plus the
 * original texts. A known runtime error is summarized; otherwise the first raw
 * message is the summary and any extra details stay available below it.
 */
export function describeAppError(input: AppErrorInput, t: TranslateFn): AppErrorDescription | null {
  const items = (Array.isArray(input) ? input : [input])
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((item): item is string => item !== '');
  const unique = Array.from(new Set(items));
  if (!unique.length) return null;
  for (const item of unique) {
    for (const rule of ERROR_PATTERNS) {
      const match = rule.pattern.exec(item);
      if (!match) continue;
      const summary = rule.params ? t(rule.key, rule.params(match)) : t(rule.key);
      if (summary && summary !== rule.key) return { summary, raw: unique };
    }
  }
  return { summary: unique[0], raw: unique.slice(1) };
}
