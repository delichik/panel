import {
  Activity,
  Anchor,
  ChevronRight,
  CircleGauge,
  Download,
  HardDrive,
  Layers,
  Network,
  Package,
  Radar,
  RotateCw,
  Server,
  UploadCloud,
  type LucideIcon,
} from '@/icons';
import { useNavigate } from 'react-router-dom';
import { Badge, IconButton } from '@/components/ui';
import { useI18n } from '@/i18n';
import type { HistoryKind, MetricTone, ServerCardView } from './model';
import {
  diskPercent,
  formatBytes,
  formatLatency,
  formatLoad,
  formatPacketLoss,
  formatPercent,
  formatRate,
  memoryPercent,
  percentTone,
  valueTone,
} from './model';
import MetricCell, { type MetricCellProps, type MetricValueTone } from './MetricCell';

export interface ServerCardProps {
  card: ServerCardView;
  /** Warning thresholds derived from facility config; the fixed scale is used when absent. */
  thresholds?: { cpu?: number | null; latency?: number | null; packetLoss?: number | null };
}

interface CellView extends MetricCellProps {
  tone: MetricValueTone;
}

function toneToValueTone(tone: MetricTone | null): MetricValueTone {
  return tone ?? 'neutral';
}

export function ServerCard({ card, thresholds }: ServerCardProps) {
  const { t } = useI18n();
  const navigate = useNavigate();

  const statusLabel = t(`overviewPage.node${card.status.charAt(0).toUpperCase()}${card.status.slice(1)}`);
  const metricsUsable = card.status === 'online';
  const memoryPct = metricsUsable ? memoryPercent(card.metrics) : null;
  const diskPct = metricsUsable ? diskPercent(card.metrics) : null;
  const probeStale = card.probeStale;
  const probeMissing = !card.probeAvailable;

  function historyCell(
    icon: LucideIcon,
    kind: HistoryKind,
    label: string,
    value: number | null,
    text: string,
    history: Array<number | null>,
    muted: boolean,
    threshold?: number | null,
  ): CellView {
    const tone = muted || value === null ? null : valueTone(kind, value, threshold);
    return {
      label,
      icon,
      text,
      tone: toneToValueTone(tone),
      muted: muted || value === null,
      ariaLabel: `${label} · ${t('overviewPage.last24Hours')}`,
      kind,
      history,
      threshold,
    };
  }

  function plainCell(
    icon: LucideIcon,
    kind: HistoryKind | null,
    label: string,
    value: number | null,
    text: string,
    muted: boolean,
  ): CellView {
    const tone = !kind || muted || value === null ? null : valueTone(kind, value);
    return {
      label,
      icon,
      text,
      tone: toneToValueTone(tone),
      muted: muted || value === null,
      plain: true,
      ariaLabel: label,
    };
  }

  function meterCell(icon: LucideIcon, label: string, percent: number | null, hint: string): CellView {
    const tone = percent === null ? null : percentTone(percent);
    return {
      label,
      icon,
      text: percent === null ? '—' : formatPercent(percent, 0),
      tone: toneToValueTone(tone),
      muted: percent === null,
      hint,
      ariaLabel: `${label}: ${percent === null ? '—' : formatPercent(percent, 0)}`,
      percent,
    };
  }

  const cpuCell: CellView = historyCell(
    CircleGauge,
    'cpu',
    t('overviewPage.metricCpu'),
    metricsUsable ? card.metrics.cpuPercent : null,
    metricsUsable ? formatPercent(card.metrics.cpuPercent, 1) : '—',
    card.cpuHistory,
    !metricsUsable,
    thresholds?.cpu,
  );

  const loadCell: CellView = plainCell(
    Activity,
    'load',
    t('overviewPage.metricLoad'),
    metricsUsable ? card.metrics.load1 : null,
    metricsUsable ? formatLoad(card.metrics.load1) : '—',
    !metricsUsable,
  );

  // The probe source never probes itself: its own latency / loss are dashed
  // placeholders with an explicit hint, never a fake zero.
  const probePlaceholder = (icon: LucideIcon, label: string): CellView => ({
    label,
    icon,
    text: '—',
    tone: 'neutral',
    muted: true,
    placeholder: true,
    ariaLabel: t('overviewPage.probeSourceMetricHint'),
  });

  const latencyCell: CellView = card.isProbeSource
    ? probePlaceholder(Radar, t('overviewPage.metricLatency'))
    : historyCell(
      Radar,
      'latency',
      t('overviewPage.metricLatency'),
      probeMissing ? null : card.probeLatencyMs,
      probeMissing ? '—' : formatLatency(card.probeLatencyMs),
      card.latencyHistory,
      probeStale,
      thresholds?.latency,
    );

  const lossCell: CellView = card.isProbeSource
    ? probePlaceholder(Network, t('overviewPage.metricPacketLoss'))
    : historyCell(
      Network,
      'packetLoss',
      t('overviewPage.metricPacketLoss'),
      probeMissing ? null : card.probePacketLossPercent,
      probeMissing ? '—' : formatPacketLoss(card.probePacketLossPercent),
      card.lossHistory,
      probeStale,
      thresholds?.packetLoss,
    );

  const diskReadCell: CellView = plainCell(
    Download,
    'diskRead',
    t('overviewPage.metricDiskRead'),
    metricsUsable ? card.metrics.diskReadBytesPerSecond : null,
    metricsUsable ? formatRate(card.metrics.diskReadBytesPerSecond) : '—',
    !metricsUsable,
  );

  const diskWriteCell: CellView = plainCell(
    UploadCloud,
    'diskWrite',
    t('overviewPage.metricDiskWrite'),
    metricsUsable ? card.metrics.diskWriteBytesPerSecond : null,
    metricsUsable ? formatRate(card.metrics.diskWriteBytesPerSecond) : '—',
    !metricsUsable,
  );

  const memoryCell: CellView = meterCell(
    Server,
    t('overviewPage.metricMemory'),
    memoryPct,
    `${formatBytes(card.metrics.memoryUsedBytes)} / ${formatBytes(card.metrics.memoryTotalBytes)}`,
  );

  const diskCell: CellView = meterCell(
    HardDrive,
    t('overviewPage.metricDisk'),
    diskPct,
    `${formatBytes(card.metrics.diskUsedBytes)} / ${formatBytes(card.metrics.diskTotalBytes)}`,
  );

  const networkDownCell: CellView = plainCell(
    Download,
    null,
    t('overviewPage.metricNetworkDown'),
    metricsUsable ? card.metrics.rxBytesPerSecond : null,
    metricsUsable ? formatRate(card.metrics.rxBytesPerSecond) : '—',
    !metricsUsable,
  );

  const networkUpCell: CellView = plainCell(
    UploadCloud,
    null,
    t('overviewPage.metricNetworkUp'),
    metricsUsable ? card.metrics.txBytesPerSecond : null,
    metricsUsable ? formatRate(card.metrics.txBytesPerSecond) : '—',
    !metricsUsable,
  );

  // Row order is fixed by SM-03: when a cell can't fit two columns inside the
  // card, rows fall back to one column keeping this exact sequence.
  const rowPairs: Array<[CellView, CellView]> = [
    [cpuCell, loadCell],
    [memoryCell, diskCell],
    [diskReadCell, diskWriteCell],
    [networkDownCell, networkUpCell],
    [latencyCell, lossCell],
  ];

  function openDetails() {
    const params = new URLSearchParams({ server: card.server.id });
    navigate({ pathname: '/servers', search: `?${params.toString()}` });
  }

  function openPackages() {
    const params = new URLSearchParams({ server: card.server.id, tab: 'packages' });
    navigate({ pathname: '/servers', search: `?${params.toString()}` });
  }

  function openImages() {
    const params = new URLSearchParams({ server: card.server.id, tab: 'resources', subtab: 'images' });
    navigate({ pathname: '/servers', search: `?${params.toString()}` });
  }

  return (
    <article className="ov-card" data-testid="server-card">
      <header className="ov-card__head">
        <div className="ov-card__identity">
          <span
            className={`ov-card__dot ov-card__dot--${card.statusTone}`}
            title={statusLabel}
            aria-hidden="true"
          />
          <span className="sr-only">{statusLabel}</span>
          <div className="ov-card__title-row">
            <h2 className="ov-card__name">{card.server.name}</h2>
            {card.server.isPanelHost ? (
              <Badge
                tone="info"
                icon={<Anchor size={12} aria-hidden="true" />}
                title={t('overviewPage.panelHostHint')}
                data-testid="panel-host-badge"
              >
                {t('overviewPage.panelHostShort')}
              </Badge>
            ) : null}
            {card.isProbeSource ? (
              <span className="ov-card__probe">{t('overviewPage.probeSourceBadge')}</span>
            ) : null}
          </div>
        </div>
        <div className="ov-card__actions">
          {card.server.traits?.['sys.reboot_required'] === 'true' ? (
            <button
              type="button"
              className="ov-card__update"
              title={t('overviewPage.rebootRequiredHint')}
              aria-label={t('overviewPage.rebootRequiredHint')}
              data-testid="reboot-required-badge"
              onClick={(event) => { event.stopPropagation(); openPackages(); }}
            >
              <Badge tone="warning" icon={<RotateCw size={12} aria-hidden="true" />}>
                {t('overviewPage.rebootRequiredShort')}
              </Badge>
            </button>
          ) : null}
          {card.packageUpdates ? (
            <button
              type="button"
              className="ov-card__update"
              title={t('overviewPage.packageUpdatesHint', { count: card.packageUpdates })}
              aria-label={t('overviewPage.packageUpdatesHint', { count: card.packageUpdates })}
              data-testid="package-updates-badge"
              onClick={(event) => { event.stopPropagation(); openPackages(); }}
            >
              <Badge tone="warning" icon={<Package size={12} aria-hidden="true" />}>
                {card.packageUpdates}
              </Badge>
            </button>
          ) : null}
          {card.imageUpdates ? (
            <button
              type="button"
              className="ov-card__update"
              title={t('overviewPage.imageUpdatesHint', { count: card.imageUpdates })}
              aria-label={t('overviewPage.imageUpdatesHint', { count: card.imageUpdates })}
              data-testid="image-updates-badge"
              onClick={(event) => { event.stopPropagation(); openImages(); }}
            >
              {/* Container image updates use the stack/layers icon so it can't be confused with package badges. */}
              <Badge tone="info" icon={<Layers size={12} aria-hidden="true" />}>
                {card.imageUpdates}
              </Badge>
            </button>
          ) : null}
          <IconButton
            label={t('common.details')}
            icon={<ChevronRight size={16} aria-hidden="true" />}
            size="sm"
            variant="ghost"
            data-testid="server-card-details"
            onClick={(event) => { event.stopPropagation(); openDetails(); }}
          />
        </div>
      </header>

      <div className="ov-card__rows">
        {rowPairs.map((pair, index) => (
          <div key={index} className="ov-card__row" data-testid="server-card-row">
            <MetricCell {...pair[0]} />
            <MetricCell {...pair[1]} />
          </div>
        ))}
      </div>
    </article>
  );
}

export default ServerCard;
