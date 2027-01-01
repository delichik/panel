import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, Globe2, HardDrive, Radar, RefreshCw } from '@/icons';
import type { LucideIcon } from '@/icons';
import { Badge, Button, EmptyState, Skeleton } from '@/components/ui';
import { Page, PageBody, PageHeader } from '@/components/layout/Page';
import { useI18n } from '@/i18n';
import { serversApi } from '@/api/servers';
import { reverseProxyFacilityApi, storageShareFacilityApi } from '@/api/facilityApps';
import { networkProbeFacilityApi } from '@/api/networkProbe';
import { metricsFacilityApi } from '@/api/metricsFacility';
import { gatewayFailureMessage, gatewayReconcileFailure } from './gatewayFailure';
import './facilities.css';

export type FacilityCatalogKind = 'reverse-proxy' | 'storage-share' | 'network-probe' | 'metrics';

type LoadStatus = 'loading' | 'ready' | 'error';

interface StatCell {
  label: string;
  value: string;
}

const FACILITY_KINDS: FacilityCatalogKind[] = ['reverse-proxy', 'storage-share', 'network-probe', 'metrics'];

const KIND_ICON: Record<FacilityCatalogKind, LucideIcon> = {
  'reverse-proxy': Globe2,
  'storage-share': HardDrive,
  'network-probe': Radar,
  metrics: Activity,
};

const KIND_TONE: Record<FacilityCatalogKind, string> = {
  'reverse-proxy': 'fac-cat-card__icon--proxy',
  'storage-share': 'fac-cat-card__icon--storage',
  'network-probe': 'fac-cat-card__icon--probe',
  metrics: 'fac-cat-card__icon--metrics',
};

const EMPTY_STATS: Record<FacilityCatalogKind, StatCell[]> = {
  'reverse-proxy': [
    { label: 'routes', value: '—' },
    { label: 'nodes', value: '—' },
    { label: 'assets', value: '—' },
  ],
  'storage-share': [
    { label: 'partitions', value: '—' },
    { label: 'servers', value: '—' },
    { label: 'roots', value: '—' },
  ],
  'network-probe': [
    { label: 'probeNodes', value: '—' },
    { label: 'targets', value: '—' },
    { label: 'mode', value: '—' },
  ],
  metrics: [
    { label: 'metricNodes', value: '—' },
    { label: 'scope', value: '—' },
    { label: 'retention', value: '—' },
  ],
};

function count(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '—';
}

/** Pure stat builders so the catalog summary stays testable without React. */
export function buildReverseProxyStats(
  config: { routes?: number; routeSummaries?: unknown[]; enabledServers?: string[]; deploymentServers?: string[]; staticAssets?: unknown[] } | null,
): Record<string, string> {
  if (!config) return { routes: '—', nodes: '—', assets: '—' };
  const routes = typeof config.routes === 'number' ? config.routes : Array.isArray(config.routeSummaries) ? config.routeSummaries.length : undefined;
  const nodes = Array.isArray(config.enabledServers) ? config.enabledServers.length : Array.isArray(config.deploymentServers) ? config.deploymentServers.length : undefined;
  const assets = Array.isArray(config.staticAssets) ? config.staticAssets.length : undefined;
  return { routes: count(routes), nodes: count(nodes), assets: count(assets) };
}

export function buildStorageShareStats(
  config: { partitions?: unknown[]; servers?: Array<{ root?: string }>; enabled?: boolean } | null,
): Record<string, string> {
  if (!config) return { partitions: '—', servers: '—', roots: '—' };
  const servers = Array.isArray(config.servers) ? config.servers : [];
  const roots = new Set(servers.map((server) => (typeof server?.root === 'string' ? server.root : '')).filter(Boolean));
  return {
    partitions: count(Array.isArray(config.partitions) ? config.partitions.length : undefined),
    servers: count(Array.isArray(config.servers) ? servers.length : undefined),
    roots: count(roots.size),
  };
}

export function buildScopeStats(
  mode: string | undefined,
  selectedCount: number,
  totalServers: number | null,
  t: (key: string, params?: Record<string, string | number>) => string,
): { nodes: string; scope: string } {
  const all = mode === 'all';
  const nodes = all ? (totalServers === null ? '—' : String(totalServers)) : selectedCount > 0 ? String(selectedCount) : '0';
  const scope = all ? t('facilitiesPage.catalog.modeAll') : t('facilitiesPage.catalog.modeSelected', { count: selectedCount });
  return { nodes, scope };
}

export interface FacilityCatalogProps {
  refreshToken?: number;
}

