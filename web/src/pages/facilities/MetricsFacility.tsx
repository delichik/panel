import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { RefreshCw, Save } from '@/icons';
import {
  Button,
  EmptyState,
  FormField,
  Input,
  SegmentedControl,
  Select,
  Skeleton,
  Tabs,
  useToast,
} from '@/components/ui';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import { serversApi, type ServerMetricsSeries } from '@/api/servers';
import { metricsFacilityApi } from '@/api/metricsFacility';
import type { MetricsCleanupSchedule, MetricsFacilityConfig, MetricsFacilityMode } from '@/types/metricsFacility';
import type { ServerDto } from '@/types/servers';
import { formatBytes, formatPercent } from '@/utils/metrics';
import { MetricChart } from '@/pages/servers/MetricChart';
import { FacilityLayout } from './FacilityLayout';
import { MultiServerPicker, SectionCard, errorText } from './shared';

type Range = '1h' | '6h' | '1d' | '7d';
type AutoRefresh = 'off' | '10m' | '30m' | '1h';

interface MetricsDraft {
  mode: MetricsFacilityMode;
  serverIds: string[];
  retentionDays: string;
  collectionIntervalSeconds: string;
  cleanupSchedule: MetricsCleanupSchedule;
}

type MetricsErrors = Partial<Record<'serverIds' | 'retentionDays' | 'collectionIntervalSeconds', string>>;

function draftFromConfig(config: MetricsFacilityConfig): MetricsDraft {
  return {
    mode: config.mode === 'selected' ? 'selected' : 'all',
    serverIds: config.serverIds ?? [],
    retentionDays: String(config.retentionDays ?? 7),
    collectionIntervalSeconds: String(config.collectionIntervalSeconds ?? 60),
    cleanupSchedule: config.cleanupSchedule ?? 'daily',
  };
}

function parseWhole(value: string): number | null {
  return /^\d+$/.test(value.trim()) ? Number(value.trim()) : null;
}

const AUTO_REFRESH_MS: Record<AutoRefresh, number> = { off: 0, '10m': 600_000, '30m': 1_800_000, '1h': 3_600_000 };

