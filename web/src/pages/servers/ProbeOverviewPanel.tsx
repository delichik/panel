import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Gauge, RefreshCw, ShieldAlert, Timer, TrendingDown } from '@/icons';
import { networkProbeFacilityApi } from '@/api/networkProbe';
import { Badge, Button, EmptyState, InfoBar, Skeleton } from '@/components/ui';
import { useI18n } from '@/i18n';
import type { NetworkProbeConfig, NetworkProbeTargetResult } from '@/types/networkProbe';
import { formatLatency, formatPercent, seriesStats, type MetricSeriesData, type MetricThreshold } from '@/utils/metrics';
import { probeHistorySeries } from '@/utils/networkProbe';
import { ChartCard } from './ChartCard';
import MetricChart from './MetricChart';
import { summarizeProbeOverview } from './probeSummary';

export interface ProbeOverviewPanelProps {
  serverId: string;
  /** Increment to force a refresh (overview refresh action). */
  refreshToken?: number;
}

interface ProbeStats {
  average: number | null;
  maximum: number | null;
  minimum: number | null;
}

function statsFromSeries(data: MetricSeriesData): ProbeStats {
  const base = seriesStats(data.points.map((point) => point.value));
  const mins = data.band?.min.map((point) => point.value) ?? [];
  const maxs = data.band?.max.map((point) => point.value) ?? [];
  const hasMin = mins.some((value) => typeof value === 'number' && Number.isFinite(value));
  const hasMax = maxs.some((value) => typeof value === 'number' && Number.isFinite(value));
  return {
    average: base.average,
    maximum: hasMax ? seriesStats(maxs).peak : base.peak,
    minimum: hasMin ? seriesStats(mins).minimum : base.minimum,
  };
}

function hasAnyPoint(data: MetricSeriesData): boolean {
  return data.points.some((point) => typeof point.value === 'number' && Number.isFinite(point.value));
}

/**
 * Probe overview (UI-SRV-027): latency and packet-loss history for this server,
 * aggregated across every probe source that targets it. No source selector.
 * Uses the facility-apps targets view (`view=targets&history=1`); the current
 * server is located by `serverId` in the returned `nodes`.
 */
