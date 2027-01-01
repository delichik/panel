import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  Check,
  CircleAlert,
  CircleGauge,
  Download,
  HardDrive,
  Network,
  Radar,
  RefreshCcw,
  Server,
  TimerReset,
  UploadCloud,
  type LucideIcon,
} from '@/icons';
import { Page, PageBody, PageHeader } from '@/components/layout/Page';
import { Button, EmptyState, InfoBar, Popover, Select, Skeleton } from '@/components/ui';
import { useI18n } from '@/i18n';
import { serversApi, type ServerMetricsSeries } from '@/api/servers';
import { packagesApi } from '@/api/packages';
import { containersApi } from '@/api/containers';
import { applicationsApi } from '@/api/applications';
import { networkProbeFacilityApi } from '@/api/networkProbe';
import { metricsFacilityApi } from '@/api/metricsFacility';
import { reverseProxyFacilityApi } from '@/api/facilityApps';
import type { ServerDto } from '@/types/servers';
import type { MetricsFacilityConfig } from '@/types/metricsFacility';
import type {
  NetworkProbeConfig,
  NetworkProbeResult,
  NetworkProbeServerResults,
} from '@/types/networkProbe';
import type { ApplicationSummaryDto } from '@/types/applications';
import { isAbortError } from '@/utils/requestState';
import { gatewayFailureMessage, gatewayReconcileFailure, type GatewayFailure } from '@/pages/facilities/gatewayFailure';
import {
  applicationRatio,
  buildServerCards,
  emptyApplicationSummary,
  summarizeApplications,
  summarizeCapacity,
  summarizeNodeCards,
} from './model';
import {
  AUTO_REFRESH_MODES,
  useAutoRefresh,
  type AutoRefreshMode,
} from './useAutoRefresh';
import ServerCard from './ServerCard';
import SummaryHeader from './SummaryHeader';
import './overview.css';

/** Candidate probe sources: every server in `all` mode, otherwise the configured list. */
function probeCandidateIds(config: NetworkProbeConfig | null, items: ServerDto[]): string[] {
  if (!config || config.mode === 'all') return items.map((item) => item.id);
  const selected = new Set(config.serverIds);
  return items.filter((item) => selected.has(item.id)).map((item) => item.id);
}

/** Small bounded worker pool so a large fleet does not open hundreds of sockets at once. */
async function forEachWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  const queue = [...items];
  const runners = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    for (;;) {
      const item = queue.shift();
      if (item === undefined) return;
      await worker(item);
    }
  });
  await Promise.all(runners);
}

interface SkeletonMetric {
  icon: LucideIcon;
  hasTrack: boolean;
}

const SKELETON_ROWS: Array<[SkeletonMetric, SkeletonMetric]> = [
  [{ icon: CircleGauge, hasTrack: true }, { icon: Activity, hasTrack: false }],
  [{ icon: Server, hasTrack: true }, { icon: HardDrive, hasTrack: true }],
  [{ icon: Download, hasTrack: false }, { icon: UploadCloud, hasTrack: false }],
  [{ icon: Download, hasTrack: false }, { icon: UploadCloud, hasTrack: false }],
  [{ icon: Radar, hasTrack: true }, { icon: Network, hasTrack: true }],
];

