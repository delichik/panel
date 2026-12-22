import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Activity,
  CircleCheck,
  Clock3,
  Database,
  ExternalLink,
  Gauge,
  ListChecks,
  Pause,
  Play,
  RefreshCw,
  Trash2,
  TriangleAlert,
} from '@/icons';
import { Page, PageBody, PageHeader } from '@/components/layout/Page';
import {
  Badge,
  Button,
  EmptyState,
  InfoBar,
  Skeleton,
  Switch,
  Table,
  Tabs,
  useToast,
  type Tone,
} from '@/components/ui';
import { useI18n } from '@/i18n';
import { debugApi, type ClearRuntimeDataStatus } from '@/api/debug';
import type { DebugDatabaseSnapshots, DebugPprofStatus, DebugRuntimeSnapshot, DebugTaskSnapshot } from '@/types/debug';
import { useSessionStore } from '@/stores/session';
import { formatDateTime } from '@/utils/datetime';
import { useRuntimeCleanup } from './useRuntimeCleanup';
import { ClearRuntimeDataDialog } from './ClearRuntimeDataDialog';
import {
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
import './debug.css';

type DebugTab = 'runtime' | 'tasks' | 'database';

const POLL_INTERVAL_MS = 8000;

type Translate = ReturnType<typeof useI18n>['t'];

function na(value: string | undefined | null, t: Translate): string {
  return value === undefined || value === null || value === '' ? t('common.notAvailable') : value;
}

function RetryButton({ onClick, loading }: { onClick: () => void; loading?: boolean }) {
  const { t } = useI18n();
  return (
    <Button
      variant="secondary"
      size="sm"
      icon={<RefreshCw size={14} aria-hidden="true" />}
      loading={loading}
      onClick={onClick}
    >
      {t('common.retry')}
    </Button>
  );
}

function StaleNote({ error, loading, onRetry }: { error: string; loading: boolean; onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <InfoBar tone="warning" title={t('debugPage.staleSnapshot')}>
      <div className="dbg-inline-error">
        <span className="dbg-inline-error__text">{error}</span>
        <RetryButton onClick={onRetry} loading={loading} />
      </div>
    </InfoBar>
  );
}

function SectionSkeleton({ cards = 2 }: { cards?: number }) {
  const { t } = useI18n();
  return (
    <div className="dbg-skeleton" role="status" aria-label={t('common.loading')}>
      <div className="dbg-metrics">
        {Array.from({ length: Math.min(cards, 3) }, (_, index) => (
          <div key={index} className="dbg-card dbg-skeleton__card">
            <Skeleton width={36} height={36} radius={10} />
            <div className="dbg-skeleton__lines">
              <Skeleton width="55%" height={12} />
              <Skeleton width="38%" height={22} />
            </div>
          </div>
        ))}
      </div>
      <div className="dbg-card dbg-skeleton__block">
        <Skeleton width={180} height={16} />
        <Skeleton lines={4} height={12} />
      </div>
    </div>
  );
}

function SectionError({
  error,
  loading,
  onRetry,
  icon,
}: {
  error: string;
  loading: boolean;
  onRetry: () => void;
  icon?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div role="alert" className="dbg-empty">
      <EmptyState
        icon={icon ?? <TriangleAlert size={28} aria-hidden="true" />}
        title={t('common.loadFailed')}
        description={error}
        action={<RetryButton onClick={onRetry} loading={loading} />}
      />
    </div>
  );
}

/* ---------------------------------- Runtime ---------------------------------- */

function RuntimeTab({
  snapshot,
  loading,
  error,
  onRetry,
}: {
  snapshot: DebugRuntimeSnapshot | null;
  loading: boolean;
  error: string;
  onRetry: () => void;
}) {
  const { t } = useI18n();

  if (loading && !snapshot) return <SectionSkeleton cards={3} />;
  if (error && !snapshot) return <SectionError error={error} loading={loading} onRetry={onRetry} icon={<Gauge size={28} />} />;
  if (!snapshot) {
    return (
      <EmptyState
        icon={<Gauge size={28} aria-hidden="true" />}
        title={t('debugPage.empty')}
        description={t('debugPage.emptyHint')}
        action={<RetryButton onClick={onRetry} loading={loading} />}
      />
    );
  }

  const { process, memory } = snapshot;
  const uptime =
    process.uptimeSeconds === undefined || process.uptimeSeconds === null
      ? t('common.notAvailable')
      : `${process.uptimeSeconds}s`;
  const heapRaw = memory.heapAllocBytes ?? memory.allocBytes;
  const heap =
    heapRaw === undefined || heapRaw === null || heapRaw === ''
      ? t('common.notAvailable')
      : formatBytes(Number(heapRaw));

  return (
    <div className="dbg-tab">
      {error ? <StaleNote error={error} loading={loading} onRetry={onRetry} /> : null}
      <div className="dbg-metrics">
        <article className="dbg-card dbg-metric">
          <span className="dbg-metric__icon" aria-hidden="true">
            <Clock3 size={18} />
          </span>
          <div className="dbg-metric__text">
            <span className="dbg-metric__label">{t('debugPage.uptime')}</span>
            <strong className="dbg-metric__value">{uptime}</strong>
          </div>
        </article>
        <article className="dbg-card dbg-metric">
          <span className="dbg-metric__icon" aria-hidden="true">
            <Activity size={18} />
          </span>
          <div className="dbg-metric__text">
            <span className="dbg-metric__label">{t('debugPage.goroutines')}</span>
            <strong className="dbg-metric__value">{na(String(process.goroutineCount), t)}</strong>
          </div>
        </article>
        <article className="dbg-card dbg-metric">
          <span className="dbg-metric__icon" aria-hidden="true">
            <Gauge size={18} />
          </span>
          <div className="dbg-metric__text">
            <span className="dbg-metric__label">{t('debugPage.heap')}</span>
            <strong className="dbg-metric__value">{heap}</strong>
          </div>
        </article>
      </div>
      <article className="dbg-card">
        <header className="dbg-card__head">
          <span className="dbg-card__icon" aria-hidden="true">
            <Activity size={17} />
          </span>
          <h2 className="dbg-card__title">{t('debugPage.process')}</h2>
        </header>
        <dl className="dbg-defs dbg-defs--4">
          <div className="dbg-def">
            <dt>PID</dt>
            <dd className="dbg-mono">{na(String(process.pid), t)}</dd>
          </div>
          <div className="dbg-def">
            <dt>{t('debugPage.goVersion')}</dt>
            <dd className="dbg-mono">{na(process.goVersion, t)}</dd>
          </div>
          <div className="dbg-def">
            <dt>{t('debugPage.platform')}</dt>
            <dd className="dbg-mono">
              {process.os || process.architecture
                ? `${process.os || t('common.notAvailable')} / ${process.architecture || t('common.notAvailable')}`
                : t('common.notAvailable')}
            </dd>
          </div>
          <div className="dbg-def">
            <dt>{t('debugPage.cpu')}</dt>
            <dd className="dbg-mono">{na(String(process.cpuCount), t)}</dd>
          </div>
        </dl>
      </article>
    </div>
  );
}

/* ---------------------------------- Tasks ---------------------------------- */

function TasksTab({
  snapshot,
  loading,
  error,
  onRetry,
  paused,
}: {
  snapshot: DebugTaskSnapshot | null;
  loading: boolean;
  error: string;
  onRetry: () => void;
  paused: boolean;
}) {
  const { t } = useI18n();

  const metrics = useMemo(
    () =>
      snapshot
        ? taskMetrics(snapshot, t('common.notAvailable'), t('debugPage.yes'), t('debugPage.no'))
        : [],
    [snapshot, t],
  );
  const definitions = useMemo(() => (snapshot ? taskDefinitions(snapshot) : []), [snapshot]);

  if (loading && !snapshot) return <SectionSkeleton cards={1} />;
  if (error && !snapshot) return <SectionError error={error} loading={loading} onRetry={onRetry} icon={<ListChecks size={28} />} />;
  if (!snapshot) {
    return (
      <EmptyState
        icon={<ListChecks size={28} aria-hidden="true" />}
        title={t('debugPage.empty')}
        description={t('debugPage.emptyHint')}
        action={<RetryButton onClick={onRetry} loading={loading} />}
      />
    );
  }

  return (
    <div className="dbg-tab">
      {error ? <StaleNote error={error} loading={loading} onRetry={onRetry} /> : null}
      <div className="dbg-two-col">
        <article className="dbg-card">
          <header className="dbg-card__head">
            <span className="dbg-card__icon" aria-hidden="true">
              <Activity size={17} />
            </span>
            <h2 className="dbg-card__title">{t('debugPage.taskRuntime')}</h2>
          </header>
          {metrics.length > 0 ? (
            <dl className="dbg-tiles">
              {metrics.map((metric) => {
                const label = t(`debugPage.metric.${metric.key}`);
                return (
                  <div key={metric.key} className="dbg-tile">
                    <dt className="dbg-tile__label" title={metric.key}>
                      {label === `debugPage.metric.${metric.key}` ? metric.key : label}
                    </dt>
                    <dd className="dbg-tile__value">{metric.value}</dd>
                  </div>
                );
              })}
            </dl>
          ) : (
            <p className="dbg-muted">{t('common.notAvailable')}</p>
          )}
        </article>
        <aside className="dbg-card dbg-polling" aria-label={t('debugPage.polling')}>
          <header className="dbg-card__head">
            <span className="dbg-card__icon" aria-hidden="true">
              <Clock3 size={17} />
            </span>
            <h2 className="dbg-card__title">{t('debugPage.polling')}</h2>
          </header>
          <p className="dbg-polling__state">
            <span
              className={paused ? 'dbg-dot dbg-dot--paused' : 'dbg-dot dbg-dot--live'}
              aria-hidden="true"
            />
            {paused ? t('debugPage.pausedHint') : t('debugPage.runningHint')}
          </p>
          <p className="dbg-polling__meta">
            <RefreshCw size={13} aria-hidden="true" />
            {t('ops.debug.pollInterval', { seconds: POLL_INTERVAL_MS / 1000 })}
          </p>
        </aside>
      </div>
      <article className="dbg-card">
        <header className="dbg-card__head">
          <span className="dbg-card__icon" aria-hidden="true">
            <ListChecks size={17} />
          </span>
          <h2 className="dbg-card__title">{t('debugPage.taskDefinitions')}</h2>
          {definitions.length > 0 ? <Badge tone="neutral">{definitions.length}</Badge> : null}
        </header>
        {definitions.length === 0 ? (
          <EmptyState compact icon={<ListChecks size={24} aria-hidden="true" />} title={t('debugPage.noTaskDefinitions')} />
        ) : (
          <Table stickyHeader wrapClassName="dbg-table-scroll" density="sm">
            <thead>
              <tr>
                <th scope="col">{t('common.type')}</th>
                <th scope="col">{t('debugPage.kind')}</th>
                <th scope="col">{t('debugPage.actionsColumn')}</th>
                <th scope="col">{t('debugPage.concurrencyPolicy')}</th>
                <th scope="col" className="dbg-num">
                  {t('debugPage.maxRetries')}
                </th>
                <th scope="col" className="dbg-num">
                  {t('debugPage.staleQueuedAfter')}
                </th>
              </tr>
            </thead>
            <tbody>
              {definitions.map((definition) => {
                const kindKeys = taskKindKeys(definition);
                const actionKeys = taskActionKeys(definition);
                return (
                  <tr key={definition.type}>
                    <td>
                      <code className="dbg-type">{definition.type}</code>
                    </td>
                    <td>
                      {kindKeys.length > 0
                        ? kindKeys.map((key) => t(key)).join(' / ')
                        : t('common.notAvailable')}
                    </td>
                    <td>
                      {actionKeys.length > 0
                        ? actionKeys.map((key) => t(key)).join(' / ')
                        : t('common.notAvailable')}
                    </td>
                    <td>{na(definition.concurrencyPolicy, t)}</td>
                    <td className="dbg-num dbg-mono">{na(String(definition.defaultMaxRetries), t)}</td>
                    <td className="dbg-num dbg-mono">
                      {formatSeconds(definition.staleQueuedAfterSeconds) ?? t('common.notAvailable')}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </article>
    </div>
  );
}

/* --------------------------------- Database --------------------------------- */

function DatabaseTab({
  snapshot,
  loading,
  error,
  onRetry,
}: {
  snapshot: DebugDatabaseSnapshots | null;
  loading: boolean;
  error: string;
  onRetry: () => void;
}) {
  const { t } = useI18n();

  if (loading && !snapshot) return <SectionSkeleton cards={2} />;
  if (error && !snapshot) return <SectionError error={error} loading={loading} onRetry={onRetry} icon={<Database size={28} />} />;
  if (!snapshot) {
    return (
      <EmptyState
        icon={<Database size={28} aria-hidden="true" />}
        title={t('debugPage.empty')}
        description={t('debugPage.emptyHint')}
        action={<RetryButton onClick={onRetry} loading={loading} />}
      />
    );
  }

  const databases = snapshot.databases ?? [];
  const healthyCount = databases.filter((database) => database.healthy).length;
  const usedBytes = databases.reduce((sum, database) => sum + (Number(database.usedBytes) || 0), 0);

  return (
    <div className="dbg-tab">
      {error ? <StaleNote error={error} loading={loading} onRetry={onRetry} /> : null}
      <article className="dbg-card">
        <header className="dbg-card__head">
          <span className="dbg-card__icon" aria-hidden="true">
            <Database size={17} />
          </span>
          <h2 className="dbg-card__title">{t('debugPage.databaseSummary')}</h2>
        </header>
        <dl className="dbg-metrics dbg-metrics--compact">
          <div className="dbg-metric dbg-metric--plain">
            <div className="dbg-metric__text">
              <dt className="dbg-metric__label">{t('debugPage.healthyDatabases')}</dt>
              <dd className="dbg-metric__value">
                {healthyCount} / {databases.length}
              </dd>
            </div>
          </div>
          <div className="dbg-metric dbg-metric--plain">
            <div className="dbg-metric__text">
              <dt className="dbg-metric__label">{t('debugPage.used')}</dt>
              <dd className="dbg-metric__value">{formatBytes(usedBytes)}</dd>
            </div>
          </div>
        </dl>
      </article>
      {databases.length === 0 ? (
        <EmptyState
          icon={<Database size={28} aria-hidden="true" />}
          title={t('debugPage.empty')}
          description={t('debugPage.emptyHint')}
        />
      ) : (
        <div className="dbg-db-list">
          {databases.map((database) => (
            <article key={database.name} className="dbg-card dbg-db">
              <header className="dbg-card__head">
                <span className="dbg-card__icon" aria-hidden="true">
                  <Database size={17} />
                </span>
                <h3 className="dbg-card__title dbg-break">{database.name}</h3>
                <Badge tone={database.healthy ? 'success' : 'danger'}>
                  {database.healthy
                    ? t('state.healthy')
                    : database.errorCode === 'database_tables_unavailable'
                      ? t('debugPage.databaseTablesUnavailable')
                      : database.errorCode || t('state.critical')}
                </Badge>
              </header>
              <dl className="dbg-tiles dbg-tiles--3">
                <div className="dbg-tile">
                  <dt className="dbg-tile__label">{t('debugPage.fileSize')}</dt>
                  <dd className="dbg-tile__value">{formatBytes(database.fileSizeBytes)}</dd>
                </div>
                <div className="dbg-tile">
                  <dt className="dbg-tile__label">{t('debugPage.used')}</dt>
                  <dd className="dbg-tile__value">{formatBytes(database.usedBytes)}</dd>
                </div>
                <div className="dbg-tile">
                  <dt className="dbg-tile__label">{t('debugPage.free')}</dt>
                  <dd className="dbg-tile__value">{formatBytes(database.freeBytes)}</dd>
                </div>
              </dl>
              {database.tables && database.tables.length > 0 ? (
                <Table stickyHeader wrapClassName="dbg-table-scroll dbg-table-scroll--db" density="sm">
                  <thead>
                    <tr>
                      <th scope="col">{t('debugPage.table')}</th>
                      <th scope="col" className="dbg-num">
                        {t('debugPage.rows')}
                      </th>
                      <th scope="col" className="dbg-num">
                        {t('debugPage.size')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {database.tables.map((table) => (
                      <tr key={table.name}>
                        <td>
                          <code className="dbg-type">{table.name}</code>
                          {table.errorCode ? (
                            <span className="dbg-table-error">{table.errorCode}</span>
                          ) : null}
                        </td>
                        <td className="dbg-num dbg-mono">{table.rowCount}</td>
                        <td className="dbg-num dbg-mono">{formatBytes(table.totalSizeBytes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              ) : (
                <p className="dbg-muted">{t('ops.debug.noTables')}</p>
              )}
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

/* --------------------------------- Page --------------------------------- */

export default function DebugPage() {
  const { t } = useI18n();
  const toast = useToast();
  const canManageDebug = useSessionStore((state) => state.can('debug.manage'));

  const [activeTab, setActiveTab] = useState<DebugTab>('runtime');
  const [paused, setPaused] = useState(false);

  const [runtime, setRuntime] = useState<DebugRuntimeSnapshot | null>(null);
  const [taskSnapshot, setTaskSnapshot] = useState<DebugTaskSnapshot | null>(null);
  const [databaseSnapshot, setDatabaseSnapshot] = useState<DebugDatabaseSnapshots | null>(null);

  const [runtimeLoading, setRuntimeLoading] = useState(false);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [databasesLoading, setDatabasesLoading] = useState(false);

  const [runtimeError, setRuntimeError] = useState('');
  const [tasksError, setTasksError] = useState('');
  const [databasesError, setDatabasesError] = useState('');

  const [pprof, setPprof] = useState<DebugPprofStatus | null>(null);
  const [pprofError, setPprofError] = useState('');
  const [pprofPending, setPprofPending] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);

  const runtimeInFlight = useRef(false);
  const tasksInFlight = useRef(false);
  const databasesInFlight = useRef(false);
  const pprofInFlight = useRef(false);
  const requestIds = useRef({ runtime: 0, tasks: 0, database: 0 });
  const pprofSeq = useRef(0);

  const errorText = useCallback(
    (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback),
    [],
  );

  /* Runtime / tasks / databases: independent, non-reentrant collectors. */
  const loadRuntime = useCallback(async () => {
    if (runtimeInFlight.current) return;
    runtimeInFlight.current = true;
    setRuntimeLoading(true);
    const id = ++requestIds.current.runtime;
    try {
      const next = await debugApi.runtime();
      if (id !== requestIds.current.runtime) return;
      setRuntime(next);
      setRuntimeError('');
    } catch (error) {
      if (id !== requestIds.current.runtime) return;
      setRuntimeError(errorText(error, t('debugPage.loadFailed')));
    } finally {
      if (id === requestIds.current.runtime) {
        runtimeInFlight.current = false;
        setRuntimeLoading(false);
      }
    }
  }, [errorText, t]);

  const loadTasks = useCallback(async () => {
    if (tasksInFlight.current) return;
    tasksInFlight.current = true;
    setTasksLoading(true);
    const id = ++requestIds.current.tasks;
    try {
      const next = await debugApi.tasks();
      if (id !== requestIds.current.tasks) return;
      setTaskSnapshot(next);
      setTasksError('');
    } catch (error) {
      if (id !== requestIds.current.tasks) return;
      setTasksError(errorText(error, t('debugPage.loadFailed')));
    } finally {
      if (id === requestIds.current.tasks) {
        tasksInFlight.current = false;
        setTasksLoading(false);
      }
    }
  }, [errorText, t]);

  const loadDatabases = useCallback(async () => {
    if (databasesInFlight.current) return;
    databasesInFlight.current = true;
    setDatabasesLoading(true);
    const id = ++requestIds.current.database;
    try {
      const next = await debugApi.databases();
      if (id !== requestIds.current.database) return;
      setDatabaseSnapshot(next);
      setDatabasesError('');
    } catch (error) {
      if (id !== requestIds.current.database) return;
      setDatabasesError(errorText(error, t('debugPage.loadFailed')));
    } finally {
      if (id === requestIds.current.database) {
        databasesInFlight.current = false;
        setDatabasesLoading(false);
      }
    }
  }, [errorText, t]);

  const loadAll = useCallback(() => {
    void Promise.allSettled([loadRuntime(), loadTasks(), loadDatabases()]);
  }, [loadRuntime, loadTasks, loadDatabases]);

  const loadPprof = useCallback(async () => {
    if (pprofInFlight.current) return;
    pprofInFlight.current = true;
    const seq = ++pprofSeq.current;
    setPprofError('');
    try {
      const next = await debugApi.pprofStatus();
      if (seq !== pprofSeq.current) return;
      setPprof(next);
    } catch (error) {
      if (seq !== pprofSeq.current) return;
      setPprofError(errorText(error, t('debugPage.pprofLoadFailed')));
    } finally {
      pprofInFlight.current = false;
    }
  }, [errorText, t]);

  /* Cleanup lifecycle; the hook owns status polling and unconfirmed-result recovery. */
  const loadAllRef = useRef(loadAll);
  loadAllRef.current = loadAll;

  const clear = useRuntimeCleanup({
    onTerminal: (result: ClearRuntimeDataStatus) => {
      if (result.status === 'succeeded' && result.cleared) {
        toast.success(t('debugPage.clearRuntimeDataSucceeded'), t('debugPage.clearRuntimeData'));
      } else {
        const failureKey = cleanupFailureKey(result) ?? 'debugPage.clearRuntimeDataFailed';
        toast.error(t(failureKey), t('debugPage.clearRuntimeDataFailed'));
      }
      void loadAllRef.current();
    },
    onRequestError: (error) => {
      const detail = error instanceof Error && error.message ? ` ${error.message}` : '';
      toast.error(`${t('debugPage.cleanup.requestUnconfirmed')}${detail}`);
    },
  });

  const clearRunningRef = useRef(clear.running);
  clearRunningRef.current = clear.running;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const clearRefreshRef = useRef(clear.refresh);
  clearRefreshRef.current = clear.refresh;

  /* Initial parallel load + 8s diagnostics polling, paused by pause/hidden/cleanup. */
  useEffect(() => {
    void loadAllRef.current();
    void loadPprof();

    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (!pausedRef.current && !clearRunningRef.current) void loadAllRef.current();
      if (!clearRunningRef.current) void clearRefreshRef.current();
    }, POLL_INTERVAL_MS);

    return () => window.clearInterval(timer);
    // Mount-only: collectors and refs hold the latest callbacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function togglePprof(enabled: boolean) {
    if (pprofPending) return;
    const seq = ++pprofSeq.current;
    setPprofPending(true);
    try {
      const next = await debugApi.setPprof(enabled);
      if (seq === pprofSeq.current) {
        setPprof(next);
        setPprofError('');
      }
    } catch (error) {
      const detail = error instanceof Error && error.message ? error.message : '';
      toast.error(detail || t('debugPage.pprofToggleFailed'), t('debugPage.pprof'));
    } finally {
      setPprofPending(false);
    }
  }

  const stale = Boolean(runtimeError || tasksError || databasesError);
  const collectedAt = useMemo(() => {
    const stamps = [runtime?.collectedAt, taskSnapshot?.collectedAt, databaseSnapshot?.collectedAt].filter(
      (value): value is string => Boolean(value),
    );
    if (stamps.length === 0) return '';
    stamps.sort((left, right) => new Date(left).getTime() - new Date(right).getTime());
    return stamps[stamps.length - 1];
  }, [runtime?.collectedAt, taskSnapshot?.collectedAt, databaseSnapshot?.collectedAt]);

  const diagnosticsLoading = runtimeLoading || tasksLoading || databasesLoading;

  const tabs = useMemo(
    () => [
      { value: 'runtime', label: t('debugPage.runtime'), icon: <Gauge size={15} aria-hidden="true" /> },
      { value: 'tasks', label: t('debugPage.tasks'), icon: <ListChecks size={15} aria-hidden="true" /> },
      { value: 'database', label: t('debugPage.database'), icon: <Database size={15} aria-hidden="true" /> },
    ],
    [t],
  );

  const cleanupToneValue: Tone = cleanupTone(clear.queryFailed, clear.resultMissing, clear.status);
  const cleanupLabel = t(cleanupLabelKey(clear.queryFailed, clear.resultMissing, clear.status));
  const cleanupFailure = cleanupFailureKey(clear.status);
  const cleanupStage = cleanupStageKey(clear.status?.failedStage || clear.status?.stage);
  const pprofAddress = pprof?.enabled ? pprofUrl(pprof.address) : null;

  return (
    <Page className="ops-page dbg-page">
      <PageHeader
        title={t('routes.debug.title')}
        description={t('routes.debug.description')}
        actions={
          <div className="ops-header-actions">
            <Button
              variant="secondary"
              size="sm"
              icon={<RefreshCw size={15} aria-hidden="true" />}
              loading={diagnosticsLoading}
              disabled={clear.running}
              onClick={() => void loadAll()}
            >
              {t('common.refresh')}
            </Button>
            <Button
              variant={paused ? 'primary' : 'secondary'}
              size="sm"
              icon={paused ? <Play size={15} aria-hidden="true" /> : <Pause size={15} aria-hidden="true" />}
              aria-pressed={paused}
              onClick={() => setPaused((value) => !value)}
            >
              {paused ? t('debugPage.resume') : t('debugPage.pause')}
            </Button>
          </div>
        }
      />
      <PageBody fill className="ops-body">
        <div className="dbg-workspace">
          <div className="dbg-sync">
            <Badge
              tone={stale ? 'warning' : paused ? 'neutral' : 'success'}
              icon={
                stale ? (
                  <TriangleAlert size={13} aria-hidden="true" />
                ) : paused ? (
                  <Pause size={13} aria-hidden="true" />
                ) : (
                  <CircleCheck size={13} aria-hidden="true" />
                )
              }
            >
              {stale ? t('debugPage.staleSnapshot') : paused ? t('debugPage.paused') : t('debugPage.liveSnapshot')}
            </Badge>
            <span className="dbg-sync__time">
              <Clock3 size={14} aria-hidden="true" />
              {t('ops.debug.snapshotAt')}{' '}
              <span className="dbg-mono">{collectedAt ? formatDateTime(collectedAt) : t('common.never')}</span>
            </span>
          </div>

          <div className="dbg-two-col">
            <article className="dbg-card dbg-pprof">
              <header className="dbg-card__head">
                <span className="dbg-card__icon" aria-hidden="true">
                  <Activity size={17} />
                </span>
                <div className="dbg-card__text">
                  <h2 className="dbg-card__title">{t('debugPage.pprof')}</h2>
                  <p className="dbg-card__hint">
                    {pprof?.enabled ? t('debugPage.pprofEnabledHint') : t('debugPage.pprofDisabledHint')}
                  </p>
                </div>
              </header>
              <div className="dbg-pprof__control">
                <Switch
                  checked={Boolean(pprof?.enabled)}
                  onChange={(checked) => void togglePprof(checked)}
                  disabled={pprofPending}
                  label={t('ops.debug.pprofSwitch')}
                  description={pprofPending ? t('ops.debug.pprofUpdating') : undefined}
                />
              </div>
              {pprofAddress ? (
                <a className="dbg-link" href={pprofAddress} target="_blank" rel="noreferrer">
                  <ExternalLink size={14} aria-hidden="true" />
                  <span className="dbg-mono dbg-break">{pprofAddress}</span>
                </a>
              ) : null}
              {pprofError ? (
                <InfoBar tone="danger" title={t('debugPage.pprofLoadFailed')}>
                  <div className="dbg-inline-error">
                    <span className="dbg-inline-error__text">{pprofError}</span>
                    <RetryButton onClick={() => void loadPprof()} loading={pprofInFlight.current} />
                  </div>
                </InfoBar>
              ) : null}
            </article>

            <article className="dbg-card dbg-clear">
              <header className="dbg-card__head">
                <span className="dbg-card__icon dbg-card__icon--danger" aria-hidden="true">
                  <Trash2 size={17} />
                </span>
                <div className="dbg-card__text">
                  <h2 className="dbg-card__title">{t('debugPage.clearRuntimeData')}</h2>
                  <p className="dbg-card__hint">{t('debugPage.clearRuntimeDataHint')}</p>
                </div>
              </header>
              {canManageDebug ? (
                <div className="dbg-clear__action">
                  <Button
                    variant="danger"
                    icon={<Trash2 size={16} aria-hidden="true" />}
                    loading={clear.submitting}
                    disabled={!clear.canStart}
                    onClick={() => setClearOpen(true)}
                  >
                    {t('debugPage.clearRuntimeData')}
                  </Button>
                </div>
              ) : null}
              <div className="dbg-clear__status" aria-live="polite" aria-atomic="true">
                <div className="dbg-clear__status-head">
                  <span className="dbg-clear__status-label">{t('debugPage.cleanup.latest')}</span>
                  <Badge tone={cleanupToneValue}>{cleanupLabel}</Badge>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<RefreshCw size={14} aria-hidden="true" />}
                    loading={clear.checking}
                    disabled={clear.submitting}
                    onClick={() => void clear.refresh()}
                  >
                    {t('debugPage.cleanup.checkStatus')}
                  </Button>
                </div>
                {clear.status?.runId ? (
                  <dl className="dbg-defs dbg-defs--3 dbg-clear__meta">
                    <div className="dbg-def">
                      <dt>{t('ops.debug.phase')}</dt>
                      <dd>{cleanupStage ? t(cleanupStage) : na(clear.status.failedStage || clear.status.stage, t)}</dd>
                    </div>
                    <div className="dbg-def">
                      <dt>{t('ops.debug.startedAt')}</dt>
                      <dd>{clear.status.startedAt ? formatDateTime(clear.status.startedAt) : t('common.notAvailable')}</dd>
                    </div>
                    <div className="dbg-def">
                      <dt>{t('ops.debug.finishedAt')}</dt>
                      <dd>{clear.status.finishedAt ? formatDateTime(clear.status.finishedAt) : t('common.notAvailable')}</dd>
                    </div>
                  </dl>
                ) : null}
                {clear.queryFailed ? <InfoBar tone="warning">{t('debugPage.cleanup.queryFailed')}</InfoBar> : null}
                {!clear.queryFailed && clear.resultMissing ? (
                  <InfoBar tone="warning">{t('debugPage.cleanup.resultMissing')}</InfoBar>
                ) : null}
                {!clear.queryFailed && !clear.resultMissing && clear.running ? (
                  <p className="dbg-muted">{t('debugPage.cleanup.runningHint')}</p>
                ) : null}
                {cleanupFailure ? (
                  <InfoBar tone="danger" title={t('debugPage.clearRuntimeDataFailed')}>
                    {t(cleanupFailure)}
                  </InfoBar>
                ) : null}
                {!clear.queryFailed &&
                !clear.resultMissing &&
                !clear.running &&
                clear.status?.status === 'succeeded' ? (
                  <p className="dbg-muted">{t('debugPage.cleanup.completedHint')}</p>
                ) : null}
              </div>
            </article>
          </div>

          <div className="dbg-tabs">
            <Tabs
              tabs={tabs}
              value={activeTab}
              onChange={(value) => setActiveTab(value as DebugTab)}
              ariaLabel={t('ops.debug.tabsLabel')}
              idPrefix="debug-tab"
            />
            <section
              role="tabpanel"
              id="debug-tab-panel"
              aria-labelledby={`debug-tab-${activeTab}`}
              className="dbg-panel"
            >
              {activeTab === 'runtime' ? (
                <RuntimeTab
                  snapshot={runtime}
                  loading={runtimeLoading}
                  error={runtimeError}
                  onRetry={() => void loadRuntime()}
                />
              ) : null}
              {activeTab === 'tasks' ? (
                <TasksTab
                  snapshot={taskSnapshot}
                  loading={tasksLoading}
                  error={tasksError}
                  paused={paused}
                  onRetry={() => void loadTasks()}
                />
              ) : null}
              {activeTab === 'database' ? (
                <DatabaseTab
                  snapshot={databaseSnapshot}
                  loading={databasesLoading}
                  error={databasesError}
                  onRetry={() => void loadDatabases()}
                />
              ) : null}
            </section>
          </div>
        </div>
      </PageBody>

      <ClearRuntimeDataDialog
        open={clearOpen}
        onOpenChange={setClearOpen}
        running={clear.running}
        submitting={clear.submitting}
        onConfirm={() => clear.start()}
      />
    </Page>
  );
}
