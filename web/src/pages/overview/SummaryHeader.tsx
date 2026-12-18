import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  History,
  Server as ServerIcon,
  XCircle,
} from '@/icons';
import { RatioRing, Skeleton } from '@/components/ui';
import { useI18n } from '@/i18n';
import type {
  ApplicationRatioView,
  ApplicationSummaryView,
  CapacityView,
  NodeSummaryView,
} from './model';
import {
  formatBytes,
  formatPercent,
  onlineRateTone,
  percentTone,
  applicationRatio,
} from './model';
import StatChip, { type StatChipTone } from './StatChip';

export interface SummaryHeaderProps {
  loading: boolean;
  nodeSummary: NodeSummaryView;
  applicationSummary: ApplicationSummaryView;
  capacity: CapacityView;
}

type RingTone = 'accent' | 'success' | 'warning' | 'danger';

function capacityTone(percent: number | null): RingTone {
  return percent === null ? 'accent' : percentTone(percent) ?? 'accent';
}

interface CapacityItem {
  key: string;
  label: string;
  percent: number | null;
  hint: string;
  tone: RingTone;
  labelText: string;
  showHintWhileLoading: boolean;
}

/**
 * Summary hero (SM-03): node status, application status and capacity overview
 * on the hero gradient with a subtle lighthouse motif. All values come from the
 * same model helpers the old page used; unknown values render as —, never 0.
 */
