import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Activity,
  Cpu,
  Download,
  HardDriveDownload,
  HardDriveUpload,
  MemoryStick,
  RefreshCw,
  Upload,
} from '@/icons';
import type { ServerMetricsRange, ServerMetricsSeries } from '@/api/servers';
import { metricsFacilityApi } from '@/api/metricsFacility';
import { Button, EmptyState, InfoBar, SegmentedControl, Select, Skeleton } from '@/components/ui';
import { useI18n } from '@/i18n';
import type { MetricsWarningThresholds } from '@/types/metricsFacility';
import { formatDateTime } from '@/utils/datetime';
import type { MetricSeriesData, MetricThreshold } from '@/utils/metrics';
import { formatLatency, formatPercent, formatRate, seriesStats } from '@/utils/metrics';
import { ChartCard } from './ChartCard';
import MetricChart, { type MetricChartProps } from './MetricChart';
import {
  bucketSecondsForRange,
  cpuCurrent,
  cpuSeries,
  diskIoCurrent,
  diskIoSeries,
  hasSamples,
  latestSampleTime,
  memoryCurrent,
  memorySeries,
  metricsRangeOptions,
  networkCurrent,
  networkSeries,
  statsFor,
} from './metricsModel';

export type AutoRefreshMode = 'off' | '10m' | '30m' | '1h';

export const AUTO_REFRESH_OPTIONS: AutoRefreshMode[] = ['off', '10m', '30m', '1h'];

export function autoRefreshIntervalMs(mode: AutoRefreshMode): number | null {
  switch (mode) {
    case '10m': return 10 * 60 * 1000;
    case '30m': return 30 * 60 * 1000;
    case '1h': return 60 * 60 * 1000;
    default: return null;
  }
}

export interface MetricsPanelProps {
  series: ServerMetricsSeries | null;
  loading: boolean;
  error: string | null;
  range: ServerMetricsRange;
  onRangeChange: (range: ServerMetricsRange) => void;
  autoRefresh: AutoRefreshMode;
  onAutoRefreshChange: (mode: AutoRefreshMode) => void;
  onRefresh: () => void;
}

type ValueKind = MetricChartProps['valueKind'];

interface BandStats {
  average: number | null;
  maximum: number | null;
  minimum: number | null;
}

function bandStats(data: MetricSeriesData | undefined): BandStats {
  if (!data) return { average: null, maximum: null, minimum: null };
  const base = statsFor(data.points);
  const minimumValues = data.band?.min.map((point) => point.value) ?? [];
  const maximumValues = data.band?.max.map((point) => point.value) ?? [];
  const hasMinimum = minimumValues.some((value) => typeof value === 'number' && Number.isFinite(value));
  const hasMaximum = maximumValues.some((value) => typeof value === 'number' && Number.isFinite(value));
  return {
    average: base.average,
    maximum: hasMaximum ? seriesStats(maximumValues).peak : base.peak,
    minimum: hasMinimum ? seriesStats(minimumValues).minimum : base.minimum,
  };
}

function formatValue(value: number | null, kind: ValueKind): string {
  if (value === null || !Number.isFinite(value)) return '—';
  if (kind === 'percent') return formatPercent(value, 1);
  if (kind === 'latency') return formatLatency(value);
  return formatRate(value);
}

function hasPoints(data: MetricSeriesData[]): boolean {
  return data.some((item) => item.points.some((point) => typeof point.value === 'number' && Number.isFinite(point.value)));
}

/**
 * Metrics dashboard (UI-SRV-008 / UI-SRV-026): six charts from bucketed history
 * plus current values, warning thresholds from the metrics facility config and
 * a shared auto-refresh control. Old data stays on screen while refreshing.
 */
