import {
  Activity,
  CalendarDays,
  History,
  KeyRound,
  Router,
  ServerCog,
  ShieldCheck,
  UnlockKeyhole,
  type LucideIcon,
} from '@/icons';
import type { ServerMetricsSeries } from '@/api/servers';
import { Badge, RatioRing, Skeleton } from '@/components/ui';
import { useI18n } from '@/i18n';
import type { ServerDto } from '@/types/servers';
import { cn } from '@/utils/cn';
import { formatDateTime } from '@/utils/datetime';
import { formatBytes, formatPercent } from '@/utils/metrics';
import ArchitectureMark from './ArchitectureMark';
import OsMark from './OsMark';
import { diskUsagePercent, diskUsageTone } from './metricsModel';
import {
  privilegeStatusKey,
  proxyErrorKey,
  proxyModeLabelKey,
  proxyTunnelDisplayName,
  reportDisconnectCount1h,
  reportStabilityGrade,
  reportStabilityStatusKey,
  reportStabilityTone,
  reportStreamStatusKey,
  reportStreamTone,
  serverProxyMode,
  serverSummaryStatusKey,
  serverSummaryTone,
} from './model';

export interface OverviewSummaryProps {
  server: ServerDto;
  metrics: ServerMetricsSeries | null;
  metricsLoading?: boolean;
}

type Tone = 'neutral' | 'success' | 'info' | 'warning' | 'danger';

interface SummaryTile {
  key: string;
  label: string;
  value: string;
  tone: Tone;
  hint?: string;
  hintWarning?: boolean;
  icon: LucideIcon;
}

const TONE_CLASS: Record<Tone, string> = {
  neutral: 'srv-tone--neutral',
  success: 'srv-tone--success',
  info: 'srv-tone--info',
  warning: 'srv-tone--warning',
  danger: 'srv-tone--danger',
};

const DISK_TONE_CLASS: Record<'success' | 'warning' | 'danger' | 'neutral', string> = {
  success: 'srv-tone--success',
  warning: 'srv-tone--warning',
  danger: 'srv-tone--danger',
  neutral: 'srv-tone--neutral',
};

/**
 * Server overview summary card (UI-SRV-002 / UI-SRV-020 / UI-SRV-028 / UI-SRV-029):
 * identity + OS/arch marks + combined status, four status tiles (stream,
 * stability, proxy, agent) and the current disk ring with used/free/total.
 * Deliberately does NOT repeat CPU / memory / disk I/O / network / latency
 * values — those live in the metrics dashboard and probe panel below.
 */
