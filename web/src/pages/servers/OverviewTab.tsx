import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, History, RefreshCw } from '@/icons';
import type { ServerMetricsRange, ServerMetricsSeries } from '@/api/servers';
import { tasksApi } from '@/api/tasks';
import { Badge, Button, InfoBar, PropertyList, Skeleton, StatusBadge, resolveStatusTone } from '@/components/ui';
import { useI18n } from '@/i18n';
import type { ServerDto } from '@/types/servers';
import type { TaskDto } from '@/types/tasks';
import { formatDateTime } from '@/utils/datetime';
import { MetricsPanel, type AutoRefreshMode } from './MetricsPanel';
import { OverviewSummary } from './OverviewSummary';
import ProbeOverviewPanel from './ProbeOverviewPanel';
import {
  architectureLabel,
  connectionHost,
  credentialLabel,
  privilegeStatusKey,
  proxyErrorKey,
  proxyModeLabelKey,
  proxyTunnelDisplayName,
  serverProxyMode,
  serverSummaryStatusKey,
  serverSummaryTone,
} from './model';

export interface OverviewTabProps {
  server: ServerDto;
  /** Localized credential label ("name / username") when the credential list loaded. */
  credentialDisplay?: string;
  metrics: ServerMetricsSeries | null;
  metricsLoading: boolean;
  metricsError: string | null;
  metricsRange: ServerMetricsRange;
  onMetricsRangeChange: (range: ServerMetricsRange) => void;
  autoRefresh: AutoRefreshMode;
  onAutoRefreshChange: (mode: AutoRefreshMode) => void;
  onRefreshMetrics: () => void;
  /** Bumped by parent after an operation so task cards / recent operations reload. */
  refreshToken?: number;
  onTaskSettled?: () => void;
}

const ACTIVE_TASK_STATUSES = new Set(['queued', 'scheduled', 'running']);
const TASK_POLL_MS = 2000;

function statusKeyOf(status: string): string {
  switch (status) {
    case 'queued':
    case 'scheduled':
    case 'running':
    case 'completed':
    case 'failed':
    case 'failed_retryable':
    case 'blocked':
    case 'cancelled':
      return `tasksPage.status.${status}`;
    default:
      return 'tasksPage.status.unknown';
  }
}

/**
 * Initialization task card (UI-SRV-005 / UI-SRV-013): tracks the task started
 * when a server was registered. Shows a status badge, current stage/error,
 * activity link and polls every 2 s while the task is still active.
 */
function InitialTaskCard({ taskId, refreshToken, onSettled }: { taskId: string; refreshToken: number; onSettled?: () => void }) {
  const { t } = useI18n();
  const [task, setTask] = useState<TaskDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const tokenRef = useRef(0);
  const settledRef = useRef(false);
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;

  const load = useCallback(async (silent: boolean) => {
    const token = ++tokenRef.current;
    if (!silent) setLoading(true);
    try {
      const next = await tasksApi.get(taskId);
      if (token !== tokenRef.current) return;
      setTask(next);
      setError(null);
      if (!ACTIVE_TASK_STATUSES.has(next.status)) {
        if (!settledRef.current) {
          settledRef.current = true;
          onSettledRef.current?.();
        }
      }
    } catch (cause) {
      if (token !== tokenRef.current) return;
      setError(cause instanceof Error ? cause.message : t('serversPage.initialTaskLoadFailed'));
    } finally {
      if (token === tokenRef.current) setLoading(false);
    }
  }, [taskId, t]);

  useEffect(() => {
    settledRef.current = false;
    setTask(null);
    setError(null);
    void load(false);
    return () => { tokenRef.current += 1; };
  }, [taskId, load]);

  useEffect(() => {
    if (refreshToken > 0) void load(true);
  }, [refreshToken, load]);

  const active = task ? ACTIVE_TASK_STATUSES.has(task.status) : false;
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void load(true);
    }, TASK_POLL_MS);
    return () => window.clearInterval(timer);
  }, [active, load]);

  const status = task?.status ?? 'unknown';
  const tone = resolveStatusTone('task', status);
  const href = `/events?executionId=${encodeURIComponent(taskId)}`;

  return (
    <section className="srv-detail-section srv-init-task" data-testid="server-initial-task" aria-label={t('serversPage.initialTask')}>
      <header className="srv-detail-section__head">
        <h3 className="srv-detail-section__title">{t('serversPage.initialTask')}</h3>
        <div className="srv-init-task__aside">
          {task ? <Badge tone={tone}>{t(statusKeyOf(task.status))}</Badge> : null}
          <Button variant="ghost" size="sm" icon={<RefreshCw size={14} />} loading={loading} onClick={() => { void load(Boolean(task)); }}>
            {t('common.refresh')}
          </Button>
        </div>
      </header>
      {error ? (
        <InfoBar tone="danger" title={t('serversPage.initialTaskLoadFailed')}>
          <div className="srv-inline-error">
            <span>{error}</span>
            <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} loading={loading} onClick={() => { void load(Boolean(task)); }}>
              {t('common.retry')}
            </Button>
          </div>
        </InfoBar>
      ) : loading && !task ? (
        <div className="srv-init-task__skeleton">
          <Skeleton width={180} height={16} />
          <Skeleton width="70%" height={14} />
        </div>
      ) : task ? (
        <div className="srv-init-task__body">
          <StatusBadge status={task.status} domain="task" label={t(statusKeyOf(task.status))} />
          <div className="srv-init-task__text">
            <p className="srv-init-task__summary">{task.summary || task.type}</p>
            {task.stage ? <p className="srv-init-task__stage text-caption">{task.stage}</p> : null}
            {task.error ? (
              <p className="srv-init-task__error" role="alert">{task.error}</p>
            ) : null}
          </div>
          <Link className="srv-link" to={href}>
            {t('serversPage.viewTaskActivity')}
            <ArrowUpRight size={14} aria-hidden="true" />
          </Link>
        </div>
      ) : null}
    </section>
  );
}

