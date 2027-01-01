import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  CircleAlert,
  Eye,
  FileText,
  RefreshCw,
  RotateCcw,
  ScrollText,
  X,
} from '@/icons';
import {
  Badge,
  Button,
  EmptyState,
  FormField,
  SearchInput,
  Select,
  Skeleton,
  Table,
  TableEmptyRow,
} from '@/components/ui';
import { Page, PageBody, PageHeader } from '@/components/layout/Page';
import { translateEventSummary, useI18n } from '@/i18n';
import { eventsApi } from '@/api/events';
import { logsApi } from '@/api/logs';
import { DIAGNOSE_LOG_LEVELS } from '@/api/activityReference';
import { createLatestRequestGuard } from '@/utils/requestState';
import { formatDateTime } from '@/utils/datetime';
import { eventTone } from '@/pages/activity/model';
import { levelLabel } from '@/pages/events/eventsModel';
import { cn } from '@/utils/cn';
import type { Event, LogLine, LogLinesPage } from '@/types/events';
import { LogDetailDialog } from './LogDetailDialog';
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
import './logs.css';

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function levelOptionLabel(
  t: ReturnType<typeof useI18n>['t'],
  value: string,
): string {
  if (value === DIAGNOSE_LOG_LEVELS) return t('activity.filter.defaultLevels');
  if (value === 'warning,error') return t('logsPage.filter.diagnoseLevels');
  if (value === 'error') return t('activity.level.error');
  if (value === 'debug,info,warning,error') return t('activity.filter.allLevels');
  return value;
}

/**
 * JSONL log workbench (`/logs`, UI-LOG-001..003).
 *
 * URL query (eventId/streamId, level, after, operationId, executionId) is the
 * single source of truth. There is no polling, totals or page numbers; loading
 * is manual and driven by cursor changes. Structured errors and the full raw
 * line stay visible in the detail dialog while the list remains mounted.
 */