export function OverviewSummary({ server, metrics, metricsLoading = false }: OverviewSummaryProps) {
  const { t } = useI18n();

  const osName = server.os?.prettyName || t('common.notAvailable');
  const summaryTone = serverSummaryTone(server);
  const PrivilegeIcon = server.privilege?.privileged ? ShieldCheck : server.sudo?.passwordless ? KeyRound : UnlockKeyhole;
  const proxyMode = serverProxyMode(server);
  const proxyModeLabel = t(proxyModeLabelKey(server.proxyMode));
  const proxyDetail = proxyMode === 'ssh_tunnel'
    ? proxyTunnelDisplayName(server) || t('serversPage.proxy.tunnelUnknown')
    : proxyMode === 'socks5'
      ? server.socks5Address || t('common.notAvailable')
      : '';
  const proxyInvalid = Boolean(server.proxyInvalid);
  const reportDisconnectCount = reportDisconnectCount1h(server);
  const hasReportStability = Boolean(reportStabilityGrade(server));
  const agentVersion = server.traits?.['agent.version'] ?? '';

  const streamTone = reportStreamTone(server);
  const stabilityTone = reportStabilityTone(server);

  const tiles: SummaryTile[] = [
    {
      key: 'stream',
      label: t('serversPage.reportStream.label'),
      value: t(reportStreamStatusKey(server)),
      tone: streamTone,
      icon: Activity,
    },
    {
      key: 'stability',
      label: t('serversPage.reportStability.label'),
      value: t(reportStabilityStatusKey(server)),
      tone: stabilityTone,
      hint: hasReportStability && reportDisconnectCount != null
        ? t('serversPage.reportStability.disconnects1h', { count: reportDisconnectCount })
        : undefined,
      icon: History,
    },
    {
      key: 'proxy',
      label: t('serversPage.proxy.label'),
      value: proxyInvalid ? `${proxyModeLabel} · ${t(proxyErrorKey(server))}` : proxyModeLabel,
      tone: proxyInvalid ? 'warning' : 'neutral',
      hint: proxyInvalid ? undefined : proxyDetail || undefined,
      icon: Router,
    },
    {
      key: 'agent',
      label: t('serversPage.agent'),
      value: agentVersion || t('common.notAvailable'),
      tone: agentVersion ? 'neutral' : 'neutral',
      icon: ServerCog,
    },
  ];

  const diskPercent = diskUsagePercent(metrics);
  const diskPoint = metrics?.diskCurrent ?? null;
  const loadingDisk = metricsLoading && !metrics;
  const diskPercentText = diskPercent === null ? t('common.notAvailable') : formatPercent(diskPercent, 1);
  const diskChartValueText = diskPercent === null ? '—' : diskPercentText;
  const diskTone = diskUsageTone(diskPercent);
  const diskChartTone = diskTone === 'neutral' ? 'accent' : diskTone;
  const diskChartLabel = t('serversPage.diskUsageChart', { percent: diskChartValueText });
  const diskStats = diskPoint
    ? [
      { key: 'used', label: t('serversPage.diskUsed'), value: formatBytes(diskPoint.usedBytes) },
      { key: 'free', label: t('serversPage.diskFree'), value: formatBytes(Math.max(0, diskPoint.totalBytes - diskPoint.usedBytes)) },
      { key: 'total', label: t('serversPage.diskTotal'), value: formatBytes(diskPoint.totalBytes) },
    ]
    : [];
  const diskSampledText = diskPoint
    ? `${t('serversPage.diskSampledAt')} ${formatDateTime(diskPoint.time, t('common.never'))}`
    : t('serversPage.metrics.waitingSample');

  return (
    <section data-testid="server-overview-summary" className="srv-surface srv-overview-summary" aria-label={t('serversPage.tab.overview')}>
      <div className="srv-summary__identity">
        <div className="srv-summary__os">
          <OsMark os={server.os} size="lg" />
          <div className="srv-summary__os-text">
            <div className="srv-summary__badges">
              <h2 className="srv-summary__os-name" title={osName}>{osName}</h2>
              <Badge tone={summaryTone}>{t(serverSummaryStatusKey(server))}</Badge>
            </div>
            <div className="srv-summary__meta">
              <ArchitectureMark architecture={server.architecture} />
              <span className="srv-summary__meta-item">
                <PrivilegeIcon size={14} aria-hidden="true" />
                {t(privilegeStatusKey(server))}
              </span>
              <span className="srv-summary__meta-item">
                <CalendarDays size={14} aria-hidden="true" />
                {t('serversPage.lastChecked')}
                <strong>{formatDateTime(server.lastCheckedAt, t('common.never'))}</strong>
              </span>
              <span className="srv-summary__meta-item">
                <History size={14} aria-hidden="true" />
                {t('serversPage.updatedAt')}
                <strong>{formatDateTime(server.updatedAt, t('common.never'))}</strong>
              </span>
            </div>
          </div>
        </div>

        <dl className="srv-summary__tiles">
          {tiles.map((tile) => {
            const Icon = tile.icon;
            return (
              <div key={tile.key} className="srv-summary__tile" data-tile={tile.key}>
                <span className="srv-summary__tile-icon" aria-hidden="true"><Icon size={14} /></span>
                <div className="srv-summary__tile-body">
                  <dt className="srv-summary__tile-label">{tile.label}</dt>
                  <dd className={cn('srv-summary__tile-value', TONE_CLASS[tile.tone])} title={tile.value}>{tile.value}</dd>
                  {tile.hint ? (
                    <span className={cn('srv-summary__tile-hint', tile.hintWarning && 'srv-summary__tile-hint--warning')}>
                      {tile.hint}
                    </span>
                  ) : null}
                </div>
              </div>
            );
          })}
        </dl>
      </div>

      <div className="srv-summary__disk">
        <div className="srv-summary__disk-ring">
          <RatioRing
            value={loadingDisk ? null : diskPercent}
            size={104}
            strokeWidth={9}
            tone={diskChartTone}
            label={diskChartLabel}
          />
        </div>
        <div className="srv-summary__disk-info">
          <div className="srv-summary__disk-head">
            <span className="srv-summary__disk-title">{t('serversPage.disk')}</span>
            {loadingDisk ? (
              <Skeleton width={88} height={14} />
            ) : (
              <strong className={cn('u-tabular', DISK_TONE_CLASS[diskTone])}>{diskPercentText}</strong>
            )}
          </div>
          {loadingDisk ? (
            <dl className="srv-summary__disk-stats">
              {[t('serversPage.diskUsed'), t('serversPage.diskFree'), t('serversPage.diskTotal')].map((label) => (
                <div key={label} className="srv-summary__disk-stat">
                  <dt className="srv-summary__disk-stat-label">{label}</dt>
                  <dd className="srv-summary__disk-stat-value"><Skeleton width={72} height={18} /></dd>
                </div>
              ))}
            </dl>
          ) : diskStats.length ? (
            <dl className="srv-summary__disk-stats">
              {diskStats.map((stat) => (
                <div key={stat.key} className="srv-summary__disk-stat">
                  <dt className="srv-summary__disk-stat-label">{stat.label}</dt>
                  <dd className="srv-summary__disk-stat-value u-tabular" title={stat.value}>{stat.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {loadingDisk ? (
            <Skeleton width={180} height={14} />
          ) : (
            <span className="srv-summary__disk-sampled">{diskSampledText}</span>
          )}
        </div>
      </div>
    </section>
  );
}

export default OverviewSummary;