export function ProbeOverviewPanel({ serverId, refreshToken = 0 }: ProbeOverviewPanelProps) {
  const { t } = useI18n();
  const [target, setTarget] = useState<NetworkProbeTargetResult | null>(null);
  const [config, setConfig] = useState<NetworkProbeConfig | null>(null);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const guardRef = useRef<ReturnType<typeof createGuard> | null>(null);
  if (!guardRef.current) guardRef.current = createGuard();

  const load = useCallback(async (silent: boolean) => {
    if (!serverId) return;
    const run = guardRef.current!.next();
    if (!silent) setLoading(true);
    try {
      const [matrix, facilityConfig] = await Promise.all([
        networkProbeFacilityApi.targets(undefined, true),
        networkProbeFacilityApi.config().catch(() => null),
      ]);
      if (!run.isCurrent()) return;
      setTarget(matrix.nodes.find((node) => node.serverId === serverId) ?? null);
      if (facilityConfig) setConfig(facilityConfig);
      setError(null);
      setLoaded(true);
    } catch (cause) {
      if (!run.isCurrent()) return;
      setError(cause instanceof Error ? cause.message : t('serversPage.probe.loadFailed'));
      setLoaded(true);
    } finally {
      if (run.isCurrent()) setLoading(false);
    }
  }, [serverId, t]);

  // Reset cached data when switching servers; a stale response never overwrites.
  useEffect(() => {
    setTarget(null);
    setError(null);
    setLoaded(false);
    setConfig(null);
    void load(false);
  }, [serverId, load]);

  useEffect(() => {
    if (refreshToken > 0) void load(true);
  }, [refreshToken, load]);

  // If the first load already failed, retry keeps the existing error visible
  // until a new result arrives; `load` handles that.
  const summary = useMemo(
    () => summarizeProbeOverview(target, t),
    [target, t],
  );

  const latencySeries = useMemo(
    () => probeHistorySeries(target?.history, 'latency', 'probe-latency', 'latency'),
    [target],
  );
  const lossSeries = useMemo(
    () => probeHistorySeries(target?.history, 'packetLoss', 'probe-loss', 'packet-loss'),
    [target],
  );

  const latencyStats = statsFromSeries(latencySeries);
  const lossStats = statsFromSeries(lossSeries);

  const latencyThreshold: MetricThreshold | undefined = config?.thresholds?.latencyMs && config.thresholds.latencyMs > 0
    ? { value: config.thresholds.latencyMs, label: t('serversPage.metrics.warningThreshold', { value: formatLatency(config.thresholds.latencyMs) }) }
    : undefined;
  const lossThreshold: MetricThreshold | undefined = config?.thresholds?.packetLossPercent && config.thresholds.packetLossPercent > 0
    ? { value: config.thresholds.packetLossPercent, label: t('serversPage.metrics.warningThreshold', { value: formatPercent(config.thresholds.packetLossPercent, 1) }) }
    : undefined;

  const bandLabels = useMemo(() => ({
    average: t('serversPage.metrics.average'),
    minimum: t('serversPage.metrics.minimum'),
    maximum: t('serversPage.metrics.maximum'),
  }), [t]);

  const hasLatency = hasAnyPoint(latencySeries);
  const hasLoss = hasAnyPoint(lossSeries);
  const showCharts = loaded && summary.hasResult;
  const showEmptyResult = loaded && !summary.hasResult && !error;

  const renderStatsFooter = (stats: ProbeStats, kind: 'latency' | 'percent', threshold?: MetricThreshold) => {
    const fmt = (value: number | null) => (value === null ? '—' : kind === 'latency' ? formatLatency(value) : formatPercent(value, 1));
    return (
      <div className="srv-chart-stats">
        <div className="srv-chart-stats__items">
          <span className="srv-chart-card__stat">
            {t('serversPage.metrics.average')}
            <strong className="u-tabular">{fmt(stats.average)}</strong>
          </span>
          <span className="srv-chart-card__stat">
            {t('serversPage.metrics.maximum')}
            <strong className="u-tabular">{fmt(stats.maximum)}</strong>
          </span>
          <span className="srv-chart-card__stat">
            {t('serversPage.metrics.minimum')}
            <strong className="u-tabular">{fmt(stats.minimum)}</strong>
          </span>
        </div>
        <div className="srv-chart-stats__hints">
          <span>{t('serversPage.metrics.bandHint')}</span>
          {threshold ? <span>{t('serversPage.metrics.thresholdHint')} · {threshold.label}</span> : null}
        </div>
      </div>
    );
  };

  return (
    <section
      className="srv-surface srv-probe-panel"
      data-testid="probe-overview-panel"
      aria-label={t('serversPage.probe.historyTitle')}
    >
      <header className="srv-probe-panel__head">
        <div className="srv-probe-panel__title">
          <span className="srv-probe-panel__icon" aria-hidden="true"><Activity size={16} /></span>
          <div>
            <h3 className="srv-probe-panel__heading">{t('serversPage.probe.historyTitle')}</h3>
            <p className="srv-probe-panel__sub text-caption">
              {t('serversPage.probe.sourceHint')}
              {summary.hasResult ? ` · ${t('serversPage.probe.sampledAt')} ${summary.sampledAt}` : ''}
            </p>
          </div>
        </div>
        <div className="srv-probe-panel__aside">
          {loaded ? <Badge tone={summary.tone}>{summary.status}</Badge> : null}
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={14} />}
            loading={loading}
            onClick={() => { void load(Boolean(target)); }}
          >
            {t('common.refresh')}
          </Button>
        </div>
      </header>

      {error ? (
        <InfoBar tone={target ? 'warning' : 'danger'} title={t('serversPage.probe.loadFailed')}>
          <div className="srv-probe-panel__error">
            <span>{error}</span>
            <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} loading={loading} onClick={() => { void load(Boolean(target)); }}>
              {t('common.retry')}
            </Button>
          </div>
        </InfoBar>
      ) : null}

      {!loaded && !error ? (
        <div className="srv-probe-grid" aria-busy="true">
          {Array.from({ length: 2 }).map((_, index) => (
            <div key={index} className="srv-chart-card srv-chart-card--skeleton">
              <Skeleton width={170} height={16} />
              <Skeleton width="100%" height={168} radius="sm" />
            </div>
          ))}
        </div>
      ) : null}

      {showEmptyResult ? (
        <div className="srv-probe-panel__empty">
          <EmptyState
            compact
            icon={<Timer size={20} />}
            title={t('serversPage.probe.noResults')}
            description={t('serversPage.probe.noResultsHint')}
          />
        </div>
      ) : null}

      {loaded && (showCharts || error) ? (
        <div className="srv-probe-grid">
          <ChartCard
            title={t('serversPage.probe.latencyHistory')}
            icon={<Gauge size={14} />}
            value={summary.hasResult ? summary.latency : '—'}
            valueLabel={t('serversPage.metrics.current')}
            empty={!hasLatency}
            emptyText={t('serversPage.probe.noHistory')}
            footer={renderStatsFooter(latencyStats, 'latency', latencyThreshold)}
          >
            <div className="srv-metric-chart" data-metric="probe-latency">
              <MetricChart
                series={[latencySeries]}
                valueKind="latency"
                label={t('serversPage.metrics.chartAria', { title: t('serversPage.probe.latencyHistory') })}
                threshold={latencyThreshold}
                bandLabels={bandLabels}
              />
            </div>
          </ChartCard>
          <ChartCard
            title={t('serversPage.probe.packetLossHistory')}
            icon={<TrendingDown size={14} />}
            value={summary.hasResult ? summary.packetLoss : '—'}
            valueLabel={t('serversPage.metrics.current')}
            empty={!hasLoss}
            emptyText={t('serversPage.probe.noHistory')}
            footer={renderStatsFooter(lossStats, 'percent', lossThreshold)}
          >
            <div className="srv-metric-chart" data-metric="probe-loss">
              <MetricChart
                series={[lossSeries]}
                valueKind="percent"
                label={t('serversPage.metrics.chartAria', { title: t('serversPage.probe.packetLossHistory') })}
                threshold={lossThreshold}
                bandLabels={bandLabels}
              />
            </div>
          </ChartCard>
        </div>
      ) : null}

      {showCharts && target && target.worstPacketLossPercent !== null && target.worstPacketLossPercent !== undefined ? (
        <p className="srv-probe-panel__footnote text-caption">
          <ShieldAlert size={13} aria-hidden="true" />
          {t('serversPage.probe.worstLoss', { value: formatPercent(target.worstPacketLossPercent, 1) })}
          {` · ${t('serversPage.probe.sourceCount', { count: target.sourceCount })}`}
        </p>
      ) : null}
    </section>
  );
}

/** Minimal latest-request guard: only the most recent call may update state. */
function createGuard() {
  let current = 0;
  return {
    next() {
      current += 1;
      const token = current;
      return { isCurrent: () => token === current };
    },
  };
}

export default ProbeOverviewPanel;