export function MetricsPanel({
  series,
  loading,
  error,
  range,
  onRangeChange,
  autoRefresh,
  onAutoRefreshChange,
  onRefresh,
}: MetricsPanelProps) {
  const { t } = useI18n();
  const [thresholds, setThresholds] = useState<MetricsWarningThresholds | null>(null);

  useEffect(() => {
    let active = true;
    metricsFacilityApi.config()
      .then((config) => {
        if (active) setThresholds(config.thresholds ?? null);
      })
      .catch(() => {
        // Threshold overlay is an enhancement; failure must not block charts.
      });
    return () => { active = false; };
  }, []);

  const thresholdOf = useCallback((value: number | undefined, kind: ValueKind): MetricThreshold | undefined => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
    return { value, label: t('serversPage.metrics.warningThreshold', { value: formatValue(value, kind) }) };
  }, [t]);

  const bandLabels = useMemo(() => ({
    average: t('serversPage.metrics.average'),
    minimum: t('serversPage.metrics.minimum'),
    maximum: t('serversPage.metrics.maximum'),
  }), [t]);

  const data = useMemo(() => {
    if (!series) return null;
    return {
      cpu: cpuSeries(series),
      memory: memorySeries(series),
      disk: diskIoSeries(series),
      network: networkSeries(series),
    };
  }, [series]);

  const loaded = hasSamples(series);
  const sampledAt = latestSampleTime(series);
  const sampleNote = sampledAt
    ? `${t('serversPage.metricsSampledAt')} ${formatDateTime(sampledAt, t('common.never'))}`
    : '';
  const hasAnyError = Boolean(error);

  const renderChart = (options: {
    key: string;
    title: string;
    icon: ReactNode;
    data: MetricSeriesData[];
    valueKind: ValueKind;
    current: number | null;
    threshold?: MetricThreshold;
    emptyText: string;
    banded: boolean;
  }) => {
    const { key, title, icon, data: chartData, valueKind, current, threshold, emptyText, banded } = options;
    const stats = bandStats(chartData[0]);
    const statsMax = chartData.length > 1 ? bandStats(chartData[1]) : null;
    const hasData = hasPoints(chartData);
    const ariaLabel = t('serversPage.metrics.chartAria', { title });
    const formatStat = (value: number | null) => formatValue(value, valueKind);

    return (
      <ChartCard
        key={key}
        title={title}
        icon={icon}
        value={loaded ? formatValue(current, valueKind) : '—'}
        valueLabel={t('serversPage.metrics.current')}
        empty={!hasData}
        loading={loading && !loaded}
        emptyText={emptyText}
        footer={(
          <div className="srv-chart-stats">
            <div className="srv-chart-stats__items">
              <span className="srv-chart-card__stat">
                {t('serversPage.metrics.average')}
                <strong className="u-tabular">{formatStat(stats.average)}</strong>
              </span>
              <span className="srv-chart-card__stat">
                {t('serversPage.metrics.maximum')}
                <strong className="u-tabular">{formatStat(stats.maximum)}</strong>
              </span>
              <span className="srv-chart-card__stat">
                {t('serversPage.metrics.minimum')}
                <strong className="u-tabular">{formatStat(stats.minimum)}</strong>
              </span>
              {statsMax ? (
                <>
                  <span className="srv-chart-card__stat">
                    {t('serversPage.metrics.maximum')}
                    <strong className="u-tabular">{formatStat(statsMax.average)}</strong>
                  </span>
                </>
              ) : null}
            </div>
            <div className="srv-chart-stats__hints">
              {banded ? <span>{t('serversPage.metrics.bandHint')}</span> : null}
              {threshold ? (
                <span>
                  {t('serversPage.metrics.thresholdHint')} · {threshold.label}
                </span>
              ) : null}
            </div>
          </div>
        )}
      >
        <div className="srv-metric-chart" data-metric={key}>
          <MetricChart
            series={chartData}
            valueKind={valueKind}
            label={ariaLabel}
            threshold={threshold}
            bandLabels={bandLabels}
          />
        </div>
      </ChartCard>
    );
  };

  const metricCards = data ? (
    <div className="srv-metric-grid">
      {renderChart({
        key: 'cpu',
        title: t('serversPage.metrics.cpuUsage'),
        icon: <Cpu size={14} />,
        data: data.cpu,
        valueKind: 'percent',
        current: cpuCurrent(series),
        threshold: thresholdOf(thresholds?.cpuUsagePercent, 'percent'),
        emptyText: t('serversPage.metrics.notReported'),
        banded: true,
      })}
      {renderChart({
        key: 'memory',
        title: t('serversPage.metrics.memoryUsage'),
        icon: <MemoryStick size={14} />,
        data: data.memory,
        valueKind: 'percent',
        current: memoryCurrent(series)?.percent ?? null,
        threshold: thresholdOf(thresholds?.memoryUsagePercent, 'percent'),
        emptyText: t('serversPage.metrics.notReported'),
        banded: false,
      })}
      {renderChart({
        key: 'disk-read',
        title: t('serversPage.metrics.diskRead'),
        icon: <HardDriveDownload size={14} />,
        data: [data.disk[0]],
        valueKind: 'bytes',
        current: diskIoCurrent(series)?.read ?? null,
        threshold: thresholdOf(thresholds?.diskReadBytesPerSecond, 'bytes'),
        emptyText: t('serversPage.metrics.diskIoNotReported'),
        banded: true,
      })}
      {renderChart({
        key: 'disk-write',
        title: t('serversPage.metrics.diskWrite'),
        icon: <HardDriveUpload size={14} />,
        data: [data.disk[1]],
        valueKind: 'bytes',
        current: diskIoCurrent(series)?.write ?? null,
        threshold: thresholdOf(thresholds?.diskWriteBytesPerSecond, 'bytes'),
        emptyText: t('serversPage.metrics.diskIoNotReported'),
        banded: true,
      })}
      {renderChart({
        key: 'network-rx',
        title: t('serversPage.networkRx'),
        icon: <Download size={14} />,
        data: [data.network[0]],
        valueKind: 'bytes',
        current: networkCurrent(series)?.rx ?? null,
        threshold: thresholdOf(thresholds?.networkRxBytesPerSecond, 'bytes'),
        emptyText: t('serversPage.metrics.notReported'),
        banded: true,
      })}
      {renderChart({
        key: 'network-tx',
        title: t('serversPage.networkTx'),
        icon: <Upload size={14} />,
        data: [data.network[1]],
        valueKind: 'bytes',
        current: networkCurrent(series)?.tx ?? null,
        threshold: thresholdOf(thresholds?.networkTxBytesPerSecond, 'bytes'),
        emptyText: t('serversPage.metrics.notReported'),
        banded: true,
      })}
    </div>
  ) : null;

  return (
    <section className="srv-metrics" data-testid="server-metrics-panel" aria-label={t('serversPage.metrics')}>
      <div className="srv-metrics__toolbar">
        <div className="srv-metrics__range">
          <SegmentedControl
            value={range}
            onChange={(value) => onRangeChange(value as ServerMetricsRange)}
            options={metricsRangeOptions.map((option) => ({ value: option.value, label: option.label }))}
            ariaLabel={t('serversPage.metrics.range')}
          />
        </div>
        <div className="srv-metrics__controls">
          {sampleNote ? <span className="srv-metrics__sampled text-caption">{sampleNote}</span> : null}
          <Select
            className="srv-metrics__auto"
            value={autoRefresh}
            onChange={(event) => onAutoRefreshChange(event.target.value as AutoRefreshMode)}
            options={AUTO_REFRESH_OPTIONS.map((mode) => ({ value: mode, label: t(`autoRefresh.${mode}`) }))}
            aria-label={t('serversPage.metrics.autoRefresh')}
            title={t('autoRefresh.hint')}
          />
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={14} />}
            loading={loading}
            onClick={onRefresh}
          >
            {t('common.refresh')}
          </Button>
        </div>
      </div>

      {range === '1d' || range === '7d' ? (
        <p className="srv-metrics__note text-caption">
          {t('serversPage.metrics.bucketNote')} · {t('serversPage.metrics.bucketSize', { seconds: bucketSecondsForRange(range) })}
        </p>
      ) : null}

      {hasAnyError ? (
        <InfoBar
          tone="warning"
          title={t('serversPage.metricsFailed')}
          className="srv-metrics__error"
        >
          <div className="srv-metrics__error-body">
            <span>{error}</span>
            <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} loading={loading} onClick={onRefresh}>
              {t('common.retry')}
            </Button>
          </div>
        </InfoBar>
      ) : null}

      {!loaded && loading ? (
        <div className="srv-metric-grid" aria-busy="true">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="srv-chart-card srv-chart-card--skeleton">
              <Skeleton width={140} height={16} />
              <Skeleton width="100%" height={168} radius="sm" />
            </div>
          ))}
        </div>
      ) : !loaded && !error ? (
        <div className="srv-metrics__empty">
          <EmptyState
            icon={<Activity size={20} />}
            title={t('serversPage.noMetrics')}
            description={t('serversPage.noMetricsHint')}
            action={(
              <Button variant="secondary" icon={<RefreshCw size={14} />} loading={loading} onClick={onRefresh}>
                {t('common.refresh')}
              </Button>
            )}
          />
        </div>
      ) : (
        metricCards
      )}
    </section>
  );
}

export default MetricsPanel;
