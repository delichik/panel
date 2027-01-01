import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { History, RefreshCw, ShieldAlert } from '@/icons';
import { serversApi } from '@/api/servers';
import {
  Badge,
  Button,
  EmptyState,
  FormField,
  InfoBar,
  Input,
  Pagination,
  SegmentedControl,
  Select,
  Skeleton,
  Table,
  TableEmptyRow,
} from '@/components/ui';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useI18n } from '@/i18n';
import type { ServerDto } from '@/types/servers';
import type {
  SshAccessAttempt,
  SshAccessAttemptPage,
  SshAccessCoverage,
  SshAccessQuery,
  SshAccessSession,
  SshAccessSessionPage,
} from '@/types/sshAccess';
import { formatDateTime, parseDateTime } from '@/utils/datetime';
import { errorText, formatDurationParts, useVisibleInterval } from './tabUtils';

export interface SshAccessTabProps {
  server: ServerDto;
  /** False while the SSH access subtab is hidden; polling pauses. */
  active?: boolean;
}

type SshView = 'sessions' | 'attempts';
type SshRange = 'today' | '7d' | '30d' | 'custom';

const SESSION_POLL_MS = 5000;
const ATTEMPT_POLL_MS = 30000;
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

function localRangeParams(range: SshRange, fromDate: string, toDate: string): { from?: string; to?: string } | null {
  const now = Date.now();
  if (range === 'today') {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return { from: String(Math.floor(start.getTime() / 1000)), to: String(Math.floor(now / 1000)) };
  }
  if (range === '7d' || range === '30d') {
    const days = range === '7d' ? 7 : 30;
    return { from: String(Math.floor((now - days * 86400 * 1000) / 1000)), to: String(Math.floor(now / 1000)) };
  }
  if (fromDate && toDate && fromDate > toDate) return null;
  const result: { from?: string; to?: string } = {};
  if (fromDate) {
    const start = new Date(`${fromDate}T00:00:00`);
    if (!Number.isNaN(start.getTime())) result.from = String(Math.floor(start.getTime() / 1000));
  }
  if (toDate) {
    const end = new Date(`${toDate}T23:59:59`);
    if (!Number.isNaN(end.getTime())) result.to = String(Math.floor(end.getTime() / 1000));
  }
  return result;
}

function sourceCell(host: string, address: string) {
  return (
    <div className="srv-cell-stack">
      <span>{host || '—'}</span>
      <span className="text-caption muted u-mono">{address || '—'}</span>
    </div>
  );
}

function coverageText(coverage: SshAccessCoverage | undefined, t: (key: string, params?: Record<string, string | number>) => string): { text: string; tone: 'success' | 'warning' | 'neutral' } {
  if (!coverage || coverage.state === 'unknown') return { text: t('serversPage.sshAccess.coverageUnknown'), tone: 'neutral' };
  if (coverage.state === 'stale') return { text: t('serversPage.sshAccess.coverageStale', { time: formatDateTime(coverage.lastLiveAt, t('common.never')) }), tone: 'warning' };
  return { text: t('serversPage.sshAccess.coverageLive'), tone: 'success' };
}

interface SegmentState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
}

/**
 * Network & security → SSH access tab (UI-SRV-031..034): successful sessions and
 * failed attempts with server-side filtering, pagination, live coverage and
 * visibility-aware polling. Each segment keeps its own cache while mounted.
 */