export function OverviewPage() {
  const { t } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();
  const autoRefresh = useAutoRefresh();

  const [servers, setServers] = useState<ServerDto[]>([]);
  const [metricsById, setMetricsById] = useState<Record<string, ServerMetricsSeries | undefined>>({});
  const [metricsErrorIds, setMetricsErrorIds] = useState<Set<string>>(new Set());
  const [packageUpdatesById, setPackageUpdatesById] = useState<Record<string, number | null>>({});
  const [imageUpdatesById, setImageUpdatesById] = useState<Record<string, number | null>>({});
  const [probeConfig, setProbeConfig] = useState<NetworkProbeConfig | null>(null);
  const [metricsConfig, setMetricsConfig] = useState<MetricsFacilityConfig | null>(null);
  const [probeSourceId, setProbeSourceId] = useState<string>(() => {
    const params = new URLSearchParams(location.search);
    return params.get('probe') ?? '';
  });
  const [probeResults, setProbeResults] = useState<NetworkProbeServerResults | null>(null);
  const [applications, setApplications] = useState<ApplicationSummaryDto[]>([]);
  const [applicationsTotal, setApplicationsTotal] = useState(0);
  const [applicationsError, setApplicationsError] = useState(false);
  const [reverseProxyAlert, setReverseProxyAlert] = useState<{ stopped: boolean; error: string; failure: GatewayFailure | null } | null>(null);
  const [pageLoading, setPageLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [pageError, setPageError] = useState('');
  const [autoOpen, setAutoOpen] = useState(false);

  const locationRef = useRef(location);
  locationRef.current = location;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const tRef = useRef(t);
  tRef.current = t;
  const serversRef = useRef(servers);
  serversRef.current = servers;
  const metricsByIdRef = useRef(metricsById);
  metricsByIdRef.current = metricsById;
  const metricsErrorIdsRef = useRef(metricsErrorIds);
  metricsErrorIdsRef.current = metricsErrorIds;
  const packageUpdatesByIdRef = useRef(packageUpdatesById);
  packageUpdatesByIdRef.current = packageUpdatesById;
  const imageUpdatesByIdRef = useRef(imageUpdatesById);
  imageUpdatesByIdRef.current = imageUpdatesById;
  const probeConfigRef = useRef(probeConfig);
  probeConfigRef.current = probeConfig;
  const probeSourceIdRef = useRef(probeSourceId);
  probeSourceIdRef.current = probeSourceId;
  const probeResultsRef = useRef(probeResults);
  probeResultsRef.current = probeResults;
  const applicationsRef = useRef(applications);
  applicationsRef.current = applications;

  const loadSeq = useRef(0);
  const probeSeq = useRef(0);
  const loadInFlight = useRef(false);
  const controllerRef = useRef<AbortController | null>(null);

  const queryValue = useCallback((name: string): string | undefined => {
    const params = new URLSearchParams(locationRef.current.search);
    return params.has(name) ? params.get(name) ?? '' : undefined;
  }, []);

  const syncProbeQuery = useCallback((value: string) => {
    const params = new URLSearchParams(locationRef.current.search);
    const current = params.has('probe') ? params.get('probe') ?? '' : '';
    if (value && current !== value) {
      params.set('probe', value);
      navigateRef.current(
        { pathname: locationRef.current.pathname, search: `?${params.toString()}`, hash: locationRef.current.hash },
        { replace: true },
      );
      return;
    }
    if (!value && params.has('probe')) {
      params.delete('probe');
      const search = params.toString();
      navigateRef.current(
        { pathname: locationRef.current.pathname, search: search ? `?${search}` : '', hash: locationRef.current.hash },
        { replace: true },
      );
    }
  }, []);

  const loadProbeResults = useCallback(async (sourceId: string, signal: AbortSignal) => {
    const seq = ++probeSeq.current;
    if (!sourceId) {
      probeResultsRef.current = null;
      setProbeResults(null);
      return;
    }
    try {
      const result = await serversApi.networkProbes(sourceId, { signal }, true);
      if (seq !== probeSeq.current) return;
      probeResultsRef.current = result;
      setProbeResults(result);
    } catch (err) {
      // Probe failures only blank the latency/loss cells; the rest of the card stays usable.
      if (isAbortError(err) || seq !== probeSeq.current) return;
    }
  }, []);

  const loadServerDetails = useCallback(
    async (items: ServerDto[], options: { signal: AbortSignal; includeUpdates: boolean }) => {
      // Keep the previous values as a baseline: a single failed request must not wipe a card.
      const nextMetrics: Record<string, ServerMetricsSeries | undefined> = { ...metricsByIdRef.current };
      const nextErrors = new Set<string>();
      const nextPackages = { ...packageUpdatesByIdRef.current };
      const nextImages = { ...imageUpdatesByIdRef.current };
      await forEachWithConcurrency(items, 6, async (server) => {
        if (options.signal.aborted) return;
        const jobs: Promise<unknown>[] = [
          serversApi
            .metricsBucketed(server.id, '1d', 1800, { signal: options.signal })
            .then((series) => {
              nextMetrics[server.id] = series;
            })
            .catch((err) => {
              if (!isAbortError(err)) nextErrors.add(server.id);
            }),
        ];
        if (options.includeUpdates) {
          jobs.push(
            packagesApi
              .updates(server.id, { signal: options.signal })
              .then((list) => {
                nextPackages[server.id] = list.updates.length;
              })
              .catch((err) => {
                if (!isAbortError(err)) nextPackages[server.id] = null;
              }),
          );
          jobs.push(
            containersApi
              .images(server.id, { signal: options.signal })
              .then((list) => {
                nextImages[server.id] = list.items.filter((item) => item.updateAvailable).length;
              })
              .catch((err) => {
                if (!isAbortError(err)) nextImages[server.id] = null;
              }),
          );
        }
        await Promise.all(jobs);
      });
      if (options.signal.aborted) return;
      metricsByIdRef.current = nextMetrics;
      setMetricsById(nextMetrics);
      metricsErrorIdsRef.current = nextErrors;
      setMetricsErrorIds(nextErrors);
      if (options.includeUpdates) {
        packageUpdatesByIdRef.current = nextPackages;
        setPackageUpdatesById(nextPackages);
        imageUpdatesByIdRef.current = nextImages;
        setImageUpdatesById(nextImages);
      }
    },
    [],
  );

  const load = useCallback(
    async (options: { initial?: boolean; includeUpdates?: boolean } = {}) => {
      // Manual/auto refresh never races an in-flight load: concurrent runs would abort each
      // other and make the page look empty. A tick that arrives mid-load is skipped.
      if (loadInFlight.current) return;
      loadInFlight.current = true;
      const seq = ++loadSeq.current;
      controllerRef.current?.abort();
      const request = new AbortController();
      controllerRef.current = request;
      const initial = Boolean(options.initial) || serversRef.current.length === 0;
      if (initial) {
        setPageLoading(true);
        setPageError('');
      } else {
        setRefreshing(true);
      }
      try {
        const [serversResult, configResult, applicationsResult, metricsConfigResult, proxyResult] = await Promise.allSettled([
          serversApi.list({ signal: request.signal }),
          networkProbeFacilityApi.config({ signal: request.signal }),
          applicationsApi.list({ pageSize: 200 }, { signal: request.signal }),
          metricsFacilityApi.config({ signal: request.signal }),
          reverseProxyFacilityApi.getConfig({ signal: request.signal }),
        ]);
        if (seq !== loadSeq.current) return;
        if (serversResult.status === 'rejected') throw serversResult.reason;
        setPageError('');
        // An occasional empty auto-refresh response keeps the current servers instead of
        // flashing the "no servers" empty state over a populated dashboard.
        if (serversResult.value.length > 0 || serversRef.current.length === 0) {
          serversRef.current = serversResult.value;
          setServers(serversResult.value);
        }
        const nextProbeConfig = configResult.status === 'fulfilled' ? configResult.value : null;
        const nextMetricsConfig = metricsConfigResult.status === 'fulfilled' ? metricsConfigResult.value : null;
        probeConfigRef.current = nextProbeConfig;
        setProbeConfig(nextProbeConfig);
        setMetricsConfig(nextMetricsConfig);
        if (proxyResult.status === 'fulfilled') {
          const stopped = Boolean(proxyResult.value?.reconcileStopped);
          const error = typeof proxyResult.value?.lastError === 'string' ? proxyResult.value.lastError.trim() : '';
          const failure = gatewayReconcileFailure(proxyResult.value);
          setReverseProxyAlert(stopped || error || failure ? { stopped, error, failure } : null);
        }
        // The application summary is independent: a failure marks only that group unavailable.
        if (applicationsResult.status === 'fulfilled') {
          applicationsRef.current = applicationsResult.value.items;
          setApplications(applicationsResult.value.items);
          setApplicationsTotal(applicationsResult.value.total);
          setApplicationsError(false);
        } else if (applicationsRef.current.length === 0) {
          setApplicationsError(true);
        }

        const candidates = probeCandidateIds(nextProbeConfig, serversRef.current);
        const requested = queryValue('probe') ?? '';
        const nextSource = candidates.includes(probeSourceIdRef.current)
          ? probeSourceIdRef.current
          : candidates.includes(requested)
            ? requested
            : candidates[0] ?? '';
        probeSourceIdRef.current = nextSource;
        setProbeSourceId(nextSource);
        syncProbeQuery(nextSource);

        // Probe results and node metrics are independent: one failing must not block the other.
        await Promise.allSettled([
          loadProbeResults(nextSource, request.signal),
          loadServerDetails(serversRef.current, {
            signal: request.signal,
            includeUpdates: Boolean(options.includeUpdates),
          }),
        ]);
      } catch (err) {
        if (isAbortError(err) || seq !== loadSeq.current) return;
        // First load failure → page error state. Refresh failure → keep stale data and say so.
        setPageError(err instanceof Error ? err.message : tRef.current('common.loadFailed'));
      } finally {
        // Only the run that still owns the controller may release the lock:
        // an aborted earlier run (StrictMode's first mount, or a replaced
        // request) must never clear the in-flight state of the current run.
        if (controllerRef.current === request) {
          controllerRef.current = null;
          loadInFlight.current = false;
        }
        if (seq === loadSeq.current) {
          setPageLoading(false);
          setRefreshing(false);
        }
      }
    },
    [loadProbeResults, loadServerDetails, queryValue, syncProbeQuery],
  );

  useEffect(() => {
    void load({ initial: true, includeUpdates: true });
    autoRefresh.start(() => load({ includeUpdates: false }));
    return () => {
      // Release the lock and invalidate the run before aborting so the
      // aborted request's finally cannot clobber the next mount's load.
      loadSeq.current += 1;
      probeSeq.current += 1;
      controllerRef.current?.abort();
      controllerRef.current = null;
      loadInFlight.current = false;
    };
    // Start once on mount; load/autoRefresh read the newest state through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const candidateIds = probeCandidateIds(probeConfig, servers);
  const probeSourceOptions = candidateIds.map((id) => {
    const server = servers.find((item) => item.id === id);
    return { value: id, label: server ? `${server.name} · ${server.host}` : id };
  });

  const warningThresholds = {
    cpu: metricsConfig?.thresholds.cpuUsagePercent ?? null,
    latency: probeConfig?.thresholds.latencyMs ?? null,
    packetLoss: probeConfig?.thresholds.packetLossPercent ?? null,
  };

  const cards = buildServerCards({
    servers,
    metricsById,
    metricsErrorIds,
    probeSourceId,
    probeResults: probeResults?.results ?? [],
    packageUpdatesById,
    imageUpdatesById,
  });
  const nodeSummary = summarizeNodeCards(cards);
  const applicationSummary = applicationsError
    ? emptyApplicationSummary()
    : summarizeApplications(applications, applicationsTotal || applications.length);
  const capacity = summarizeCapacity(cards);
  const initialLoading = pageLoading && servers.length === 0;

  function changeProbeSource(value: string) {
    // With candidates present the selector must never put the page into a
    // "no probe source" state (UI-OVR-015): an empty/invalid choice falls
    // back to the first candidate instead of dropping `?probe=`.
    const next = candidateIds.includes(value) ? value : candidateIds[0] ?? '';
    probeSourceIdRef.current = next;
    setProbeSourceId(next);
    syncProbeQuery(next);
    const request = new AbortController();
    void loadProbeResults(next, request.signal);
  }

  function manualRefresh() {
    void load({ includeUpdates: true });
  }

  function handleAutoOpenChange(open: boolean) {
    setAutoOpen(open);
  }

  function selectAutoMode(mode: AutoRefreshMode, close: () => void) {
    autoRefresh.setMode(mode);
    close();
  }

  return (
    <Page className="ov-page">
      <PageHeader
        title={t('routes.overview.title')}
        actions={
          <>
            <div className="ov-probe">
              <label className="ov-probe__label" htmlFor="ov-probe-source">
                {t('overviewPage.probeSource')}
              </label>
              <Select
                id="ov-probe-source"
                className="ov-probe__select"
                value={probeSourceId}
                options={probeSourceOptions}
                disabled={probeSourceOptions.length === 0}
                placeholder={probeSourceOptions.length === 0 ? t('overviewPage.probeSourcePlaceholder') : undefined}
                aria-label={t('overviewPage.probeSource')}
                onChange={(event) => changeProbeSource(event.target.value)}
              />
            </div>
            <Popover
              open={autoOpen}
              onOpenChange={handleAutoOpenChange}
              align="end"
              ariaLabel={t('overviewPage.autoRefreshMenuLabel')}
              trigger={
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<TimerReset size={14} aria-hidden="true" />}
                  title={t('autoRefresh.hint')}
                  data-testid="overview-auto-refresh"
                >
                  {t('overviewPage.autoRefreshTrigger', {
                    mode: t(`autoRefresh.${autoRefresh.mode}`),
                  })}
                </Button>
              }
            >
              {(close) => (
                <div className="ov-auto">
                  <p className="ov-auto__hint">{t('autoRefresh.hint')}</p>
                  <div
                    className="ov-auto__options"
                    role="group"
                    aria-label={t('overviewPage.autoRefreshMenuLabel')}
                  >
                    {AUTO_REFRESH_MODES.map((mode) => {
                      const active = autoRefresh.mode === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          className={`ov-auto__option${active ? ' ov-auto__option--active' : ''}`}
                          aria-pressed={active}
                          onClick={() => selectAutoMode(mode, close)}
                        >
                          <span>{t(`autoRefresh.${mode}`)}</span>
                          {active ? <Check size={14} className="ov-auto__check" aria-hidden="true" /> : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </Popover>
            <Button
              variant="primary"
              size="sm"
              icon={<RefreshCcw size={14} aria-hidden="true" />}
              loading={refreshing}
              disabled={initialLoading}
              onClick={manualRefresh}
              data-testid="overview-refresh"
            >
              {t('common.refresh')}
            </Button>
          </>
        }
      />

      <PageBody className="ov-body">
        <SummaryHeader
          loading={initialLoading}
          nodeSummary={nodeSummary}
          applicationSummary={applicationSummary}
          capacity={capacity}
        />

        {initialLoading ? (
          <>
            <p className="sr-only" role="status">
              {t('common.loading')}
            </p>
            <div
              className="ov-cards"
              data-testid="overview-cards-skeleton"
              aria-busy="true"
              aria-hidden="true"
            >
              {[0, 1, 2].map((cardIndex) => (
                <article key={cardIndex} className="ov-card ov-card--skeleton">
                  <div className="ov-skel-head">
                    <div className="ov-skel-head__left">
                      <Skeleton width={8} height={8} radius={999} />
                      <Skeleton width={128} height={18} radius={6} />
                    </div>
                    <Skeleton width={20} height={20} radius={6} />
                  </div>
                  <div className="ov-skel-rows">
                    {SKELETON_ROWS.map((pair, pairIndex) => (
                      <div key={pairIndex} className="ov-skel-row">
                        {pair.map((cell, cellIndex) => {
                          const CellIcon = cell.icon;
                          return (
                            <div key={cellIndex} className="ov-skel-cell">
                              <div className="ov-skel-cell__head">
                                <span className="ov-skel-cell__label">
                                  <CellIcon size={14} className="ov-metric__icon" aria-hidden="true" />
                                  <Skeleton width={56} height={13} radius={4} />
                                </span>
                                <Skeleton width={44} height={14} radius={4} />
                              </div>
                              {cell.hasTrack ? (
                                <Skeleton width="100%" height={7} radius={999} />
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </article>
              ))}
            </div>
          </>
        ) : (
          <>
            {reverseProxyAlert?.stopped ? (
              <div data-testid="overview-gateway-stopped">
                <InfoBar tone="warning" title={t('overviewPage.facilityReconcileStoppedTitle')}>
                  <div className="ov-stale__body">
                    <span className="ov-stale__text">
                      {reverseProxyAlert.failure
                        ? gatewayFailureMessage(reverseProxyAlert.failure, t)
                        : reverseProxyAlert.error || t('facilityDiagnostics.stoppedNoDetail')}
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => navigate('/applications/facility-apps/reverse-proxy')}
                    >
                      {t('overviewPage.facilityReconcileStoppedAction')}
                    </Button>
                  </div>
                </InfoBar>
              </div>
            ) : null}

            {pageError && servers.length > 0 ? (
              <div data-testid="overview-stale">
                <InfoBar tone="warning" title={t('overviewPage.staleTitle')}>
                  <div className="ov-stale__body">
                    <span className="ov-stale__text" role="alert">
                      {pageError}
                    </span>
                    <Button size="sm" variant="secondary" loading={refreshing} onClick={manualRefresh}>
                      {t('common.retry')}
                    </Button>
                  </div>
                </InfoBar>
              </div>
            ) : null}

            {pageError && servers.length === 0 ? (
              <div className="ov-empty" data-testid="overview-error">
                <EmptyState
                  icon={<CircleAlert size={24} aria-hidden="true" />}
                  title={t('common.loadFailed')}
                  description={pageError}
                  action={
                    <Button
                      size="sm"
                      variant="primary"
                      loading={pageLoading}
                      onClick={() => void load({ initial: true, includeUpdates: true })}
                    >
                      {t('common.retry')}
                    </Button>
                  }
                />
              </div>
            ) : servers.length === 0 ? (
              <div className="ov-empty" data-testid="overview-empty">
                <EmptyState
                  icon={<Server size={24} aria-hidden="true" />}
                  title={t('overviewPage.noServersConnected')}
                  description={t('overviewPage.addServerHint')}
                  action={
                    <Button variant="primary" icon={<Server size={14} aria-hidden="true" />} onClick={() => navigate('/servers')}>
                      {t('common.add')}
                    </Button>
                  }
                />
              </div>
            ) : (
              <div className="ov-cards" data-testid="overview-cards">
                {cards.map((card) => (
                  <ServerCard key={card.server.id} card={card} thresholds={warningThresholds} />
                ))}
              </div>
            )}
          </>
        )}
      </PageBody>
    </Page>
  );
}

export default OverviewPage;