function formatWhen(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function MetricsFacility({ configure }: { configure: boolean }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const toast = useToast();
  const permissions = useSessionStore((state) => state.permissions);
  const canManage = permissions.includes('facilities.manage');
  const canView = canManage || permissions.includes('facilities.view');

  const [config, setConfig] = useState<MetricsFacilityConfig | null>(null);
  const [servers, setServers] = useState<ServerDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [draft, setDraft] = useState<MetricsDraft | null>(null);
  const [errors, setErrors] = useState<MetricsErrors>({});
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [nextConfig, nextServers] = await Promise.all([metricsFacilityApi.config(), serversApi.list({})]);
      if (!mounted.current) return;
      setConfig(nextConfig);
      setDraft(draftFromConfig(nextConfig));
      setServers(Array.isArray(nextServers) ? nextServers : []);
    } catch (err) {
      if (mounted.current) setLoadError(errorText(err, t));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (canView) void load();
    else setLoading(false);
  }, [canView, load]);

  // Chart state
  const [chartServerId, setChartServerId] = useState('');
  const [range, setRange] = useState<Range>('1h');
  const [autoRefresh, setAutoRefresh] = useState<AutoRefresh>('off');
  const [metrics, setMetrics] = useState<ServerMetricsSeries | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [metricsError, setMetricsError] = useState('');
  const metricsSeq = useRef(0);

  useEffect(() => {
    if (chartServerId || servers.length === 0) return;
    const preferred = config?.mode === 'selected' && config.serverIds?.length ? config.serverIds[0] : servers[0].id;
    const exists = servers.some((server) => server.id === preferred);
    setChartServerId(exists ? preferred : servers[0].id);
  }, [servers, config, chartServerId]);

  const loadMetrics = useCallback(async () => {
    if (!chartServerId) return;
    const seq = ++metricsSeq.current;
    setMetricsLoading(true);
    setMetricsError('');
    try {
      const next = await serversApi.metrics(chartServerId, range);
      if (seq === metricsSeq.current && mounted.current) setMetrics(next);
    } catch (err) {
      if (seq === metricsSeq.current && mounted.current) {
        setMetrics(null);
        setMetricsError(errorText(err, t));
      }
    } finally {
      if (seq === metricsSeq.current && mounted.current) setMetricsLoading(false);
    }
  }, [chartServerId, range, t]);

  useEffect(() => {
    if (configure || !canView) return;
    void loadMetrics();
  }, [configure, canView, loadMetrics]);

  useEffect(() => {
    if (configure || autoRefresh === 'off') return;
    const timer = window.setInterval(() => void loadMetrics(), AUTO_REFRESH_MS[autoRefresh]);
    return () => window.clearInterval(timer);
  }, [configure, autoRefresh, loadMetrics]);

  const setTab = (tab: string) => {
    navigate(tab === 'configure' ? '/applications/facility-apps/metrics/config' : '/applications/facility-apps/metrics');
  };

  const update = <K extends keyof MetricsDraft>(key: K, value: MetricsDraft[K]) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
    setFormError('');
  };

  const validate = (value: MetricsDraft): MetricsErrors => {
    const next: MetricsErrors = {};
    if (value.mode === 'selected' && value.serverIds.length === 0) next.serverIds = t('facilitiesPage.metrics.validation.serversRequired');
    const retention = parseWhole(value.retentionDays);
    if (retention === null || retention < 1 || retention > 3650) next.retentionDays = t('facilitiesPage.metrics.validation.retention');
    const interval = parseWhole(value.collectionIntervalSeconds);
    if (interval === null || interval < 1 || interval > 86400) next.collectionIntervalSeconds = t('facilitiesPage.metrics.validation.interval');
    return next;
  };

  const save = async () => {
    if (!draft) return;
    const nextErrors = validate(draft);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      setFormError(t('facilitiesPage.validation.fixErrors'));
      const firstKey = Object.keys(nextErrors)[0];
      document.getElementById(`metrics-${firstKey}`)?.focus();
      return;
    }
    setSaving(true);
    setFormError('');
    try {
      const saved = await metricsFacilityApi.saveConfig({
        mode: draft.mode,
        serverIds: draft.mode === 'selected' ? draft.serverIds : [],
        retentionDays: Number(draft.retentionDays),
        collectionIntervalSeconds: Number(draft.collectionIntervalSeconds),
        cleanupSchedule: draft.cleanupSchedule,
        thresholds: config?.thresholds ?? {},
      });
      setConfig(saved);
      setDraft(draftFromConfig(saved));
      toast.success(t('facilitiesPage.metrics.saved'));
    } catch (err) {
      setFormError(errorText(err, t));
    } finally {
      setSaving(false);
    }
  };

  const cpuSeries = useMemo(
    () => [{ id: 'cpu', name: t('facilitiesPage.metrics.cpu'), points: (metrics?.cpu ?? []).map((point) => ({ time: point.time, value: point.usagePercent })) }],
    [metrics, t],
  );
  const memorySeries = useMemo(
    () => [
      {
        id: 'memory',
        name: t('facilitiesPage.metrics.memory'),
        points: (metrics?.memory ?? []).map((point) => ({
          time: point.time,
          value: point.totalBytes > 0 ? (point.usedBytes / point.totalBytes) * 100 : null,
        })),
      },
    ],
    [metrics, t],
  );
  const networkSeries = useMemo(
    () => [
      { id: 'rx', name: t('facilitiesPage.metrics.rx'), points: (metrics?.network ?? []).map((point) => ({ time: point.time, value: point.rxBytesPerSecond })) },
      { id: 'tx', name: t('facilitiesPage.metrics.tx'), points: (metrics?.network ?? []).map((point) => ({ time: point.time, value: point.txBytesPerSecond })) },
    ],
    [metrics, t],
  );
  const diskSeries = useMemo(
    () => [
      { id: 'read', name: t('facilitiesPage.metrics.read'), points: (metrics?.diskIo ?? []).map((point) => ({ time: point.time, value: point.readBytesPerSecond })) },
      { id: 'write', name: t('facilitiesPage.metrics.write'), points: (metrics?.diskIo ?? []).map((point) => ({ time: point.time, value: point.writeBytesPerSecond })) },
    ],
    [metrics, t],
  );

  const hasAnySamples =
    (metrics?.cpu?.length ?? 0) + (metrics?.memory?.length ?? 0) + (metrics?.network?.length ?? 0) + (metrics?.diskIo?.length ?? 0) > 0;
  const chartServer = servers.find((server) => server.id === chartServerId);
  const latest = metrics?.latest;

  const title = t('facilitiesPage.kind.metrics.title');
  const description = t('facilitiesPage.kind.metrics.description');

  if (!canView) {
    return (
      <FacilityLayout title={title} description={description}>
        <EmptyState title={t('facilitiesPage.permissionDenied.title')} description={t('facilitiesPage.permissionDenied.view')} />
      </FacilityLayout>
    );
  }

  const headerActions = (
    <div className="fac-actions">
      <Button
        size="sm"
        variant="secondary"
        icon={<RefreshCw aria-hidden="true" />}
        loading={configure ? loading : metricsLoading}
        onClick={() => void (configure ? load() : loadMetrics())}
      >
        {t('facilitiesPage.common.refresh')}
      </Button>
      {configure ? (
        <Button size="sm" variant="primary" icon={<Save aria-hidden="true" />} loading={saving} disabled={!canManage || !draft} onClick={() => void save()}>
          {t('facilitiesPage.metrics.save')}
        </Button>
      ) : null}
    </div>
  );

  return (
    <FacilityLayout title={title} description={description} actions={headerActions} fill>
      <Tabs
        ariaLabel={t('facilitiesPage.tabs.label')}
        value={configure ? 'configure' : 'overview'}
        onChange={setTab}
        tabs={[
          { value: 'overview', label: t('facilitiesPage.tabs.overview') },
          { value: 'configure', label: t('facilitiesPage.tabs.configure') },
        ]}
      />
      {loading ? (
        <div className="fac-stack" aria-busy="true">
          <Skeleton className="fac-skeleton" />
          <Skeleton className="fac-skeleton fac-skeleton--tall" />
        </div>
      ) : loadError ? (
        <EmptyState
          title={t('facilitiesPage.metrics.loadFailed')}
          description={loadError}
          action={
            <Button size="sm" icon={<RefreshCw aria-hidden="true" />} onClick={() => void load()}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : configure ? (
        <div className="fac-scroll">
          {!canManage ? <p className="fac-readonly">{t('facilitiesPage.permissionDenied.manage')}</p> : null}
          {formError ? (
            <div className="fac-form-error" role="alert">
              {formError}
            </div>
          ) : null}
          <SectionCard title={t('facilitiesPage.metrics.scopeTitle')} description={t('facilitiesPage.metrics.scopeHint')}>
            <div className="fac-form-grid">
              <FormField label={t('facilitiesPage.metrics.mode')} hint={t('facilitiesPage.metrics.modeHint')}>
                <SegmentedControl
                  ariaLabel={t('facilitiesPage.metrics.mode')}
                  value={draft?.mode ?? 'all'}
                  onChange={(value) => update('mode', value as MetricsFacilityMode)}
                  options={[
                    { value: 'all', label: t('facilitiesPage.metrics.modeAll'), disabled: !canManage },
                    { value: 'selected', label: t('facilitiesPage.metrics.modeSelected'), disabled: !canManage },
                  ]}
                />
              </FormField>
              {draft?.mode === 'selected' ? (
                <FormField
                  label={t('facilitiesPage.metrics.servers')}
                  hint={t('facilitiesPage.metrics.serversHint')}
                  error={errors.serverIds}
                  htmlFor="metrics-serverIds"
                  required
                >
                  <MultiServerPicker
                    label={t('facilitiesPage.metrics.servers')}
                    servers={servers}
                    selected={draft.serverIds}
                    onChange={(next) => update('serverIds', next)}
                    disabled={!canManage}
                    emptyHint={t('facilitiesPage.serverPicker.empty')}
                  />
                </FormField>
              ) : null}
            </div>
          </SectionCard>
          <SectionCard title={t('facilitiesPage.metrics.timingTitle')} description={t('facilitiesPage.metrics.timingHint')}>
            <div className="fac-form-grid fac-form-grid--three">
              <FormField
                label={t('facilitiesPage.metrics.retentionDays')}
                hint={t('facilitiesPage.metrics.retentionHint')}
                error={errors.retentionDays}
                htmlFor="metrics-retentionDays"
                required
              >
                <Input
                  id="metrics-retentionDays"
                  type="number"
                  min={1}
                  max={3650}
                  step={1}
                  value={draft?.retentionDays ?? ''}
                  invalid={Boolean(errors.retentionDays)}
                  disabled={!canManage}
                  onChange={(event) => update('retentionDays', event.target.value)}
                  suffix={t('facilitiesPage.metrics.daysUnit')}
                />
              </FormField>
              <FormField
                label={t('facilitiesPage.metrics.intervalSeconds')}
                hint={t('facilitiesPage.metrics.intervalHint')}
                error={errors.collectionIntervalSeconds}
                htmlFor="metrics-collectionIntervalSeconds"
                required
              >
                <Input
                  id="metrics-collectionIntervalSeconds"
                  type="number"
                  min={1}
                  max={86400}
                  step={1}
                  value={draft?.collectionIntervalSeconds ?? ''}
                  invalid={Boolean(errors.collectionIntervalSeconds)}
                  disabled={!canManage}
                  onChange={(event) => update('collectionIntervalSeconds', event.target.value)}
                  suffix={t('facilitiesPage.metrics.secondsUnit')}
                />
              </FormField>
              <FormField label={t('facilitiesPage.metrics.cleanupSchedule')} hint={t('facilitiesPage.metrics.cleanupHint')} htmlFor="metrics-cleanupSchedule">
                <Select
                  id="metrics-cleanupSchedule"
                  value={draft?.cleanupSchedule ?? 'daily'}
                  disabled={!canManage}
                  onChange={(event) => update('cleanupSchedule', event.target.value as MetricsCleanupSchedule)}
                  options={[
                    { value: 'hourly', label: t('facilitiesPage.metrics.cleanupHourly') },
                    { value: 'daily', label: t('facilitiesPage.metrics.cleanupDaily') },
                    { value: 'weekly', label: t('facilitiesPage.metrics.cleanupWeekly') },
                  ]}
                />
              </FormField>
            </div>
          </SectionCard>
        </div>
      ) : (
        <div className="fac-scroll">
          <div className="fac-summary-strip" aria-label={t('facilitiesPage.metrics.summaryLabel')}>
            <div className="fac-summary">
              <span className="fac-summary__label">{t('facilitiesPage.metrics.mode')}</span>
              <span className="fac-summary__value">
                {config
                  ? config.mode === 'all'
                    ? t('facilitiesPage.metrics.modeAll')
                    : t('facilitiesPage.metrics.modeSelectedCount', { count: config.serverIds?.length ?? 0 })
                  : '—'}
              </span>
            </div>
            <div className="fac-summary">
              <span className="fac-summary__label">{t('facilitiesPage.metrics.intervalSeconds')}</span>
              <span className="fac-summary__value">
                {config ? t('facilitiesPage.metrics.secondsValue', { count: config.collectionIntervalSeconds }) : '—'}
              </span>
            </div>
            <div className="fac-summary">
              <span className="fac-summary__label">{t('facilitiesPage.metrics.retentionDays')}</span>
              <span className="fac-summary__value">
                {config ? t('facilitiesPage.metrics.daysValue', { count: config.retentionDays }) : '—'}
              </span>
            </div>
            <div className="fac-summary">
              <span className="fac-summary__label">{t('facilitiesPage.metrics.cleanupSchedule')}</span>
              <span className="fac-summary__value">
                {config
                  ? config.cleanupSchedule === 'hourly'
                    ? t('facilitiesPage.metrics.cleanupHourly')
                    : config.cleanupSchedule === 'weekly'
                      ? t('facilitiesPage.metrics.cleanupWeekly')
                      : t('facilitiesPage.metrics.cleanupDaily')
                  : '—'}
              </span>
            </div>
            <div className="fac-summary">
              <span className="fac-summary__label">{t('facilitiesPage.metrics.updatedAt')}</span>
              <span className="fac-summary__value">{formatWhen(config?.updatedAt)}</span>
            </div>
          </div>

          <SectionCard title={t('facilitiesPage.metrics.chartsTitle')} description={t('facilitiesPage.metrics.chartsHint')}>
            <div className="fac-chart-controls">
              <FormField label={t('facilitiesPage.metrics.server')} htmlFor="metrics-chart-server">
                <Select
                  id="metrics-chart-server"
                  value={chartServerId}
                  onChange={(event) => setChartServerId(event.target.value)}
                  options={servers.map((server) => ({ value: server.id, label: `${server.name} · ${server.host}` }))}
                  placeholder={t('facilitiesPage.metrics.noServer')}
                  disabled={servers.length === 0}
                />
              </FormField>
              <FormField label={t('facilitiesPage.metrics.range')}>
                <SegmentedControl
                  ariaLabel={t('facilitiesPage.metrics.range')}
                  value={range}
                  onChange={(value) => setRange(value as Range)}
                  options={[
                    { value: '1h', label: t('facilitiesPage.metrics.range1h') },
                    { value: '6h', label: t('facilitiesPage.metrics.range6h') },
                    { value: '1d', label: t('facilitiesPage.metrics.range1d') },
                    { value: '7d', label: t('facilitiesPage.metrics.range7d') },
                  ]}
                />
              </FormField>
              <FormField label={t('facilitiesPage.metrics.autoRefresh')} htmlFor="metrics-chart-autorefresh">
                <Select
                  id="metrics-chart-autorefresh"
                  value={autoRefresh}
                  onChange={(event) => setAutoRefresh(event.target.value as AutoRefresh)}
                  options={[
                    { value: 'off', label: t('facilitiesPage.metrics.autoRefreshOff') },
                    { value: '10m', label: t('facilitiesPage.metrics.autoRefresh10m') },
                    { value: '30m', label: t('facilitiesPage.metrics.autoRefresh30m') },
                    { value: '1h', label: t('facilitiesPage.metrics.autoRefresh1h') },
                  ]}
                />
              </FormField>
            </div>
            {latest && chartServer ? (
              <dl className="fac-latest-strip">
                <div className="fac-latest">
                  <dt>{t('facilitiesPage.metrics.latestCpu')}</dt>
                  <dd className="fac-mono">{formatPercent(latest.cpuUsagePercent)}</dd>
                </div>
                <div className="fac-latest">
                  <dt>{t('facilitiesPage.metrics.latestMemory')}</dt>
                  <dd className="fac-mono">
                    {formatBytes(latest.memoryUsedBytes)} / {formatBytes(latest.memoryTotalBytes)}
                  </dd>
                </div>
                <div className="fac-latest">
                  <dt>{t('facilitiesPage.metrics.latestDisk')}</dt>
                  <dd className="fac-mono">
                    {latest.diskTotalBytes > 0 ? `${formatBytes(latest.diskUsedBytes)} / ${formatBytes(latest.diskTotalBytes)}` : '—'}
                  </dd>
                </div>
                <div className="fac-latest">
                  <dt>{t('facilitiesPage.metrics.latestSample')}</dt>
                  <dd className="fac-mono">{formatWhen(latest.time)}</dd>
                </div>
              </dl>
            ) : null}
            {servers.length === 0 ? (
              <EmptyState title={t('facilitiesPage.metrics.noServer')} description={t('facilitiesPage.metrics.noServersHint')} />
            ) : metricsError ? (
              <div className="fac-inline-error" role="alert">
                <span>{t('facilitiesPage.metrics.chartLoadFailed')}</span>
                <span className="fac-muted">{metricsError}</span>
                <Button size="sm" variant="secondary" onClick={() => void loadMetrics()}>
                  {t('common.retry')}
                </Button>
              </div>
            ) : metricsLoading && !metrics ? (
              <div className="fac-stack" aria-busy="true">
                <Skeleton className="fac-skeleton fac-skeleton--chart" />
                <Skeleton className="fac-skeleton fac-skeleton--chart" />
              </div>
            ) : !metrics || !hasAnySamples ? (
              <EmptyState title={t('facilitiesPage.metrics.chartEmpty')} description={t('facilitiesPage.metrics.chartEmptyHint')} />
            ) : (
              <div className="fac-chart-grid" aria-busy={metricsLoading}>
                <div className="fac-chart">
                  <h3 className="fac-chart__title">{t('facilitiesPage.metrics.chartCpu')}</h3>
                  <MetricChart
                    series={cpuSeries}
                    valueKind="percent"
                    label={t('facilitiesPage.metrics.chartCpu')}
                    threshold={
                      config?.thresholds?.cpuUsagePercent
                        ? { value: config.thresholds.cpuUsagePercent, label: t('facilitiesPage.metrics.chartCpu') }
                        : undefined
                    }
                  />
                </div>
                <div className="fac-chart">
                  <h3 className="fac-chart__title">{t('facilitiesPage.metrics.chartMemory')}</h3>
                  <MetricChart
                    series={memorySeries}
                    valueKind="percent"
                    label={t('facilitiesPage.metrics.chartMemory')}
                    threshold={
                      config?.thresholds?.memoryUsagePercent
                        ? { value: config.thresholds.memoryUsagePercent, label: t('facilitiesPage.metrics.chartMemory') }
                        : undefined
                    }
                  />
                </div>
                <div className="fac-chart">
                  <h3 className="fac-chart__title">{t('facilitiesPage.metrics.chartNetwork')}</h3>
                  <MetricChart series={networkSeries} valueKind="bytes" label={t('facilitiesPage.metrics.chartNetwork')} />
                </div>
                <div className="fac-chart">
                  <h3 className="fac-chart__title">{t('facilitiesPage.metrics.chartDiskIo')}</h3>
                  <MetricChart series={diskSeries} valueKind="bytes" label={t('facilitiesPage.metrics.chartDiskIo')} />
                </div>
              </div>
            )}
          </SectionCard>
        </div>
      )}
    </FacilityLayout>
  );
}

export default MetricsFacility;