/**
 * Recent operations for this server, sourced from the executions API so the
 * overview shows what happened last without leaving the overlay.
 */
function RecentOperations({ serverId, refreshToken }: { serverId: string; refreshToken: number }) {
  const { t } = useI18n();
  const [items, setItems] = useState<TaskDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tokenRef = useRef(0);

  const load = useCallback(async (silent: boolean) => {
    const token = ++tokenRef.current;
    if (!silent) setLoading(true);
    try {
      const page = await tasksApi.list({ serverId, page: 1, pageSize: 6 });
      if (token !== tokenRef.current) return;
      setItems(page.items ?? []);
      setError(null);
      setLoaded(true);
    } catch (cause) {
      if (token !== tokenRef.current) return;
      setError(cause instanceof Error ? cause.message : t('serversPage.recentOperationsLoadFailed'));
      setLoaded(true);
    } finally {
      if (token === tokenRef.current) setLoading(false);
    }
  }, [serverId, t]);

  useEffect(() => {
    setItems([]);
    setError(null);
    setLoaded(false);
    void load(false);
    return () => { tokenRef.current += 1; };
  }, [load]);

  useEffect(() => {
    if (refreshToken > 0) void load(true);
  }, [refreshToken, load]);

  return (
    <section className="srv-detail-section srv-recent-ops" data-testid="server-recent-operations" aria-label={t('serversPage.recentOperations')}>
      <header className="srv-detail-section__head">
        <h3 className="srv-detail-section__title">
          <History size={15} aria-hidden="true" />
          {t('serversPage.recentOperations')}
        </h3>
        <Button variant="ghost" size="sm" icon={<RefreshCw size={14} />} loading={loading} onClick={() => { void load(Boolean(loaded)); }}>
          {t('common.refresh')}
        </Button>
      </header>
      {error ? (
        <InfoBar tone={loaded && items.length ? 'warning' : 'danger'} title={t('serversPage.recentOperationsLoadFailed')}>
          <div className="srv-inline-error">
            <span>{error}</span>
            <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} loading={loading} onClick={() => { void load(Boolean(loaded)); }}>
              {t('common.retry')}
            </Button>
          </div>
        </InfoBar>
      ) : null}
      {loading && !loaded ? (
        <div className="srv-recent-ops__skeleton">
          {Array.from({ length: 3 }).map((_, index) => (
            <Skeleton key={index} width="100%" height={20} />
          ))}
        </div>
      ) : items.length ? (
        <ul className="srv-recent-ops__list">
          {items.map((task) => {
            const tone = resolveStatusTone('task', task.status);
            return (
              <li key={task.id} className="srv-recent-ops__item">
                <div className="srv-recent-ops__main">
                  <Link className="srv-recent-ops__title" to={`/events?executionId=${encodeURIComponent(task.id)}`}>
                    {task.summary || task.type}
                  </Link>
                  <span className="srv-recent-ops__meta text-caption">
                    {formatDateTime(task.createdAt, t('common.never'))}
                  </span>
                </div>
                <Badge tone={tone}>{t(statusKeyOf(task.status))}</Badge>
              </li>
            );
          })}
        </ul>
      ) : !error ? (
        <p className="srv-recent-ops__empty text-caption">{t('serversPage.noRecentOperations')}</p>
      ) : null}
    </section>
  );
}