export function SshAccessTab({ server, active = true }: SshAccessTabProps) {
  const { t } = useI18n();
  const [view, setView] = useState<SshView>('sessions');
  const [range, setRange] = useState<SshRange>('7d');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [userInput, setUserInput] = useState('');
  const [sourceInput, setSourceInput] = useState('');
  const [stateFilter, setStateFilter] = useState<'all' | 'open'>('all');
  const [sessionPage, setSessionPage] = useState(1);
  const [sessionPageSize, setSessionPageSize] = useState(20);
  const [attemptPage, setAttemptPage] = useState(1);
  const [attemptPageSize, setAttemptPageSize] = useState(20);

  const [sessions, setSessions] = useState<SegmentState<SshAccessSessionPage>>({ data: null, loading: true, error: null });
  const [attempts, setAttempts] = useState<SegmentState<SshAccessAttemptPage>>({ data: null, loading: true, error: null });

  const debouncedUser = useDebouncedValue(userInput, 300);
  const debouncedSource = useDebouncedValue(sourceInput, 300);

  const sessionTokenRef = useRef(0);
  const attemptTokenRef = useRef(0);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const attemptsRef = useRef(attempts);
  attemptsRef.current = attempts;

  const rangeParams = useMemo(() => localRangeParams(range, fromDate, toDate), [range, fromDate, toDate]);
  const rangeInvalid = range === 'custom' && rangeParams === null;

  // Reset paging when filters change (only the relevant segment's page needs a reset).
  useEffect(() => {
    setSessionPage(1);
    setAttemptPage(1);
  }, [range, fromDate, toDate, debouncedUser, debouncedSource, stateFilter]);

  // Reset both caches when the server changes while mounted.
  useEffect(() => {
    setSessions({ data: null, loading: true, error: null });
    setAttempts({ data: null, loading: true, error: null });
    setSessionPage(1);
    setAttemptPage(1);
    return () => {
      sessionTokenRef.current += 1;
      attemptTokenRef.current += 1;
    };
  }, [server.id]);

  const loadSessions = useCallback(async (silent: boolean) => {
    const params = localRangeParams(range, fromDate, toDate);
    if (!params) return;
    const token = ++sessionTokenRef.current;
    if (!silent) setSessions((previous) => ({ ...previous, loading: previous.data === null, error: previous.error }));
    try {
      const query: SshAccessQuery & { state?: 'open' | 'closed' | 'all' } = {
        ...params,
        state: stateFilter,
        user: debouncedUser.trim() || undefined,
        source: debouncedSource.trim() || undefined,
        page: sessionPage,
        pageSize: sessionPageSize,
      };
      const next = await serversApi.sshAccessSessions(server.id, query);
      if (token !== sessionTokenRef.current) return;
      setSessions({ data: next, loading: false, error: null });
    } catch (cause) {
      if (token !== sessionTokenRef.current) return;
      setSessions((previous) => ({ ...previous, loading: false, error: errorText(cause, t('serversPage.sshAccess.loadFailed')) }));
    }
  }, [server.id, range, fromDate, toDate, stateFilter, debouncedUser, debouncedSource, sessionPage, sessionPageSize, t]);

  const loadAttempts = useCallback(async (silent: boolean) => {
    const params = localRangeParams(range, fromDate, toDate);
    if (!params) return;
    const token = ++attemptTokenRef.current;
    if (!silent) setAttempts((previous) => ({ ...previous, loading: previous.data === null, error: previous.error }));
    try {
      const query: SshAccessQuery = {
        ...params,
        user: debouncedUser.trim() || undefined,
        source: debouncedSource.trim() || undefined,
        page: attemptPage,
        pageSize: attemptPageSize,
      };
      const next = await serversApi.sshAccessAttempts(server.id, query);
      if (token !== attemptTokenRef.current) return;
      setAttempts({ data: next, loading: false, error: null });
    } catch (cause) {
      if (token !== attemptTokenRef.current) return;
      setAttempts((previous) => ({ ...previous, loading: false, error: errorText(cause, t('serversPage.sshAccess.loadFailed')) }));
    }
  }, [server.id, range, fromDate, toDate, debouncedUser, debouncedSource, attemptPage, attemptPageSize, t]);

  // Load only the visible segment; switching back keeps the cached rows and refreshes quietly.
  useEffect(() => {
    if (!active || view !== 'sessions') return;
    if (rangeInvalid) {
      setSessions((previous) => ({ ...previous, loading: false }));
      return;
    }
    void loadSessions(sessionsRef.current.data !== null);
  }, [active, view, rangeInvalid, loadSessions]);

  useEffect(() => {
    if (!active || view !== 'attempts') return;
    if (rangeInvalid) {
      setAttempts((previous) => ({ ...previous, loading: false }));
      return;
    }
    void loadAttempts(attemptsRef.current.data !== null);
  }, [active, view, rangeInvalid, loadAttempts]);

  useVisibleInterval(active && view === 'sessions' && !rangeInvalid, SESSION_POLL_MS, () => loadSessions(true));
  useVisibleInterval(active && view === 'attempts' && !rangeInvalid, ATTEMPT_POLL_MS, () => loadAttempts(true));

  const refreshing = view === 'sessions' ? sessions.loading : attempts.loading;
  const currentError = view === 'sessions' ? sessions.error : attempts.error;
  const currentData = view === 'sessions' ? sessions.data : attempts.data;
  const currentCoverage = currentData?.coverage ?? undefined;
  const coverage = coverageText(currentCoverage, t);

  const retryCurrent = () => {
    if (view === 'sessions') { void loadSessions(sessions.data !== null); }
    else { void loadAttempts(attempts.data !== null); }
  };

  const resetFilters = () => {
    setRange('7d');
    setFromDate('');
    setToDate('');
    setUserInput('');
    setSourceInput('');
    setStateFilter('all');
    setSessionPage(1);
    setAttemptPage(1);
  };

  const filtersDirty = range !== '7d' || Boolean(fromDate) || Boolean(toDate) || Boolean(userInput) || Boolean(sourceInput) || stateFilter !== 'all';

  const rangeOptions = [
    { value: 'today', label: t('serversPage.sshAccess.rangeToday') },
    { value: '7d', label: t('serversPage.sshAccess.range7') },
    { value: '30d', label: t('serversPage.sshAccess.range30') },
    { value: 'custom', label: t('serversPage.sshAccess.rangeCustom') },
  ];

  const unit = (key: 'day' | 'hour' | 'minute' | 'second') => t(`serversPage.sshAccess.unit.${key}`);

  const renderSessions = () => {
    const rows = sessions.data?.items ?? [];
    return (
      <Table wrapped stickyHeader density="sm" wrapClassName="fill-scroll" className="srv-table srv-ssh__table" aria-label={t('serversPage.sshAccess.sessions')}>
        <thead>
          <tr>
            <th scope="col">{t('serversPage.sshAccess.user')}</th>
            <th scope="col">{t('serversPage.sshAccess.source')}</th>
            <th scope="col">{t('serversPage.sshAccess.tty')}</th>
            <th scope="col">{t('serversPage.sshAccess.loginAt')}</th>
            <th scope="col">{t('serversPage.sshAccess.logoutAt')}</th>
            <th scope="col">{t('serversPage.sshAccess.duration')}</th>
            <th scope="col">{t('serversPage.sshAccess.status')}</th>
          </tr>
        </thead>
        <tbody>
          {sessions.loading && !sessions.data ? (
            Array.from({ length: 5 }).map((_, index) => (
              <tr key={`skeleton-${index}`}>
                {Array.from({ length: 7 }).map((__, cell) => (
                  <td key={cell}><Skeleton width="75%" height={14} /></td>
                ))}
              </tr>
            ))
          ) : rows.length === 0 ? (
            currentError ? null : (
              <TableEmptyRow colSpan={7}>
                <EmptyState compact icon={<History size={22} />} title={t('serversPage.sshAccess.empty')} description={t('serversPage.sshAccess.emptyHint')} />
              </TableEmptyRow>
            )
          ) : (
            rows.map((row) => {
              const online = !row.logoutAt;
              let durationSeconds = row.durationSeconds;
              if (online && (durationSeconds === undefined || durationSeconds === null)) {
                const login = parseDateTime(row.loginAt);
                if (login) durationSeconds = Math.max(0, Math.floor((Date.now() - login.getTime()) / 1000));
              }
              const origin = row.logoutOrigin === 'wtmp' ? t('serversPage.sshAccess.logoutWtmp') : row.logoutOrigin === 'live' ? t('serversPage.sshAccess.logoutLive') : undefined;
              return (
                <tr key={row.id}>
                  <td className="u-mono u-break">{row.user || '—'}</td>
                  <td>{sourceCell(row.sourceHost, row.sourceAddress)}</td>
                  <td className="u-mono">{row.tty || '—'}</td>
                  <td className="u-tabular srv-nowrap">{formatDateTime(row.loginAt, '—')}</td>
                  <td className="u-tabular srv-nowrap">{online ? <span className="muted">{t('serversPage.sshAccess.stillOnline')}</span> : formatDateTime(row.logoutAt, '—')}</td>
                  <td className="u-tabular srv-nowrap">{formatDurationParts(durationSeconds, unit)}</td>
                  <td>
                    <div className="srv-cell-stack">
                      <Badge tone={online ? 'success' : 'neutral'}>{online ? t('serversPage.sshAccess.online') : t('serversPage.sshAccess.ended')}</Badge>
                      {origin ? <span className="text-caption muted" title={origin}>{row.logoutOrigin}</span> : null}
                    </div>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </Table>
    );
  };

  const renderAttempts = () => {
    const rows: SshAccessAttempt[] = attempts.data?.items ?? [];
    return (
      <Table wrapped stickyHeader density="sm" wrapClassName="fill-scroll" className="srv-table srv-ssh__table" aria-label={t('serversPage.sshAccess.attempts')}>
        <thead>
          <tr>
            <th scope="col">{t('serversPage.sshAccess.attemptAt')}</th>
            <th scope="col">{t('serversPage.sshAccess.user')}</th>
            <th scope="col">{t('serversPage.sshAccess.source')}</th>
            <th scope="col">{t('serversPage.sshAccess.pid')}</th>
          </tr>
        </thead>
        <tbody>
          {attempts.loading && !attempts.data ? (
            Array.from({ length: 5 }).map((_, index) => (
              <tr key={`skeleton-${index}`}>
                {Array.from({ length: 4 }).map((__, cell) => (
                  <td key={cell}><Skeleton width="75%" height={14} /></td>
                ))}
              </tr>
            ))
          ) : rows.length === 0 ? (
            currentError ? null : (
              <TableEmptyRow colSpan={4}>
                <EmptyState compact icon={<ShieldAlert size={22} />} title={t('serversPage.sshAccess.empty')} description={t('serversPage.sshAccess.emptyHint')} />
              </TableEmptyRow>
            )
          ) : (
            rows.map((row) => (
              <tr key={row.id}>
                <td className="u-tabular srv-nowrap">{formatDateTime(row.attemptAt, '—')}</td>
                <td className="u-mono u-break">{row.user || '—'}</td>
                <td>{sourceCell(row.sourceHost, row.sourceAddress)}</td>
                <td className="u-tabular">{row.pid ?? '—'}</td>
              </tr>
            ))
          )}
        </tbody>
      </Table>
    );
  };

  const total = view === 'sessions' ? sessions.data?.total ?? 0 : attempts.data?.total ?? 0;
  const page = view === 'sessions' ? sessionPage : attemptPage;
  const pageSize = view === 'sessions' ? sessionPageSize : attemptPageSize;

  return (
    <div className="srv-tab srv-tab--fill srv-ssh" data-testid="server-ssh-access-tab">
      <div className="srv-tab__toolbar srv-ssh__toolbar">
        <div className="srv-ssh__filters">
          <SegmentedControl
            ariaLabel={t('serversPage.sshAccess.view')}
            value={view}
            onChange={(next) => setView(next as SshView)}
            options={[
              { value: 'sessions', label: t('serversPage.sshAccess.sessions') },
              { value: 'attempts', label: t('serversPage.sshAccess.attempts') },
            ]}
          />
          <Select
            aria-label={t('serversPage.sshAccess.range')}
            value={range}
            onChange={(event) => setRange(event.target.value as SshRange)}
            options={rangeOptions}
            className="srv-ssh__range"
          />
          {range === 'custom' ? (
            <>
              <FormField label={t('serversPage.sshAccess.from')} className="srv-ssh__date">
                <Input type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} />
              </FormField>
              <FormField label={t('serversPage.sshAccess.to')} className="srv-ssh__date">
                <Input type="date" value={toDate} onChange={(event) => setToDate(event.target.value)} />
              </FormField>
            </>
          ) : null}
          {view === 'sessions' ? (
            <Select
              aria-label={t('serversPage.sshAccess.state')}
              value={stateFilter}
              onChange={(event) => setStateFilter(event.target.value as 'all' | 'open')}
              options={[
                { value: 'all', label: t('serversPage.sshAccess.stateAll') },
                { value: 'open', label: t('serversPage.sshAccess.stateOpen') },
              ]}
              className="srv-ssh__state"
            />
          ) : null}
          <Input
            value={userInput}
            onChange={(event) => setUserInput(event.target.value)}
            placeholder={t('serversPage.sshAccess.filterUser')}
            aria-label={t('serversPage.sshAccess.filterUser')}
            className="srv-ssh__filter"
            autoComplete="off"
            spellCheck={false}
          />
          <Input
            value={sourceInput}
            onChange={(event) => setSourceInput(event.target.value)}
            placeholder={t('serversPage.sshAccess.filterSource')}
            aria-label={t('serversPage.sshAccess.filterSource')}
            className="srv-ssh__filter"
            autoComplete="off"
            spellCheck={false}
          />
          <Button variant="ghost" size="sm" disabled={!filtersDirty} onClick={resetFilters}>
            {t('serversPage.sshAccess.reset')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={14} />}
            loading={refreshing}
            onClick={retryCurrent}
          >
            {t('common.refresh')}
          </Button>
        </div>
      </div>

      {rangeInvalid ? (
        <InfoBar tone="warning" title={t('serversPage.sshAccess.range')}>{t('serversPage.sshAccess.invalidRange')}</InfoBar>
      ) : null}
      {currentData ? (
        <div className="srv-ssh__status">
          <Badge tone={coverage.tone}>{coverage.text}</Badge>
        </div>
      ) : null}
      {currentError ? (
        <InfoBar tone={(view === 'sessions' ? sessions.data : attempts.data) ? 'warning' : 'danger'} title={t('serversPage.sshAccess.loadFailed')}>
          <div className="srv-inline-error">
            <span>{currentError}</span>
            <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} loading={refreshing} onClick={retryCurrent}>
              {t('common.retry')}
            </Button>
          </div>
        </InfoBar>
      ) : null}

      {view === 'sessions' ? renderSessions() : renderAttempts()}

      {currentData ? (
        <div className="srv-tab__footer">
          <Pagination
            page={page}
            pageSize={pageSize}
            total={total}
            pageSizeOptions={PAGE_SIZE_OPTIONS}
            disabled={refreshing}
            onPageChange={(next) => {
              if (view === 'sessions') setSessionPage(next);
              else setAttemptPage(next);
            }}
            onPageSizeChange={(next) => {
              if (view === 'sessions') { setSessionPageSize(next); setSessionPage(1); }
              else { setAttemptPageSize(next); setAttemptPage(1); }
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

export default SshAccessTab;