export function SummaryHeader({
  loading,
  nodeSummary,
  applicationSummary,
  capacity,
}: SummaryHeaderProps) {
  const { t } = useI18n();

  const onlinePercent = nodeSummary.total ? Math.round((nodeSummary.online / nodeSummary.total) * 100) : 0;
  const onlineRateLabel = t('overviewPage.onlineRateChart', { percent: `${onlinePercent}%` });
  const applicationRatioView: ApplicationRatioView = applicationRatio(applicationSummary);
  const applicationRatioLabel = t('overviewPage.applicationRatioChart', {
    enabled: applicationSummary.enabled,
    disabled: applicationSummary.disabled,
  });

  const memoryHint = capacity.memoryUsedBytes !== null && capacity.memoryTotalBytes !== null
    ? `${formatBytes(capacity.memoryUsedBytes)} / ${formatBytes(capacity.memoryTotalBytes)}`
    : t('overviewPage.metricsUnavailable');
  const diskHint = capacity.diskUsedBytes !== null && capacity.diskTotalBytes !== null
    ? `${formatBytes(capacity.diskUsedBytes)} / ${formatBytes(capacity.diskTotalBytes)}`
    : t('overviewPage.metricsUnavailable');

  const capacityItems: CapacityItem[] = [
    {
      key: 'cpu',
      label: t('overviewPage.metricCpu'),
      percent: capacity.cpuPercent,
      hint: '',
      tone: capacityTone(capacity.cpuPercent),
      labelText: '',
      showHintWhileLoading: false,
    },
    {
      key: 'memory',
      label: t('overviewPage.metricMemory'),
      percent: capacity.memoryPercent,
      hint: memoryHint,
      tone: capacityTone(capacity.memoryPercent),
      labelText: '',
      showHintWhileLoading: true,
    },
    {
      key: 'disk',
      label: t('overviewPage.metricDisk'),
      percent: capacity.diskPercent,
      hint: diskHint,
      tone: capacityTone(capacity.diskPercent),
      labelText: '',
      showHintWhileLoading: true,
    },
  ].map((item) => {
    const valueText = item.percent === null ? '—' : formatPercent(item.percent, 0);
    return { ...item, labelText: t('overviewPage.capacityStatLabel', { label: item.label, value: valueText }) };
  });

  const nodesFreshTone: StatChipTone = nodeSummary.total === 0
    ? 'neutral'
    : nodeSummary.fresh < nodeSummary.total ? 'warning' : 'success';
  const applicationsAvailable = applicationSummary.available;

  return (
    <section
      className="ov-hero"
      aria-label={t('overviewPage.heroLabel')}
      data-testid="overview-summary"
      aria-busy={loading || undefined}
    >
      <svg className="ov-hero__art" viewBox="0 0 560 260" aria-hidden="true" focusable="false">
        <g fill="none" stroke="currentColor" strokeLinecap="round">
          <path d="M404 96 L150 24 L150 150 Z" fill="currentColor" fillOpacity="0.07" stroke="none" />
          <path d="M404 96 L110 240" strokeOpacity="0.12" />
          <path d="M404 96 L250 0" strokeOpacity="0.1" />
        </g>
        <g fill="currentColor">
          <path d="M394 210 L401 120 L427 120 L434 210 Z" fillOpacity="0.16" />
          <path d="M397 160 L431 160 L432 170 L396 170 Z" fillOpacity="0.28" />
          <path d="M397 186 L433 186 L434 196 L396 196 Z" fillOpacity="0.28" />
          <rect x="397" y="108" width="34" height="14" rx="3" fillOpacity="0.35" />
          <path d="M405 108 L414 84 L423 108 Z" fillOpacity="0.38" />
          <rect x="408" y="88" width="12" height="20" rx="2" fillOpacity="0.75" />
          <rect x="389" y="120" width="50" height="5" rx="2.5" fillOpacity="0.4" />
          <rect x="411" y="134" width="6" height="10" rx="2" fillOpacity="0.55" />
          <rect x="411" y="178" width="6" height="10" rx="2" fillOpacity="0.55" />
        </g>
        <g fill="none" stroke="currentColor" strokeLinecap="round" strokeOpacity="0.28">
          <path d="M318 226 C348 214 372 232 404 218 C432 206 462 224 506 208" strokeWidth="2" />
          <path d="M280 244 C324 230 360 248 398 236 C440 222 478 240 536 222" strokeOpacity="0.16" />
          <circle cx="472" cy="58" r="26" strokeOpacity="0.18" />
          <circle cx="472" cy="58" r="40" strokeOpacity="0.08" />
        </g>
        <g fill="currentColor" fillOpacity="0.18">
          <ellipse cx="414" cy="222" rx="58" ry="7" />
          <ellipse cx="414" cy="230" rx="92" ry="5" fillOpacity="0.1" />
        </g>
      </svg>

      <div className="ov-hero__grid">
        <section className="ov-hero__group" data-testid="node-summary" aria-labelledby="ov-hero-nodes">
          <h2 id="ov-hero-nodes" className="ov-hero__heading">{t('overviewPage.nodeStatus')}</h2>
          <div className="ov-hero__body">
            <div className="ov-hero__ring">
              {loading ? (
                <Skeleton width={72} height={72} radius="50%" />
              ) : (
                <span className="ov-hero__graphic" data-testid="online-rate-ring">
                  <RatioRing
                    value={nodeSummary.total ? onlinePercent : null}
                    size={72}
                    strokeWidth={7}
                    tone={onlineRateTone(nodeSummary)}
                    label={onlineRateLabel}
                  />
                </span>
              )}
              <span className="ov-hero__caption">{t('overviewPage.onlineRate')}</span>
            </div>
            <div className="ov-hero__chips">
              <StatChip loading={loading} label={t('overviewPage.totalNodes')} value={nodeSummary.total} icon={ServerIcon} />
              <StatChip loading={loading} label={t('overviewPage.onlineNodes')} value={nodeSummary.online} tone="success" icon={CheckCircle2} />
              <StatChip
                loading={loading}
                label={t('overviewPage.offlineNodes')}
                value={nodeSummary.offline}
                tone={nodeSummary.offline ? 'danger' : 'neutral'}
                icon={XCircle}
              />
              <StatChip
                loading={loading}
                label={t('overviewPage.freshMetrics')}
                value={`${nodeSummary.fresh}/${nodeSummary.total}`}
                tone={nodesFreshTone}
                icon={History}
              />
            </div>
          </div>
        </section>

        <section className="ov-hero__group" data-testid="application-summary" aria-labelledby="ov-hero-apps">
          <h2 id="ov-hero-apps" className="ov-hero__heading">{t('overviewPage.applications')}</h2>
          <div className="ov-hero__body ov-hero__body--apps">
            <div className="ov-hero__stat">
              {loading ? (
                <Skeleton width={40} height={28} />
              ) : (
                <strong className="ov-hero__big u-tabular">
                  {applicationsAvailable ? applicationSummary.total ?? '—' : '—'}
                </strong>
              )}
              <span className="ov-hero__caption">{t('overviewPage.totalApplications')}</span>
            </div>
            <div className="ov-hero__chips">
              <StatChip
                loading={loading}
                label={t('applicationsPage.status.enabled')}
                value={applicationsAvailable ? applicationSummary.enabled : '—'}
                tone="success"
                icon={CheckCircle2}
              />
              <StatChip
                loading={loading}
                label={t('applicationsPage.status.deploying')}
                value={applicationsAvailable ? applicationSummary.deploying : '—'}
                tone="info"
                icon={Activity}
              />
              <StatChip
                loading={loading}
                label={t('applicationsPage.status.attention')}
                value={applicationsAvailable ? applicationSummary.attention : '—'}
                tone={applicationSummary.attention ? 'warning' : 'neutral'}
                icon={AlertTriangle}
              />
              <StatChip
                loading={loading}
                label={t('applicationsPage.status.disabled')}
                value={applicationsAvailable ? applicationSummary.disabled : '—'}
                icon={XCircle}
              />
            </div>
          </div>
          {loading ? (
            <Skeleton height={8} radius={4} className="ov-hero__ratio-skeleton" />
          ) : applicationsAvailable && applicationRatioView.enabledPercent !== null ? (
            <div
              className="ov-hero__ratio"
              role="img"
              aria-label={applicationRatioLabel}
              data-testid="application-ratio-bar"
            >
              <span
                className="ov-hero__ratio-fill"
                style={{ width: `${applicationRatioView.enabledPercent}%` }}
              />
            </div>
          ) : !applicationsAvailable ? (
            <p className="ov-hero__note">{t('overviewPage.applicationsUnavailable')}</p>
          ) : null}
        </section>

        <section className="ov-hero__group ov-hero__group--capacity" data-testid="capacity-summary" aria-labelledby="ov-hero-capacity">
          <h2 id="ov-hero-capacity" className="ov-hero__heading ov-hero__heading--inline">
            <span>{t('overviewPage.capacity')}</span>
            {loading ? (
              <Skeleton width={84} height={14} className="ov-hero__scope-skeleton" />
            ) : (
              <span className="ov-hero__scope">{t('overviewPage.capacityScope', { count: nodeSummary.online })}</span>
            )}
          </h2>
          <div className="ov-hero__capacity">
            {capacityItems.map((item) => (
              <div key={item.key} className="ov-hero__ring-item" data-testid={`capacity-${item.key}`}>
                {loading ? (
                  <Skeleton width={52} height={52} radius="50%" />
                ) : (
                  <RatioRing
                    value={item.percent}
                    size={52}
                    strokeWidth={5}
                    tone={item.tone}
                    label={item.labelText}
                  />
                )}
                <span className="ov-hero__caption">{item.label}</span>
                {loading && item.showHintWhileLoading ? (
                  <Skeleton width={68} height={12} />
                ) : item.hint ? (
                  <span className="ov-hero__hint">{item.hint}</span>
                ) : null}
              </div>
            ))}
          </div>
        </section>
      </div>
    </section>
  );
}

export default SummaryHeader;