export default function FacilityCatalog({ refreshToken = 0 }: FacilityCatalogProps = {}) {
  const { t } = useI18n();
  const [statuses, setStatuses] = useState<Record<FacilityCatalogKind, LoadStatus>>({
    'reverse-proxy': 'loading',
    'storage-share': 'loading',
    'network-probe': 'loading',
    metrics: 'loading',
  });
  const [stats, setStats] = useState<Record<FacilityCatalogKind, Record<string, string>>>(() => {
    const initial = {} as Record<FacilityCatalogKind, Record<string, string>>;
    for (const kind of FACILITY_KINDS) {
      const entry: Record<string, string> = {};
      for (const cell of EMPTY_STATS[kind]) entry[cell.label] = cell.value;
      initial[kind] = entry;
    }
    return initial;
  });
  const [alerts, setAlerts] = useState<Partial<Record<FacilityCatalogKind, { stopped: boolean; error: string }>>>({});
  const requestRef = useRef(0);
  const mountedRef = useRef(true);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const setKind = useCallback(
    (
      kind: FacilityCatalogKind,
      status: LoadStatus,
      next: Record<string, string>,
      alert?: { stopped: boolean; error: string },
    ) => {
      if (!mountedRef.current) return;
      setStatuses((prev) => ({ ...prev, [kind]: status }));
      if (status === 'ready') setStats((prev) => ({ ...prev, [kind]: next }));
      setAlerts((prev) => ({ ...prev, [kind]: alert }));
    },
    [],
  );

  const load = useCallback(async () => {
    const request = ++requestRef.current;
    const isCurrent = () => mountedRef.current && requestRef.current === request;
    setRefreshing(true);

    const serversPromise = serversApi.list({}).then(
      (servers) => ({ ok: true as const, servers }),
      () => ({ ok: false as const }),
    );

    const proxyPromise = reverseProxyFacilityApi.getConfig().then(
      (config) => ({ ok: true as const, config }),
      () => ({ ok: false as const }),
    );
    const storagePromise = storageShareFacilityApi.get().then(
      (config) => ({ ok: true as const, config }),
      () => ({ ok: false as const }),
    );
    const probePromise = networkProbeFacilityApi.config().then(
      (config) => ({ ok: true as const, config }),
      () => ({ ok: false as const }),
    );
    const metricsPromise = metricsFacilityApi.config().then(
      (config) => ({ ok: true as const, config }),
      () => ({ ok: false as const }),
    );

    const [proxyResult, storageResult, serversResult] = await Promise.all([proxyPromise, storagePromise, serversPromise]);
    if (!isCurrent()) return;

    if (proxyResult.ok) {
      const cfg = proxyResult.config;
      const stopped = Boolean(cfg?.reconcileStopped);
      const failure = gatewayReconcileFailure(cfg);
      const error = failure
        ? gatewayFailureMessage(failure, t)
        : typeof cfg?.lastError === 'string'
          ? cfg.lastError.trim()
          : '';
      setKind('reverse-proxy', 'ready', buildReverseProxyStats(cfg), stopped || error ? { stopped, error } : undefined);
    } else {
      setKind('reverse-proxy', 'error', {});
    }
    if (storageResult.ok) {
      const cfg = storageResult.config;
      const error = typeof cfg?.lastError === 'string' ? cfg.lastError.trim() : '';
      setKind('storage-share', 'ready', buildStorageShareStats(cfg), error ? { stopped: false, error } : undefined);
    } else {
      setKind('storage-share', 'error', {});
    }
    const totalServers = serversResult.ok ? serversResult.servers.length : null;

    const [probeResult, metricsResult] = await Promise.all([probePromise, metricsPromise]);
    if (!isCurrent()) return;

    if (probeResult.ok) {
      const config = probeResult.config;
      const scope = buildScopeStats(config?.mode, Array.isArray(config?.serverIds) ? config.serverIds.length : 0, totalServers, t);
      const targets = totalServers === null ? '—' : String(totalServers);
      setKind('network-probe', 'ready', { probeNodes: scope.nodes, targets, mode: scope.scope });
    } else {
      setKind('network-probe', 'error', {});
    }
    if (metricsResult.ok) {
      const config = metricsResult.config;
      const scope = buildScopeStats(config?.mode, Array.isArray(config?.serverIds) ? config.serverIds.length : 0, totalServers, t);
      const days = typeof config?.retentionDays === 'number' ? t('facilitiesPage.catalog.days', { days: config.retentionDays }) : '—';
      setKind('metrics', 'ready', { metricNodes: scope.nodes, scope: scope.scope, retention: days });
    } else {
      setKind('metrics', 'error', {});
    }
    setRefreshing(false);
  }, [setKind, t]);

  useEffect(() => {
    void load();
    return () => {
      requestRef.current += 1;
    };
  }, [load]);

  const lastRefreshTokenRef = useRef(refreshToken);
  useEffect(() => {
    if (refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken;
      if (refreshToken > 0) void load();
    }
  }, [refreshToken, load]);

  const kindMeta = useMemo(
    () =>
      ({
        'reverse-proxy': {
          title: t('facilitiesPage.catalog.kinds.reverseProxy.title'),
          description: t('facilitiesPage.catalog.kinds.reverseProxy.description'),
        },
        'storage-share': {
          title: t('facilitiesPage.catalog.kinds.storageShare.title'),
          description: t('facilitiesPage.catalog.kinds.storageShare.description'),
        },
        'network-probe': {
          title: t('facilitiesPage.catalog.kinds.networkProbe.title'),
          description: t('facilitiesPage.catalog.kinds.networkProbe.description'),
        },
        metrics: {
          title: t('facilitiesPage.catalog.kinds.metrics.title'),
          description: t('facilitiesPage.catalog.kinds.metrics.description'),
        },
      }) as Record<FacilityCatalogKind, { title: string; description: string }>,
    [t],
  );

  return (
    <Page>
      <PageHeader
        title={t('facilitiesPage.catalog.title')}
        description={t('facilitiesPage.catalog.description')}
        actions={
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={15} aria-hidden="true" />}
            loading={refreshing}
            onClick={() => void load()}
          >
            {t('facilitiesPage.common.refresh')}
          </Button>
        }
      />
      <PageBody>
        <div className="fac-cat-grid">
          {FACILITY_KINDS.map((kind) => {
            const Icon = KIND_ICON[kind];
            const meta = kindMeta[kind];
            const status = statuses[kind];
            const cells = EMPTY_STATS[kind].map((cell) => ({ label: t(`facilitiesPage.catalog.stats.${cell.label}`), value: stats[kind][cell.label] ?? '—' }));
            const alert = alerts[kind];
            return (
              <article key={kind} className="fac-card fac-cat-card" aria-labelledby={`fac-cat-${kind}-title`}>
                <div className="fac-cat-card__head">
                  <span className={`fac-cat-card__icon ${KIND_TONE[kind]}`} aria-hidden="true">
                    <Icon size={22} />
                  </span>
                  <div className="fac-cat-card__titles">
                    <div className="fac-cat-card__title-row">
                      <h2 id={`fac-cat-${kind}-title`} className="fac-cat-card__title">
                        {meta.title}
                      </h2>
                      {alert?.stopped ? (
                        <Badge tone="warning" size="sm">
                          {t('facilityDiagnostics.stopped')}
                        </Badge>
                      ) : null}
                    </div>
                    <p className="fac-cat-card__desc">{meta.description}</p>
                  </div>
                </div>
                <div
                  className="fac-cat-card__stats"
                  role="group"
                  aria-label={t('facilitiesPage.catalog.statsLabel', { name: meta.title })}
                  aria-busy={status === 'loading'}
                >
                  {status === 'loading'
                    ? [0, 1, 2].map((index) => (
                        <div key={index} className="fac-cat-stat fac-cat-stat--loading">
                          <Skeleton width="52%" height={11} />
                          <Skeleton width="64%" height={22} />
                        </div>
                      ))
                    : cells.map((cell) => (
                        <div key={cell.label} className="fac-cat-stat">
                          <span className="fac-cat-stat__label">{cell.label}</span>
                          <span className="fac-cat-stat__value fac-mono">{cell.value}</span>
                        </div>
                      ))}
                </div>
                {status === 'ready' && (alert?.error || alert?.stopped) ? (
                  <p className="fac-cat-card__error" role="status">
                    {alert.error || t('facilityDiagnostics.stoppedNoDetail')}
                  </p>
                ) : null}
                {status === 'error' ? (
                  <p className="fac-cat-card__error" role="status">
                    {t('facilitiesPage.catalog.cardUnavailable')}
                  </p>
                ) : (
                  <div className="fac-cat-card__footer">
                    <Link
                      className="fac-cat-link"
                      to={`/applications/facility-apps/${kind}`}
                      aria-label={t('facilitiesPage.catalog.open', { name: meta.title })}
                    >
                      {t('facilitiesPage.catalog.manage')}
                    </Link>
                  </div>
                )}
                {status === 'error' ? (
                  <div className="fac-cat-card__footer">
                    <Link className="fac-cat-link" to={`/applications/facility-apps/${kind}`}>
                      {t('facilitiesPage.catalog.manage')}
                    </Link>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
        {FACILITY_KINDS.every((kind) => statuses[kind] === 'error') ? (
          <EmptyState
            compact
            icon={<RefreshCw size={20} aria-hidden="true" />}
            title={t('facilitiesPage.catalog.allUnavailable')}
            description={t('facilitiesPage.catalog.allUnavailableHint')}
            action={
              <Button variant="secondary" icon={<RefreshCw size={16} aria-hidden="true" />} onClick={() => void load()}>
                {t('facilitiesPage.common.refresh')}
              </Button>
            }
          />
        ) : null}
      </PageBody>
    </Page>
  );
}