export default function LogsPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const searchParamsRef = useRef(searchParams);
  searchParamsRef.current = searchParams;

  const state = useMemo(() => readLogsState(searchParams), [searchParams]);
  const {
    eventId,
    levelParam,
    level,
    after,
    operationId,
    executionId,
    from,
  } = state;

  const [lines, setLines] = useState<LogLine[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState('');
  const [eventMeta, setEventMeta] = useState<Event | null>(null);
  const [resolveNonce, setResolveNonce] = useState(0);

  const [lineFilter, setLineFilter] = useState(eventId);
  const [selectedLine, setSelectedLine] = useState<LogLine | null>(null);
  const [lineDialogOpen, setLineDialogOpen] = useState(false);

  const [linesGuard] = useState(createLatestRequestGuard);
  const [resolveGuard] = useState(createLatestRequestGuard);
  const lastKeyRef = useRef('');
  const metaCacheRef = useRef<{ id: string; value: Event } | null>(null);

  const updateLogs = useCallback(
    (
      values: Record<string, string | undefined>,
      resetAfter = true,
    ) => {
      setSearchParams((prev) => applyLogsQuery(prev, values, resetAfter), {
        replace: true,
      });
    },
    [setSearchParams],
  );

  // Keep the optimistic input in sync when the URL changes externally
  // (browser navigation, "view logs" from a row or dialog, clear filters).
  useEffect(() => {
    setLineFilter(eventId);
  }, [eventId]);

  const commitLineFilter = useCallback(
    (value: string) => {
      const normalized = value.trim();
      setSearchParams(
        (prev) => {
          const currentId = prev.get('eventId') || prev.get('streamId') || '';
          if (currentId === normalized) return prev;
          return applyLogsQuery(prev, {
            eventId: normalized || undefined,
            streamId: undefined,
          });
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  // Event ID filter: commit 250ms after typing stops, or immediately on Enter.
  useEffect(() => {
    const normalized = lineFilter.trim();
    if (normalized === eventId) return undefined;
    const timer = window.setTimeout(() => commitLineFilter(normalized), 250);
    return () => window.clearTimeout(timer);
  }, [lineFilter, eventId, commitLineFilter]);

  // Default level write-back (info,warning,error) on mount. The first request
  // already uses the same default and the duplicate run is skipped by key.
  useEffect(() => {
    if (!searchParamsRef.current.get('level')) {
      setSearchParams(
        (prev) => {
          if (prev.get('level')) return prev;
          const next = new URLSearchParams(prev);
          next.set('level', DIAGNOSE_LOG_LEVELS);
          return next;
        },
        { replace: true },
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Loading ───────────────────────────────────────────────────────────────
  const loadLines = useCallback(
    async (force = false): Promise<void> => {
      const current = readLogsState(searchParamsRef.current);
      const query = readLogsQuery(current);
      const key = JSON.stringify(query);
      if (!force && key === lastKeyRef.current) return;
      lastKeyRef.current = key;

      const request = linesGuard.begin();
      setLoading(true);
      setError('');

      // Event metadata loads in parallel and never blocks or fails the lines.
      if (current.eventId) {
        const cached = metaCacheRef.current;
        if (cached && cached.id === current.eventId) {
          setEventMeta(cached.value);
        } else {
          const wantedId = current.eventId;
          void eventsApi
            .get(wantedId)
            .then((meta) => {
              if (!linesGuard.isCurrent(request)) return;
              metaCacheRef.current = { id: wantedId, value: meta };
              setEventMeta(meta);
            })
            .catch(() => {
              if (!linesGuard.isCurrent(request)) return;
              setEventMeta(null);
            });
        }
      } else {
        setEventMeta(null);
      }

      try {
        const page: LogLinesPage = await logsApi.list(query);
        if (!linesGuard.isCurrent(request)) return;
        setLines(page.items);
        setHasMore(Boolean(page.hasMore));
        setNextCursor(page.nextCursor || '');
      } catch (err) {
        if (!linesGuard.isCurrent(request)) return;
        setLines([]);
        setHasMore(false);
        setNextCursor('');
        setError(errorMessage(err, t('common.loadFailed')));
      } finally {
        if (linesGuard.isCurrent(request)) setLoading(false);
      }
    },
    [linesGuard, t],
  );

  useEffect(() => {
    if (needsCorrelationResolve(state)) return;
    void loadLines();
  }, [loadLines, state]);

  // Correlation deep links without an eventId: resolve operationId/executionId
  // to a concrete event first; when nothing matches, fall back to global lines.
  useEffect(() => {
    if (!needsCorrelationResolve(state)) return undefined;
    const request = resolveGuard.begin();
    lastKeyRef.current = '';
    setLoading(true);
    setError('');

    void eventsApi
      .list({
        limit: 1,
        operationId: operationId || undefined,
        executionId: executionId || undefined,
      })
      .then((page) => {
        if (!resolveGuard.isCurrent(request)) return;
        const match = page.items[0];
        if (!match) {
          void loadLines(true);
          return;
        }
        const latest = searchParamsRef.current;
        if (latest.get('eventId') || latest.get('streamId')) return;
        setSearchParams(
          (prev) => {
            if (prev.get('eventId') || prev.get('streamId')) return prev;
            const next = applyLogsQuery(prev, {
              eventId: match.id,
              streamId: undefined,
            });
            return next;
          },
          { replace: true },
        );
      })
      .catch(() => {
        if (resolveGuard.isCurrent(request)) void loadLines(true);
      });

    return () => {
      resolveGuard.invalidate();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventId, operationId, executionId, resolveNonce, loadLines, setSearchParams]);

  useEffect(
    () => () => {
      linesGuard.invalidate();
      resolveGuard.invalidate();
      // StrictMode mounts, cleans up and remounts effects in development. The
      // first request is invalidated by that simulated unmount, so forget its
      // de-dupe key; otherwise the remounted effect would skip loading and the
      // page would stay on its skeleton forever.
      lastKeyRef.current = '';
    },
    [linesGuard, resolveGuard],
  );

  // ── Actions ───────────────────────────────────────────────────────────────
  const handleRefresh = useCallback(() => {
    const current = readLogsState(searchParamsRef.current);
    if (needsCorrelationResolve(current)) {
      if (current.after) {
        updateLogs({ after: undefined }, false);
      }
      setResolveNonce((value) => value + 1);
      return;
    }
    if (current.after) {
      updateLogs({ after: undefined }, false);
      return;
    }
    void loadLines(true);
  }, [loadLines, updateLogs]);

  const goPrevious = useCallback(() => {
    updateLogs({ after: undefined }, false);
  }, [updateLogs]);

  const goNext = useCallback(() => {
    if (!nextCursor) return;
    updateLogs({ after: nextCursor }, false);
  }, [nextCursor, updateLogs]);

  const filterByEvent = useCallback(
    (raw: string) => {
      const value = raw.trim();
      setLineFilter(value);
      setSearchParams(
        (prev) => applyLogsQuery(prev, { eventId: value || undefined, streamId: undefined }),
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const clearCorrelationFilters = useCallback(() => {
    setSearchParams(
      (prev) => applyLogsQuery(prev, {
        executionId: undefined,
        operationId: undefined,
      }),
      { replace: true },
    );
  }, [setSearchParams]);

  const clearAllFilters = useCallback(() => {
    setLineFilter('');
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        ['eventId', 'streamId', 'operationId', 'executionId', 'after'].forEach((key) =>
          next.delete(key),
        );
        next.set('level', DIAGNOSE_LOG_LEVELS);
        return next;
      },
      { replace: true },
    );
  }, [setSearchParams]);

  const openLine = useCallback((line: LogLine) => {
    setSelectedLine(line);
    setLineDialogOpen(true);
  }, []);

  const closeLine = useCallback(() => {
    setLineDialogOpen(false);
    setSelectedLine(null);
  }, []);

  const openEvents = useCallback(() => {
    const fromParam = readLogsState(searchParamsRef.current).from;
    void navigate(fromParam ? `/events?from=${encodeURIComponent(fromParam)}` : '/events');
  }, [navigate]);

  // ── Derived state ─────────────────────────────────────────────────────────
  const levelOptions = useMemo(
    () =>
      levelPresetValues(level).map((value) => ({
        value,
        label: levelOptionLabel(t, value),
      })),
    [level, t],
  );

  const notAvailable = t('common.notAvailable');
  const activeFilters = hasLogFilters(state);
  const hasCorrelationFilter = Boolean(operationId || executionId);
  const resolvingCorrelation = needsCorrelationResolve(state) && loading;
  const correlationContext = [
    operationId ? t('logsPage.correlationOperation', { id: operationId }) : '',
    executionId ? t('logsPage.correlationExecution', { id: executionId }) : '',
  ].filter(Boolean).join(' · ');
  const showInitialSkeleton = loading && lines.length === 0 && !error;
  const showErrorState = Boolean(error) && lines.length === 0 && !loading;
  const showEmptyState = !loading && !error && lines.length === 0;
  const hasPrevious = Boolean(after);
  const hasNext = Boolean(hasMore && nextCursor);
  const metaTitle = eventMeta
    ? translateEventSummary(t, eventMeta.title || eventMeta.summary || eventMeta.id)
    : '';

  return (
    <Page className="ops-page logs-page">
      <PageHeader
        title={t('routes.logs.title')}
        description={t('routes.logs.description')}
        actions={
          <div className="ops-header-actions">
            <Button
              variant="ghost"
              size="sm"
              icon={<FileText aria-hidden="true" />}
              onClick={openEvents}
            >
              {t('eventsPage.openEvents')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={<RefreshCw aria-hidden="true" />}
              loading={loading}
              onClick={handleRefresh}
            >
              {t('common.refresh')}
            </Button>
          </div>
        }
      />

      <PageBody fill className="ops-body">
        <div className="ops-workspace">
          <section className="ops-filterbar logs-filterbar" aria-label={t('ops.logs.filters')}>
            <div className="logs-filterbar__row">
              <FormField label={t('logsPage.eventId')} className="logs-field logs-field--search">
                <SearchInput
                  value={lineFilter}
                  onChange={setLineFilter}
                  onEnter={() => commitLineFilter(lineFilter)}
                  placeholder={t('logsPage.eventIdOptional')}
                  ariaLabel={t('logsPage.eventId')}
                />
              </FormField>
              <FormField label={t('activity.level')} className="logs-field logs-field--level">
                <Select
                  value={level}
                  options={levelOptions}
                  onChange={(event) => updateLogs({ level: event.target.value })}
                />
              </FormField>
              {activeFilters || levelParam !== DIAGNOSE_LOG_LEVELS ? (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<RotateCcw aria-hidden="true" />}
                  onClick={clearAllFilters}
                >
                  {t('ops.logs.clearFilters')}
                </Button>
              ) : null}
            </div>

            {metaTitle || hasCorrelationFilter ? (
              <div className="logs-context">
                {metaTitle ? (
                  <div className="logs-context__meta" title={metaTitle}>
                    {metaTitle}
                  </div>
                ) : null}
                {hasCorrelationFilter ? (
                  <div className="logs-context__hint">
                    <span>{resolvingCorrelation ? (operationId ? t('logsPage.operationFilterHint') : t('activity.executionFilterHint')) : correlationContext}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<X aria-hidden="true" />}
                      onClick={clearCorrelationFilters}
                    >
                      {t('activity.clearResource')}
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>

          <section
            className="ops-list"
            aria-label={t('ops.logs.listLabel')}
            aria-busy={loading || undefined}
          >
            {showErrorState ? (
              <div className="ops-state-panel">
                <EmptyState
                  icon={<CircleAlert aria-hidden="true" />}
                  title={t('common.loadFailed')}
                  description={error}
                  action={
                    <Button
                      variant="secondary"
                      icon={<RefreshCw aria-hidden="true" />}
                      onClick={handleRefresh}
                    >
                      {t('common.retry')}
                    </Button>
                  }
                />
              </div>
            ) : showInitialSkeleton ? (
              <div className="ops-table-skeleton" aria-hidden="true">
                <Skeleton height={36} />
                {Array.from({ length: 7 }).map((_, index) => (
                  <Skeleton key={index} height={52} />
                ))}
              </div>
            ) : showEmptyState ? (
              <div className="ops-state-panel">
                <EmptyState
                  icon={<ScrollText aria-hidden="true" />}
                  title={activeFilters ? t('logsPage.linesEmpty') : t('logsPage.empty')}
                  description={
                    activeFilters ? t('logsPage.linesEmptyHint') : t('logsPage.emptyHint')
                  }
                  action={
                    activeFilters ? (
                      <Button variant="secondary" onClick={clearAllFilters}>
                        {t('ops.logs.clearFilters')}
                      </Button>
                    ) : undefined
                  }
                />
              </div>
            ) : (
              <Table
                density="sm"
                stickyHeader
                wrapClassName="ops-table-wrap logs-table-wrap"
                className="ops-table logs-table"
                aria-label={t('ops.logs.listLabel')}
              >
                <thead>
                  <tr>
                    <th scope="col" className="logs-col-time">
                      {t('logsPage.time')}
                    </th>
                    <th scope="col" className="logs-col-event">
                      {t('logsPage.eventId')}
                    </th>
                    <th scope="col" className="logs-col-message">
                      {t('logsPage.message')}
                    </th>
                    <th scope="col" className="ops-col-actions">
                      <span className="sr-only">{t('common.actions')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line, index) => {
                    const rowEventId = lineField(line, 'eventId') || eventId;
                    const rowLevel = lineField(line, 'level');
                    const errorCode = lineField(line, 'errorCode');
                    const errorText = lineField(line, 'error');
                    const detailText = lineField(line, 'detail');
                    const structured = Boolean(errorCode || errorText || detailText);
                    const ts = lineTimestamp(line);
                    return (
                      <tr key={`${ts ?? 'line'}-${index}`} className="logs-row">
                        <td className="logs-cell-time">
                          <div className="logs-time">
                            {formatDateTime(ts, notAvailable)}
                          </div>
                          {rowLevel ? (
                            <Badge size="sm" tone={eventTone(rowLevel)}>
                              {levelLabel(t, rowLevel)}
                            </Badge>
                          ) : null}
                        </td>
                        <td className="logs-cell-event">
                          {rowEventId ? (
                            <button
                              type="button"
                              className="logs-event-link ops-mono"
                              title={rowEventId}
                              onClick={() => filterByEvent(rowEventId)}
                            >
                              {rowEventId}
                            </button>
                          ) : (
                            <span className="ops-muted">{notAvailable}</span>
                          )}
                        </td>
                        <td className="logs-cell-message" onClick={() => openLine(line)} style={{ cursor: 'pointer' }}>
                          {structured ? (
                            <dl className="logs-structured">
                              {errorCode ? (
                                <div className="logs-structured__row">
                                  <dt>{t('logsPage.errorCode')}</dt>
                                  <dd className="ops-mono">{errorCode}</dd>
                                </div>
                              ) : null}
                              {errorText ? (
                                <div className="logs-structured__row">
                                  <dt>{t('logsPage.error')}</dt>
                                  <dd>{errorText}</dd>
                                </div>
                              ) : null}
                              {detailText ? (
                                <div className="logs-structured__row">
                                  <dt>{t('logsPage.detail')}</dt>
                                  <dd>{detailText}</dd>
                                </div>
                              ) : null}
                            </dl>
                          ) : null}
                          <pre className={cn('ops-pre logs-msg', structured && 'logs-msg--structured')}>
                            {lineMessage(line)}
                          </pre>
                        </td>
                        <td className="logs-cell-actions">
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<Eye aria-hidden="true" />}
                            aria-label={`${t('common.details')}: ${rowEventId || formatDateTime(ts, '')}`}
                            onClick={() => openLine(line)}
                          >
                            {t('common.details')}
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                  {lines.length === 0 ? (
                    <TableEmptyRow colSpan={4}>{t('logsPage.linesEmpty')}</TableEmptyRow>
                  ) : null}
                </tbody>
              </Table>
            )}
          </section>

          {!showErrorState && (lines.length > 0 || hasPrevious || hasNext) ? (
            <nav className="ops-pager" aria-label={t('ops.logs.pagination')}>
              <span className="ops-pager__info">
                {t('ops.logs.pageSize', { count: LOGS_PAGE_SIZE })}
              </span>
              <div className="ops-pager__actions">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!hasPrevious || loading}
                  onClick={goPrevious}
                >
                  {t('common.previous')}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!hasNext || loading}
                  onClick={goNext}
                >
                  {t('common.next')}
                </Button>
              </div>
            </nav>
          ) : null}
        </div>
      </PageBody>

      <LogDetailDialog
        open={lineDialogOpen}
        line={selectedLine}
        eventId={eventId}
        onClose={closeLine}
        onFilterByEvent={filterByEvent}
      />
    </Page>
  );
}