/**
 * Overview tab (UI-SRV-002 / UI-SRV-030): summary card, metrics dashboard,
 * probe history panel, then connection info + initial task + recent operations.
 */
export function OverviewTab({
  server,
  credentialDisplay,
  metrics,
  metricsLoading,
  metricsError,
  metricsRange,
  onMetricsRangeChange,
  autoRefresh,
  onAutoRefreshChange,
  onRefreshMetrics,
  refreshToken = 0,
  onTaskSettled,
}: OverviewTabProps) {
  const { t } = useI18n();
  const proxyMode = serverProxyMode(server);
  const proxyModeLabel = t(proxyModeLabelKey(server.proxyMode));
  const proxyDetail = proxyMode === 'ssh_tunnel'
    ? proxyTunnelDisplayName(server) || t('serversPage.proxy.tunnelUnknown')
    : proxyMode === 'socks5'
      ? server.socks5Address || t('common.notAvailable')
      : proxyModeLabel;
  const proxyText = server.proxyInvalid
    ? `${proxyModeLabel} · ${t(proxyErrorKey(server))}`
    : proxyMode === 'direct'
      ? proxyModeLabel
      : `${proxyModeLabel} · ${proxyDetail}`;

  const connectionItems = [
    { label: t('serversPage.host'), value: connectionHost(server), mono: true },
    { label: t('serversPage.port'), value: String(server.port), mono: true },
    { label: t('serversPage.credential'), value: credentialDisplay || server.credentialId || t('common.notAvailable'), mono: !credentialDisplay },
    { label: t('serversPage.proxy.label'), value: proxyText, wide: true },
    { label: t('serversPage.dockerHost'), value: server.dockerHost || t('common.notAvailable'), mono: true, wide: true },
    { label: t('serversPage.os'), value: server.os?.prettyName || t('common.notAvailable') },
    { label: t('serversPage.architecture'), value: architectureLabel(server.architecture) || t('common.notAvailable') },
    { label: t('serversPage.privilegeAndSecurity'), value: t(privilegeStatusKey(server)) },
    { label: t('serversPage.lastChecked'), value: formatDateTime(server.lastCheckedAt, t('common.never')) },
    { label: t('serversPage.updatedAt'), value: formatDateTime(server.updatedAt, t('common.never')) },
    { label: t('serversPage.columns.address'), value: connectionHost(server), mono: true, wide: true },
  ];

  return (
    <div className="srv-tab srv-overview" data-testid="server-overview-tab">
      <div className="srv-detail-scroll srv-overview__scroll">
        <OverviewSummary server={server} metrics={metrics} metricsLoading={metricsLoading} />

        {server.initialTaskId ? (
          <InitialTaskCard
            taskId={server.initialTaskId}
            refreshToken={refreshToken}
            onSettled={onTaskSettled}
          />
        ) : null}

        <MetricsPanel
          series={metrics}
          loading={metricsLoading}
          error={metricsError}
          range={metricsRange}
          onRangeChange={onMetricsRangeChange}
          autoRefresh={autoRefresh}
          onAutoRefreshChange={onAutoRefreshChange}
          onRefresh={onRefreshMetrics}
        />

        <ProbeOverviewPanel serverId={server.id} refreshToken={refreshToken} />

        <div className="srv-overview__links">
          <section className="srv-detail-section srv-connection" data-testid="server-connection" aria-label={t('serversPage.connection')}>
            <header className="srv-detail-section__head">
              <h3 className="srv-detail-section__title">{t('serversPage.connection')}</h3>
            </header>
            <PropertyList items={connectionItems} columns={2} />
          </section>

          <RecentOperations serverId={server.id} refreshToken={refreshToken} />
        </div>
      </div>
    </div>
  );
}

export default OverviewTab;
