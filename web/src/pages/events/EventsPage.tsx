import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import {
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Download,
  Eye,
  FileText,
  Filter,
  ListFilter,
  RefreshCw,
  RotateCcw,
  Settings2,
  X,
} from '@/icons';
import {
  Badge,
  Button,
  EmptyState,
  FormField,
  InfoBar,
  Input,
  SearchInput,
  Select,
  Skeleton,
  Switch,
  Table,
  TableEmptyRow,
  useToast,
} from '@/components/ui';
import { Page, PageBody, PageHeader } from '@/components/layout/Page';
import { translateEventSummary, useI18n } from '@/i18n';
import { eventsApi } from '@/api/events';
import { saveBlobDownload } from '@/api/download';
import { createLatestRequestGuard } from '@/utils/requestState';
import { formatDateTime } from '@/utils/datetime';
import { useSessionStore } from '@/stores/session';
import type { Event } from '@/types/events';
import { eventTone, operationTone } from '@/pages/activity/model';
import { cn } from '@/utils/cn';
import {
  EVENTS_PAGE_SIZE,
  applyEventsQuery,
  defaultEventsFrom,
  eventLogsPath,
  eventState,
  eventStateLabel,
  eventSummaryTone,
  filterEvents,
  hasEventFilters,
  isoToLocalInput,
  levelLabel,
  nextCursorUpdate,
  previousCursorUpdate,
  readCursorTrail,
  readEventsQuery,
  resolveAutoOpenEvent,
  fromLocalDateTimeInput,
} from './eventsModel';
import { EventDetailDialog } from './EventDetailDialog';
import './events.css';

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Intent records workbench (`/events`, UI-EVT-004..006).
 *
 * The URL is the single source of truth for the time window, filters, search,
 * cursor and the open detail dialog. Every change writes the URL and exactly
 * one guarded request follows; loading is manual only (no polling/timers) and
 * failures stay inline with a retry action.
 */
export default function EventsPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const canExport = useSessionStore((state) => state.can('events.export'));
  const canManageSettings = useSessionStore((state) => state.can('settings.manage'));

  const initialFromRef = useRef(defaultEventsFrom());
  const searchParamsRef = useRef(searchParams);
  searchParamsRef.current = searchParams;

  const [events, setEvents] = useState<Event[]>([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState('');
  const [autoOpenError, setAutoOpenError] = useState('');

  const [listGuard] = useState(createLatestRequestGuard);
  const [detailGuard] = useState(createLatestRequestGuard);
  const lastListKeyRef = useRef('');
  const autoAttemptedRef = useRef('');

  const read = useCallback(
    (key: string) => searchParams.get(key) ?? '',
    [searchParams],
  );

  const eventIdParam = read('eventId');
  const streamIdParam = read('streamId');
  const selectedId = eventIdParam || streamIdParam;
  const operationId = read('operationId');
  const executionId = read('executionId');
  const resourceType = read('resourceType');
  const resourceId = read('resourceId');
  const fromParam = read('from');
  const toParam = read('to');
  const hadErrorParam = read('hadError');
  const originParam = read('origin');
  const moduleParam = read('module');
  const stateParam = read('state');
  const levelParam = read('level');
  const qParam = read('q');
  const cursorParam = read('cursor');
  const { hasPrevious, hasNext } = useMemo(() => {
    // Any cursor page can go back: with an empty trail, previous clears the
    // cursor and returns to the newest page (deep links included).
    return { hasPrevious: Boolean(cursorParam), hasNext: Boolean(hasMore && nextCursor) };
  }, [searchParams, cursorParam, hasMore, nextCursor]);

  const query = useMemo(
    () => readEventsQuery(searchParams, initialFromRef.current),
    [searchParams],
  );

  // ── Detail state ──────────────────────────────────────────────────────────
  const [detail, setDetail] = useState<Event | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const lastDetailSelectionRef = useRef('');
  const rowTriggers = useRef<Record<string, HTMLButtonElement | null>>({});
  const pendingFocusRef = useRef('');

  // ── Local filter inputs (committed to the URL) ────────────────────────────
  const [search, setSearch] = useState(qParam);
  const [moduleInput, setModuleInput] = useState(moduleParam);
  const [stateInput, setStateInput] = useState(stateParam);
  const [filtersOpen, setFiltersOpen] = useState(false);

  useEffect(() => {
    setSearch(qParam);
  }, [qParam]);

  useEffect(() => {
    setModuleInput(moduleParam);
  }, [moduleParam]);

  useEffect(() => {
    setStateInput(stateParam);
  }, [stateParam]);

  const commitSearch = useCallback(
    (value: string) => {
      const normalized = value.trim();
      setSearchParams(
        (prev) => {
          if ((prev.get('q') || '') === normalized) return prev;
          return applyEventsQuery(prev, { q: normalized || undefined });
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  // Debounced search: 250ms after typing stops, or immediately on Enter.
  useEffect(() => {
    const normalized = search.trim();
    if (normalized === qParam) return undefined;
    const timer = window.setTimeout(() => {
      commitSearch(normalized);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search, qParam, commitSearch]);

  const updateQuery = useCallback(
    (values: Record<string, string | undefined>, resetCursor = true) => {
      setSearchParams((prev) => applyEventsQuery(prev, values, resetCursor), { replace: true });
    },
    [setSearchParams],
  );

  const commitModule = useCallback(() => {
    const normalized = moduleInput.trim();
    if (normalized === moduleParam) return;
    updateQuery({ module: normalized || undefined });
  }, [moduleInput, moduleParam, updateQuery]);

  const commitState = useCallback(() => {
    const normalized = stateInput.trim();
    if (normalized === stateParam) return;
    updateQuery({ state: normalized || undefined });
  }, [stateInput, stateParam, updateQuery]);

  const onInputKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>, commit: () => void) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        commit();
      }
    },
    [],
  );

  // ── Detail loading ────────────────────────────────────────────────────────
  const fetchDetail = useCallback(
    async (id: string) => {
      const request = detailGuard.begin();
      setDetail(null);
      setDetailError('');
      setDetailLoading(true);
      try {
        const value = await eventsApi.get(id);
        if (!detailGuard.isCurrent(request)) return;
        setDetail(value);
      } catch (err) {
        if (!detailGuard.isCurrent(request)) return;
        setDetail(null);
        setDetailError(errorMessage(err, t('common.loadFailed')));
      } finally {
        if (detailGuard.isCurrent(request)) setDetailLoading(false);
      }
    },
    [detailGuard, t],
  );

  useEffect(() => {
    if (!selectedId) {
      lastDetailSelectionRef.current = '';
      detailGuard.invalidate();
      setDetail(null);
      setDetailError('');
      setDetailLoading(false);
      return;
    }
    const selectionChanged = lastDetailSelectionRef.current !== selectedId;
    lastDetailSelectionRef.current = selectedId;
    const match = events.find((item) => item.id === selectedId);
    if (match) {
      // The list copy is the freshest source; cancel any single-record fetch.
      detailGuard.invalidate();
      setDetail(match);
      setDetailError('');
      setDetailLoading(false);
      return;
    }
    if (selectionChanged) {
      void fetchDetail(selectedId);
    }
  }, [selectedId, events, detailGuard, fetchDetail]);

  // Return focus to the row that opened the detail (or the first row when the
  // record came from a deep link and is not rendered in the list).
  useEffect(() => {
    if (selectedId) return undefined;
    const pending = pendingFocusRef.current;
    if (!pending) return undefined;
    pendingFocusRef.current = '';
    const frame = window.requestAnimationFrame(() => {
      const trigger = rowTriggers.current[pending];
      if (trigger) trigger.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [selectedId]);

  const closeDetail = useCallback(() => {
    if (selectedId) pendingFocusRef.current = selectedId;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('eventId');
        next.delete('streamId');
        return next;
      },
      { replace: true },
    );
  }, [selectedId, setSearchParams]);

  const openDetail = useCallback(
    (id: string) => {
      pendingFocusRef.current = '';
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set('eventId', id);
          next.delete('streamId');
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const openLogs = useCallback(
    (path: string) => {
      void navigate(path);
    },
    [navigate],
  );

  const handleDetailRetry = useCallback(() => {
    if (selectedId) void fetchDetail(selectedId);
  }, [selectedId, fetchDetail]);

  // ── List loading ──────────────────────────────────────────────────────────
  const loadEvents = useCallback(
    async (force = false): Promise<void> => {
      const params = searchParamsRef.current;
      const requestQuery = readEventsQuery(params, initialFromRef.current);
      const cursor = params.get('cursor') || undefined;
      const key = JSON.stringify({ ...requestQuery, cursor: cursor || '' });
      if (!force && key === lastListKeyRef.current) return;
      lastListKeyRef.current = key;
      setAutoOpenError('');

      const request = listGuard.begin();
      setLoading(true);
      setError('');
      try {
        const page = await eventsApi.list({ ...requestQuery, cursor });
        if (!listGuard.isCurrent(request)) return;
        setEvents(page.items);
        setHasMore(Boolean(page.hasMore));
        setNextCursor(page.nextCursor || '');
        setLoading(false);

        // Deep links may only carry correlation ids (`operationId` /
        // `executionId`). Resolve them to a concrete event and open its detail.
        const latest = searchParamsRef.current;
        const op = latest.get('operationId') || '';
        const exec = latest.get('executionId') || '';
        const autoKey = [op, exec].filter(Boolean).join('|');
        if (!autoKey) {
          autoAttemptedRef.current = '';
          return;
        }
        if (autoAttemptedRef.current === autoKey) return;
        autoAttemptedRef.current = autoKey;
        if (latest.get('eventId') || latest.get('streamId')) return;

        const match = resolveAutoOpenEvent(page.items, op, exec);
        if (match) {
          setSearchParams(
            (prev) => {
              if (prev.get('eventId') || prev.get('streamId')) return prev;
              const next = new URLSearchParams(prev);
              next.set('eventId', match.id);
              return next;
            },
            { replace: true },
          );
          return;
        }
        const target = exec || op;
        if (!target) return;
        try {
          const value = await eventsApi.get(target);
          if (!listGuard.isCurrent(request)) return;
          setSearchParams(
            (prev) => {
              if (prev.get('eventId') || prev.get('streamId')) return prev;
              const next = new URLSearchParams(prev);
              next.set('eventId', value.id);
              return next;
            },
            { replace: true },
          );
        } catch (err) {
          if (!listGuard.isCurrent(request)) return;
          setAutoOpenError(errorMessage(err, t('common.loadFailed')));
        }
      } catch (err) {
        if (!listGuard.isCurrent(request)) return;
        setEvents([]);
        setHasMore(false);
        setNextCursor('');
        setError(errorMessage(err, t('common.loadFailed')));
        setLoading(false);
      }
    },
    [listGuard, t, setSearchParams],
  );

  // Default window write-back (last 24h) on mount. The first request already
  // uses the same fallback, and the duplicate effect run is skipped by key.
  useEffect(() => {
    if (!searchParamsRef.current.get('from')) {
      setSearchParams(
        (prev) => {
          if (prev.get('from')) return prev;
          const next = new URLSearchParams(prev);
          next.set('from', initialFromRef.current);
          return next;
        },
        { replace: true },
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents, searchParams]);

  // ── Actions ───────────────────────────────────────────────────────────────
  const handleRefresh = useCallback(() => {
    const params = searchParamsRef.current;
    if (autoOpenError) autoAttemptedRef.current = '';
    const selected = params.get('eventId') || params.get('streamId') || '';
    if (params.get('cursor')) {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete('cursor');
          next.delete('cursorTrail');
          return next;
        },
        { replace: true },
      );
    } else {
      void loadEvents(true);
    }
    if (selected && !events.some((item) => item.id === selected)) {
      void fetchDetail(selected);
    }
  }, [autoOpenError, events, fetchDetail, loadEvents, setSearchParams]);

  const handleExport = useCallback(async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const file = await eventsApi.export({ ...query });
      saveBlobDownload(file);
    } catch (err) {
      toast.error(errorMessage(err, t('common.operationFailed')), t('common.operationFailed'));
    } finally {
      setExporting(false);
    }
  }, [exporting, query, t, toast]);

  const goPrevious = useCallback(() => {
    setSearchParams((prev) => previousCursorUpdate(prev), { replace: true });
  }, [setSearchParams]);

  const goNext = useCallback(() => {
    if (!nextCursor) return;
    setSearchParams((prev) => nextCursorUpdate(prev, nextCursor), { replace: true });
  }, [nextCursor, setSearchParams]);

  const clearResourceFilters = useCallback(() => {
    updateQuery({
      executionId: undefined,
      operationId: undefined,
      eventId: undefined,
      streamId: undefined,
      resourceType: undefined,
      resourceId: undefined,
    });
  }, [updateQuery]);

  const clearAllFilters = useCallback(() => {
    setSearch('');
    setModuleInput('');
    setStateInput('');
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('q');
        next.delete('hadError');
        next.delete('origin');
        next.delete('module');
        next.delete('state');
        next.delete('level');
        next.delete('cursor');
        next.delete('cursorTrail');
        return next;
      },
      { replace: true },
    );
  }, [setSearchParams]);

  // ── Derived list state ────────────────────────────────────────────────────
  const activeFilters = hasEventFilters(searchParams);
  // Low-frequency filters tucked into the collapsible area on narrow screens.
  const moreFilterCount = [originParam, moduleParam, stateParam, toParam].filter(Boolean).length;
  const visibleEvents = useMemo(() => filterEvents(events, search), [events, search]);
  const hasCorrelationFilter = Boolean(operationId || executionId || resourceType || resourceId);

  const originOptions = useMemo(
    () => [
      { value: 'all', label: t('eventsPage.filter.allOrigins') },
      { value: 'user', label: t('activity.trigger.user') },
      { value: 'system', label: t('activity.trigger.system') },
      { value: 'process', label: t('eventsPage.filter.process') },
    ],
    [t],
  );

  const levelOptions = useMemo(
    () => [
      { value: 'all', label: t('eventsPage.filter.allLevels') },
      { value: 'debug', label: t('activity.level.debug') },
      { value: 'info', label: t('activity.level.info') },
      { value: 'warning', label: t('activity.level.warning') },
      { value: 'error', label: t('activity.level.error') },
    ],
    [t],
  );

  const notAvailable = t('common.notAvailable');
  const showInitialSkeleton = loading && events.length === 0 && !error;
  const showErrorState = Boolean(error) && events.length === 0 && !loading;
  const dateFromInput = isoToLocalInput(fromParam || initialFromRef.current);
  const dateToInput = isoToLocalInput(toParam);

  function commitDate(key: 'from' | 'to', value: string) {
    const iso = fromLocalDateTimeInput(value);
    updateQuery({ [key]: iso });
  }

  return (
    <Page className="ops-page ev-page">
      <PageHeader
        title={t('routes.events.title')}
        description={t('routes.events.description')}
        actions={
          <div className="ops-header-actions">
            {canManageSettings ? (
              <Button
                variant="ghost"
                size="sm"
                icon={<Settings2 aria-hidden="true" />}
                onClick={() => void navigate('/settings/events')}
              >
                {t('eventsPage.eventSettings')}
              </Button>
            ) : null}
            {canExport ? (
              <Button
                variant="secondary"
                size="sm"
                icon={<Download aria-hidden="true" />}
                loading={exporting}
                onClick={() => void handleExport()}
              >
                {t('activity.export')}
              </Button>
            ) : null}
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
          <section className="ops-filterbar ev-filterbar" aria-label={t('ops.events.filters')}>
            <div className="ev-filterbar__row ev-filterbar__row--primary">
              <FormField label={t('common.search')} className="ev-field ev-field--search">
                <SearchInput
                  value={search}
                  onChange={setSearch}
                  onEnter={() => commitSearch(search)}
                  placeholder={t('eventsPage.search')}
                  ariaLabel={t('eventsPage.search')}
                />
              </FormField>

              <FormField label={t('activity.level')} className="ev-field ev-field--select">
                <Select
                  value={levelParam || 'all'}
                  options={levelOptions}
                  onChange={(event) =>
                    updateQuery({
                      level: event.target.value === 'all' ? undefined : event.target.value,
                    })
                  }
                />
              </FormField>

              <div className="ev-attention">
                <Switch
                  checked={hadErrorParam === 'true'}
                  onChange={(checked) => updateQuery({ hadError: checked ? 'true' : undefined })}
                  label={t('activity.attention')}
                />
              </div>

              <Button
                className="ev-filters-toggle"
                size="sm"
                variant="secondary"
                icon={<ListFilter aria-hidden="true" />}
                iconAfter={
                  filtersOpen ? (
                    <ChevronUp aria-hidden="true" />
                  ) : (
                    <ChevronDown aria-hidden="true" />
                  )
                }
                aria-expanded={filtersOpen}
                aria-controls="ev-more-filters"
                onClick={() => setFiltersOpen((value) => !value)}
              >
                {filtersOpen ? t('ops.events.hideFilters') : t('ops.events.moreFilters')}
                {moreFilterCount > 0 ? (
                  <Badge size="sm" tone="info">
                    {moreFilterCount}
                  </Badge>
                ) : null}
              </Button>

              {activeFilters ? (
                <div className="ev-filterbar__actions">
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<RotateCcw aria-hidden="true" />}
                    onClick={clearAllFilters}
                  >
                    {t('ops.events.clearFilters')}
                  </Button>
                </div>
              ) : null}
            </div>

            <div
              id="ev-more-filters"
              className={cn(
                'ev-filterbar__row',
                'ev-filterbar__row--more',
                filtersOpen && 'is-open',
              )}
            >
              <FormField label={t('eventsPage.origin')} className="ev-field ev-field--select">
                <Select
                  value={originParam || 'all'}
                  options={originOptions}
                  onChange={(event) =>
                    updateQuery({
                      origin: event.target.value === 'all' ? undefined : event.target.value,
                    })
                  }
                />
              </FormField>
              <FormField label={t('eventsPage.module')} className="ev-field ev-field--text">
                <Input
                  value={moduleInput}
                  placeholder={t('eventsPage.module')}
                  onChange={(event) => setModuleInput(event.target.value)}
                  onBlur={commitModule}
                  onKeyDown={(event) => onInputKeyDown(event, commitModule)}
                />
              </FormField>
              <FormField label={t('eventsPage.state')} className="ev-field ev-field--text">
                <Input
                  value={stateInput}
                  placeholder={t('eventsPage.state')}
                  onChange={(event) => setStateInput(event.target.value)}
                  onBlur={commitState}
                  onKeyDown={(event) => onInputKeyDown(event, commitState)}
                />
              </FormField>
              <FormField label={t('ops.events.from')} className="ev-range-field">
                <Input
                  type="datetime-local"
                  className="ev-date-input"
                  value={dateFromInput}
                  onChange={(event) => commitDate('from', event.target.value)}
                />
              </FormField>
              <FormField label={t('ops.events.to')} className="ev-range-field">
                <Input
                  type="datetime-local"
                  className="ev-date-input"
                  value={dateToInput}
                  onChange={(event) => commitDate('to', event.target.value)}
                />
              </FormField>
            </div>

            {hasCorrelationFilter ? (
              <div className="ev-correlation" role="note">
                <Filter aria-hidden="true" className="ev-correlation__icon" />
                <div className="ev-correlation__items">
                  {operationId ? (
                    <span className="ev-correlation__item">
                      <span className="ev-correlation__label">operationId</span>
                      <code>{operationId}</code>
                    </span>
                  ) : null}
                  {executionId ? (
                    <span className="ev-correlation__item">
                      <span className="ev-correlation__label">executionId</span>
                      <code>{executionId}</code>
                    </span>
                  ) : null}
                  {resourceType ? (
                    <span className="ev-correlation__item">
                      <span className="ev-correlation__label">{t('ops.events.resourceType')}</span>
                      <code>{resourceType}</code>
                    </span>
                  ) : null}
                  {resourceId ? (
                    <span className="ev-correlation__item">
                      <span className="ev-correlation__label">{t('ops.events.resourceId')}</span>
                      <code>{resourceId}</code>
                    </span>
                  ) : null}
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<X aria-hidden="true" />}
                  onClick={clearResourceFilters}
                >
                  {t('activity.clearResource')}
                </Button>
              </div>
            ) : null}
          </section>

          {autoOpenError ? (
            <InfoBar
              tone="warning"
              title={t('ops.events.autoOpenFailed')}
              closable
              closeLabel={t('common.close')}
              onClose={() => setAutoOpenError('')}
            >
              <div className="ops-inline-retry">
                <span>{autoOpenError}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    autoAttemptedRef.current = '';
                    void loadEvents(true);
                  }}
                >
                  {t('common.retry')}
                </Button>
              </div>
            </InfoBar>
          ) : null}

          <section className="ops-list" aria-label={t('ops.events.listLabel')} aria-busy={loading || undefined}>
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
                {Array.from({ length: 6 }).map((_, index) => (
                  <Skeleton key={index} height={44} />
                ))}
              </div>
            ) : visibleEvents.length === 0 ? (
              <div className="ops-state-panel">
                <EmptyState
                  icon={<FileText aria-hidden="true" />}
                  title={activeFilters ? t('common.filterEmpty') : t('eventsPage.empty')}
                  description={activeFilters ? t('common.filterEmptyHint') : t('eventsPage.emptyHint')}
                  action={
                    activeFilters ? (
                      <Button variant="secondary" onClick={clearAllFilters}>
                        {t('ops.events.clearFilters')}
                      </Button>
                    ) : undefined
                  }
                />
              </div>
            ) : (
              <Table
                density="sm"
                stickyHeader
                wrapClassName="ops-table-wrap ev-table-wrap"
                className="ops-table ev-table"
                aria-label={t('ops.events.listLabel')}
              >
                <thead>
                  <tr>
                    <th scope="col" className="ev-col-time">
                      {t('eventsPage.time')}
                    </th>
                    <th scope="col" className="ev-col-module">
                      {t('eventsPage.module')}
                    </th>
                    <th scope="col" className="ev-col-title">
                      {t('eventsPage.title')}
                    </th>
                    <th scope="col" className="ev-col-state">
                      {t('eventsPage.state')}
                    </th>
                    <th scope="col" className="ops-col-actions">
                      <span className="sr-only">{t('common.actions')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visibleEvents.map((item) => {
                    const state = eventState(item);
                    const summaryTone = eventSummaryTone(item);
                    const titleText = translateEventSummary(
                      t,
                      item.title || item.summary || item.operationId || item.id,
                    );
                    const summary = item.summary ? translateEventSummary(t, item.summary) : '';
                    const showSummary = Boolean(summary) && summary !== titleText;
                    return (
                      <tr
                        key={item.id}
                        className={cn('ev-row', selectedId === item.id && 'is-selected')}
                        data-event-id={item.id}
                      >
                        <td className="ev-cell-time">
                          <div className="ev-time">
                            {formatDateTime(item.updatedAt || item.startedAt || item.finishedAt, notAvailable)}
                          </div>
                          <Badge size="sm" tone={eventTone(item.level)}>
                            {levelLabel(t, item.level)}
                          </Badge>
                        </td>
                        <td className="ev-cell-module">
                          <code className="ops-mono ev-module">{item.module || notAvailable}</code>
                        </td>
                        <td className="ev-cell-title">
                          <button
                            type="button"
                            className="ui-table-link ev-title"
                            onClick={() => openDetail(item.id)}
                          >
                            {titleText}
                          </button>
                          {showSummary ? (
                            <div
                              className={cn(
                                'ev-summary',
                                summaryTone === 'danger' && 'is-failure',
                                summaryTone === 'warning' && 'is-warning',
                              )}
                            >
                              {summary}
                            </div>
                          ) : null}
                        </td>
                        <td className="ev-cell-state">
                          <Badge tone={operationTone(item.state)}>{eventStateLabel(t, state)}</Badge>
                        </td>
                        <td className="ev-cell-actions">
                          <div className="ev-row-actions">
                            <Button
                              ref={(node) => {
                                if (node) rowTriggers.current[item.id] = node;
                                else delete rowTriggers.current[item.id];
                              }}
                              size="sm"
                              variant="ghost"
                              icon={<Eye aria-hidden="true" />}
                              onClick={() => openDetail(item.id)}
                            >
                              {t('common.details')}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<FileText aria-hidden="true" />}
                              onClick={() =>
                                openLogs(
                                  eventLogsPath(item, {
                                    from: fromParam || initialFromRef.current,
                                    to: toParam,
                                  }),
                                )
                              }
                            >
                              {t('eventsPage.viewLogs')}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {visibleEvents.length === 0 ? (
                    <TableEmptyRow colSpan={5}>{t('common.filterEmpty')}</TableEmptyRow>
                  ) : null}
                </tbody>
              </Table>
            )}
          </section>

          {!showErrorState && (hasPrevious || hasNext || events.length > 0) ? (
            <nav className="ops-pager" aria-label={t('ops.events.pagination')}>
              <span className="ops-pager__info">
                {EVENTS_PAGE_SIZE ? t('ops.events.pageSize', { count: EVENTS_PAGE_SIZE }) : null}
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

      <EventDetailDialog
        open={Boolean(selectedId)}
        eventId={selectedId}
        event={detail}
        loading={detailLoading}
        error={detailError}
        onClose={closeDetail}
        onRetry={handleDetailRetry}
        onOpenLogs={openLogs}
      />
    </Page>
  );
}
