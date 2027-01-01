import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatDateTime } from '@/utils/datetime';
import { useNavigate } from 'react-router-dom';
import { RefreshCw, Save } from '@/icons';
import {
  Badge,
  Button,
  EmptyState,
  FormField,
  InfoBar,
  Input,
  Select,
  Skeleton,
  Tabs,
  useToast,
} from '@/components/ui';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import { serversApi } from '@/api/servers';
import { networkProbeFacilityApi } from '@/api/networkProbe';
import type {
  NetworkProbeConfig,
  NetworkProbeMode,
  NetworkProbeTargetMatrix,
} from '@/types/networkProbe';
import type { ServerDto } from '@/types/servers';
import { MetricChart } from '@/pages/servers/MetricChart';
import { useAutoRefresh } from '@/pages/overview/useAutoRefresh';
import {
  formatLatency,
  formatPercent,
  seriesStats,
  type MetricSeriesData,
  type MetricThreshold,
} from '@/utils/metrics';
import {
  probeAggregateOutcomeTone,
  probeHistorySeries,
  probeTargetOutcome,
} from '@/utils/networkProbe';
import { FacilityLayout } from './FacilityLayout';
import { MultiServerPicker, SectionCard, errorText } from './shared';
import { useUnsavedGuard } from './unsavedGuard';

interface ProbeDraft {
  mode: NetworkProbeMode;
  serverIds: string[];
  intervalMinutes: string;
  pingCount: string;
  pingTimeoutSeconds: string;
  latencyThreshold: string;
  packetLossThreshold: string;
}

type ProbeErrors = Partial<Record<'serverIds' | 'intervalMinutes' | 'pingCount' | 'pingTimeoutSeconds' | 'latencyThreshold' | 'packetLossThreshold', string>>;

function draftFromConfig(config: NetworkProbeConfig): ProbeDraft {
  return {
    mode: config.mode === 'selected' ? 'selected' : 'all',
    serverIds: config.serverIds ?? [],
    intervalMinutes: String(Math.max(1, Math.round((config.intervalSeconds || 60) / 60))),
    pingCount: String(config.pingCount ?? 3),
    pingTimeoutSeconds: String(config.pingTimeoutSeconds ?? 2),
    latencyThreshold: config.thresholds?.latencyMs !== undefined ? String(config.thresholds.latencyMs) : '',
    packetLossThreshold: config.thresholds?.packetLossPercent !== undefined ? String(config.thresholds.packetLossPercent) : '',
  };
}

function parseWhole(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  return Number(trimmed);
}

function validDraft(draft: ProbeDraft, t: (key: string, params?: Record<string, string | number>) => string): ProbeErrors {
  const errors: ProbeErrors = {};
  if (draft.mode === 'selected' && draft.serverIds.length === 0) errors.serverIds = t('facilitiesPage.networkProbe.validation.serversRequired');
  const interval = parseWhole(draft.intervalMinutes);
  if (interval === null || interval < 1 || interval > 60) errors.intervalMinutes = t('facilitiesPage.networkProbe.validation.interval');
  const pingCount = parseWhole(draft.pingCount);
  if (pingCount === null || pingCount < 1 || pingCount > 10) errors.pingCount = t('facilitiesPage.networkProbe.validation.pingCount');
  const timeout = parseWhole(draft.pingTimeoutSeconds);
  if (timeout === null || timeout < 1 || timeout > 10) errors.pingTimeoutSeconds = t('facilitiesPage.networkProbe.validation.pingTimeout');
  if (draft.latencyThreshold.trim() !== '') {
    const value = Number(draft.latencyThreshold);
    if (!Number.isFinite(value) || value <= 0) errors.latencyThreshold = t('facilitiesPage.networkProbe.validation.latencyThreshold');
  }
  if (draft.packetLossThreshold.trim() !== '') {
    const value = Number(draft.packetLossThreshold);
    if (!Number.isFinite(value) || value <= 0 || value > 100) errors.packetLossThreshold = t('facilitiesPage.networkProbe.validation.packetLossThreshold');
  }
  return errors;
}

const OUTCOME_KEY = {
  ok: 'facilitiesPage.networkProbe.outcome.ok',
  degraded: 'facilitiesPage.networkProbe.outcome.degraded',
  stale: 'facilitiesPage.networkProbe.outcome.stale',
  noData: 'facilitiesPage.networkProbe.outcome.noData',
} as const;

function formatWhen(value: string | null | undefined): string {
  return formatDateTime(value, '—');
}

interface ProbeChartStats {
  average: number | null;
  minimum: number | null;
  maximum: number | null;
}

function hasAnyPoint(series: MetricSeriesData): boolean {
  return series.points.some((point) => typeof point.value === 'number' && Number.isFinite(point.value));
}

function chartStats(series: MetricSeriesData): ProbeChartStats {
  const base = seriesStats(series.points.map((point) => point.value));
  const mins = series.band?.min.map((point) => point.value) ?? [];
  const maxs = series.band?.max.map((point) => point.value) ?? [];
  const hasMin = mins.some((value) => typeof value === 'number' && Number.isFinite(value));
  const hasMax = maxs.some((value) => typeof value === 'number' && Number.isFinite(value));
  return {
    average: base.average,
    minimum: hasMin ? seriesStats(mins).minimum : base.minimum,
    maximum: hasMax ? seriesStats(maxs).peak : base.peak,
  };
}

/** One 24h history chart inside a server card: average line + min–max band + stats, or an empty placeholder. */
function ProbeChartBlock({
  title,
  series,
  valueKind,
  threshold,
  emptyText,
}: {
  title: string;
  series: MetricSeriesData;
  valueKind: 'latency' | 'percent';
  threshold?: MetricThreshold;
  emptyText: string;
}) {
  const { t } = useI18n();
  const hasData = hasAnyPoint(series);
  const stats = chartStats(series);
  const bandLabels = useMemo(() => ({
    average: t('serversPage.metrics.average'),
    minimum: t('serversPage.metrics.minimum'),
    maximum: t('serversPage.metrics.maximum'),
  }), [t]);
  const renderValue = (value: number | null) => (valueKind === 'latency' ? formatLatency(value) : formatPercent(value, 1));
  return (
    <div className="fac-chart">
      <h4 className="fac-chart__title">{title}</h4>
      {hasData ? (
        <>
          <MetricChart
            series={[series]}
            valueKind={valueKind}
            label={t('serversPage.metrics.chartAria', { title })}
            threshold={threshold}
            bandLabels={bandLabels}
          />
          <div className="fac-chart-stats">
            <span>{t('serversPage.metrics.average')} <strong className="u-tabular">{renderValue(stats.average)}</strong></span>
            <span>{t('serversPage.metrics.minimum')} <strong className="u-tabular">{renderValue(stats.minimum)}</strong></span>
            <span>{t('serversPage.metrics.maximum')} <strong className="u-tabular">{renderValue(stats.maximum)}</strong></span>
          </div>
        </>
      ) : (
        <div className="fac-chart-empty" role="status">{emptyText}</div>
      )}
    </div>
  );
}

export function NetworkProbeFacility({ configure }: { configure: boolean }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const toast = useToast();
  const permissions = useSessionStore((state) => state.permissions);
  const canManage = permissions.includes('facilities.manage');
  const canView = canManage || permissions.includes('facilities.view');

  const [config, setConfig] = useState<NetworkProbeConfig | null>(null);
  const [matrix, setMatrix] = useState<NetworkProbeTargetMatrix | null>(null);
  const [servers, setServers] = useState<ServerDto[]>([]);
  const [loadError, setLoadError] = useState('');
  const [resultsError, setResultsError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [resultsRefreshing, setResultsRefreshing] = useState(false);
  const [draft, setDraft] = useState<ProbeDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const mounted = useRef(true);
  const loadSeq = useRef(0);
  const resultsSeq = useRef(0);
  const configRef = useRef<NetworkProbeConfig | null>(null);
  configRef.current = config;
  const draftRef = useRef<ProbeDraft | null>(null);
  draftRef.current = draft;
  const dirtyRef = useRef(false);
  const { start: startAutoRefresh, stop: stopAutoRefresh } = useAutoRefresh();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async (mode: 'initial' | 'refresh' = 'initial') => {
    if (mode === 'initial') setLoading(true);
    else setRefreshing(true);
    const loadRequest = ++loadSeq.current;
    const resultsRequest = ++resultsSeq.current;
    const [configResult, serversResult, resultsResult] = await Promise.allSettled([
      networkProbeFacilityApi.config(),
      serversApi.list({}),
      networkProbeFacilityApi.targets(),
    ]);
    if (!mounted.current) return;
    if (loadRequest === loadSeq.current) {
      if (configResult.status === 'fulfilled' && serversResult.status === 'fulfilled') {
        const nextConfig = configResult.value;
        setConfig(nextConfig);
        // A refresh must never overwrite an unsaved draft (FAC F-01).
        if (!dirtyRef.current || !draftRef.current) setDraft(draftFromConfig(nextConfig));
        setServers(Array.isArray(serversResult.value) ? serversResult.value : []);
        setLoadError('');
      } else {
        const reason = configResult.status === 'rejected'
          ? configResult.reason
          : serversResult.status === 'rejected'
            ? serversResult.reason
            : null;
        // Keep the last loaded config/draft on refresh failure; only a first load without data becomes a page error.
        setLoadError(errorText(reason, t));
      }
      setLoading(false);
      setRefreshing(false);
    }
    if (resultsRequest === resultsSeq.current) {
      if (resultsResult.status === 'fulfilled') {
        setMatrix(resultsResult.value);
        setResultsError('');
      } else {
        // Keep the previous matrix so a failed refresh never turns into a fake empty state.
        setResultsError(errorText(resultsResult.reason, t));
      }
    }
  }, [t]);

  useEffect(() => {
    if (canView) void load('initial');
    else setLoading(false);
  }, [canView, load]);

  const refreshResults = useCallback(async () => {
    const request = ++resultsSeq.current;
    setResultsRefreshing(true);
    setResultsError('');
    try {
      const next = await networkProbeFacilityApi.targets();
      if (!mounted.current || request !== resultsSeq.current) return;
      setMatrix(next);
      setResultsError('');
    } catch (err) {
      if (mounted.current && request === resultsSeq.current) setResultsError(errorText(err, t));
    } finally {
      if (mounted.current && request === resultsSeq.current) setResultsRefreshing(false);
    }
  }, [t]);

  const refreshResultsRef = useRef(refreshResults);
  refreshResultsRef.current = refreshResults;
  useEffect(() => {
    if (!canView || configure) return;
    startAutoRefresh(() => void refreshResultsRef.current());
    return () => stopAutoRefresh();
  }, [canView, configure, startAutoRefresh, stopAutoRefresh]);

  const dirty = useMemo(() => {
    if (!config || !draft) return false;
    return JSON.stringify(draftFromConfig(config)) !== JSON.stringify(draft);
  }, [config, draft]);
  dirtyRef.current = dirty;
  const guard = useUnsavedGuard({ dirty, fallbackPath: '/applications/facility-apps/network-probe' });
  // Live validation: invalid input is reported in place and blocks saving (UI-FAC-015).
  const errors: ProbeErrors = useMemo(() => (draft ? validDraft(draft, t) : {}), [draft, t]);
  const hasErrors = Object.keys(errors).length > 0;

  const setTab = (tab: string) => {
    const target = tab === 'configure' ? '/applications/facility-apps/network-probe/config' : '/applications/facility-apps/network-probe';
    guard.guard(() => navigate(target));
  };

  const update = <K extends keyof ProbeDraft>(key: K, value: ProbeDraft[K]) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
    setFormError('');
  };

  const save = async () => {
    if (!draft) return;
    const nextErrors = validDraft(draft, t);
    if (Object.keys(nextErrors).length > 0) {
      setFormError(t('facilitiesPage.validation.fixErrors'));
      const firstKey = Object.keys(nextErrors)[0];
      document.getElementById(`probe-${firstKey}`)?.focus();
      return;
    }
    setSaving(true);
    setFormError('');
    try {
      const latency = draft.latencyThreshold.trim() === '' ? undefined : Number(draft.latencyThreshold);
      const loss = draft.packetLossThreshold.trim() === '' ? undefined : Number(draft.packetLossThreshold);
      const thresholds: NetworkProbeConfig['thresholds'] = {};
      if (latency !== undefined) thresholds.latencyMs = latency;
      if (loss !== undefined) thresholds.packetLossPercent = loss;
      const saved = await networkProbeFacilityApi.saveConfig({
        mode: draft.mode,
        serverIds: draft.mode === 'selected' ? draft.serverIds : [],
        intervalSeconds: Number(draft.intervalMinutes) * 60,
        pingCount: Number(draft.pingCount),
        pingTimeoutSeconds: Number(draft.pingTimeoutSeconds),
        thresholds,
      });
      setConfig(saved);
      setDraft(draftFromConfig(saved));
      toast.success(t('facilitiesPage.networkProbe.saved'));
      void refreshResults();
    } catch (err) {
      setFormError(errorText(err, t));
    } finally {
      setSaving(false);
    }
  };

  const modeSummary = useMemo(() => {
    if (!config) return '';
    return config.mode === 'all'
      ? t('facilitiesPage.networkProbe.modeAll')
      : t('facilitiesPage.networkProbe.modeSelectedCount', { count: config.serverIds?.length ?? 0 });
  }, [config, t]);

  const rows = useMemo(
    () => (matrix?.nodes ?? []).map((node) => ({
      node,
      outcome: probeTargetOutcome(node),
      latencySeries: probeHistorySeries(node.history, 'latency', `${node.serverId}-latency`, node.name),
      lossSeries: probeHistorySeries(node.history, 'packetLoss', `${node.serverId}-loss`, node.name),
    })),
    [matrix],
  );
  const probedCount = useMemo(() => rows.filter((row) => row.node.sourceCount > 0).length, [rows]);
  const allNoSources = rows.length > 0 && probedCount === 0;
  const latencyThreshold: MetricThreshold | undefined = config?.thresholds?.latencyMs
    ? { value: config.thresholds.latencyMs, label: t('facilitiesPage.networkProbe.latencyThreshold') }
    : undefined;
  const lossThreshold: MetricThreshold | undefined = config?.thresholds?.packetLossPercent
    ? { value: config.thresholds.packetLossPercent, label: t('facilitiesPage.networkProbe.packetLossThreshold') }
    : undefined;

  const headerActions = (
    <div className="fac-actions">
      <Button
        size="sm"
        variant="secondary"
        icon={<RefreshCw aria-hidden="true" />}
        loading={refreshing}
        onClick={() => void load('refresh')}
      >
        {t('facilitiesPage.common.refresh')}
      </Button>
      {configure ? (
        <Button
          size="sm"
          variant="primary"
          icon={<Save aria-hidden="true" />}
          loading={saving}
          disabled={!canManage || !draft || !dirty || saving || hasErrors}
          onClick={() => void save()}
        >
          {t('facilitiesPage.networkProbe.save')}
        </Button>
      ) : null}
    </div>
  );

  const title = t('facilitiesPage.kind.networkProbe.title');
  const description = t('facilitiesPage.kind.networkProbe.description');

  if (!canView) {
    return (
      <FacilityLayout title={title} description={description}>
        <EmptyState title={t('facilitiesPage.permissionDenied.title')} description={t('facilitiesPage.permissionDenied.view')} />
      </FacilityLayout>
    );
  }

  return (
    <FacilityLayout
      title={title}
      description={description}
      actions={headerActions}
      fill
      closeOnBackdrop={!configure}
      dirty={dirty}
      guard={guard}
      dismissible={!saving}
    >
      <Tabs
        ariaLabel={t('facilitiesPage.tabs.label')}
        value={configure ? 'configure' : 'overview'}
        onChange={setTab}
        tabs={[
          { value: 'overview', label: t('facilitiesPage.tabs.overview') },
          { value: 'configure', label: t('facilitiesPage.tabs.configure') },
        ]}
      />
      {loading && !config ? (
        <div className="fac-stack" aria-busy="true">
          <Skeleton className="fac-skeleton" />
          <Skeleton className="fac-skeleton fac-skeleton--tall" />
        </div>
      ) : loadError && !config ? (
        <EmptyState
          title={t('facilitiesPage.networkProbe.loadFailed')}
          description={loadError}
          action={
            <Button size="sm" icon={<RefreshCw aria-hidden="true" />} onClick={() => void load('initial')}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : (
        <>
          {loadError ? (
            <InfoBar tone="warning" title={t('facilitiesPage.networkProbe.refreshFailed')}>
              <p className="fac-load-error__text">{loadError}</p>
              <Button size="sm" variant="secondary" icon={<RefreshCw aria-hidden="true" />} loading={refreshing} onClick={() => void load('refresh')}>
                {t('common.retry')}
              </Button>
            </InfoBar>
          ) : null}
          {configure ? (
            <div className="fac-scroll">
              {!canManage ? <p className="fac-readonly">{t('facilitiesPage.permissionDenied.manage')}</p> : null}
              {formError ? (
                <div className="fac-form-error" role="alert">
                  {formError}
                </div>
              ) : null}
              <SectionCard
                title={t('applicationsPage.networkProbeScopeTitle')}
                description={t('facilitiesPage.networkProbe.scopeHint')}
              >
                <div className="fac-form-grid">
                  <FormField
                    label={t('facilitiesPage.networkProbe.modeLabel')}
                    hint={t('facilitiesPage.networkProbe.modeHint')}
                    htmlFor="probe-mode"
                  >
                    <Select
                      id="probe-mode"
                      value={draft?.mode ?? 'all'}
                      disabled={!canManage}
                      onChange={(event) => update('mode', event.target.value as NetworkProbeMode)}
                      options={[
                        { value: 'all', label: t('facilitiesPage.networkProbe.modeAll') },
                        { value: 'selected', label: t('facilitiesPage.networkProbe.modeSelected') },
                      ]}
                    />
                  </FormField>
                  {draft?.mode === 'selected' ? (
                    <FormField
                      label={t('facilitiesPage.networkProbe.servers')}
                      hint={t('facilitiesPage.networkProbe.serversHint')}
                      error={errors.serverIds}
                      htmlFor="probe-serverIds"
                      required
                    >
                      <MultiServerPicker
                        variant="compact"
                        label={t('facilitiesPage.networkProbe.servers')}
                        servers={servers}
                        selected={draft.serverIds}
                        onChange={(next) => update('serverIds', next)}
                        disabled={!canManage}
                        emptyHint={t('facilitiesPage.serverPicker.empty')}
                        extraNames={Object.fromEntries(config?.serverIds?.map((id) => [id, id]) ?? [])}
                      />
                    </FormField>
                  ) : null}
                </div>
              </SectionCard>
              <SectionCard
                title={t('applicationsPage.networkProbeConfigTitle')}
                description={t('applicationsPage.networkProbeConfigHint')}
              >
                <div className="fac-form-grid fac-form-grid--three">
                  <FormField
                    label={t('facilitiesPage.networkProbe.intervalMinutes')}
                    hint={t('facilitiesPage.networkProbe.intervalHint')}
                    error={errors.intervalMinutes}
                    htmlFor="probe-intervalMinutes"
                    required
                  >
                    <Input
                      id="probe-intervalMinutes"
                      type="number"
                      min={1}
                      max={60}
                      step={1}
                      value={draft?.intervalMinutes ?? ''}
                      invalid={Boolean(errors.intervalMinutes)}
                      disabled={!canManage}
                      onChange={(event) => update('intervalMinutes', event.target.value)}
                    />
                  </FormField>
                  <FormField
                    label={t('facilitiesPage.networkProbe.pingCount')}
                    error={errors.pingCount}
                    htmlFor="probe-pingCount"
                    required
                  >
                    <Input
                      id="probe-pingCount"
                      type="number"
                      min={1}
                      max={10}
                      step={1}
                      value={draft?.pingCount ?? ''}
                      invalid={Boolean(errors.pingCount)}
                      disabled={!canManage}
                      onChange={(event) => update('pingCount', event.target.value)}
                    />
                  </FormField>
                  <FormField
                    label={t('facilitiesPage.networkProbe.pingTimeout')}
                    error={errors.pingTimeoutSeconds}
                    htmlFor="probe-pingTimeoutSeconds"
                    required
                  >
                    <Input
                      id="probe-pingTimeoutSeconds"
                      type="number"
                      min={1}
                      max={10}
                      step={1}
                      value={draft?.pingTimeoutSeconds ?? ''}
                      invalid={Boolean(errors.pingTimeoutSeconds)}
                      disabled={!canManage}
                      onChange={(event) => update('pingTimeoutSeconds', event.target.value)}
                    />
                  </FormField>
                </div>
                <div className="fac-form-section">
                  <div className="fac-form-section__head">
                    <h3 className="fac-subtitle">{t('facilitiesPage.networkProbe.thresholdsTitle')}</h3>
                    <p className="fac-row-hint">{t('facilitiesPage.networkProbe.thresholdsHint')}</p>
                  </div>
                  <div className="fac-form-grid fac-form-grid--two">
                    <FormField
                      label={t('facilitiesPage.networkProbe.latencyThreshold')}
                      hint={t('facilitiesPage.networkProbe.optional')}
                      error={errors.latencyThreshold}
                      htmlFor="probe-latencyThreshold"
                    >
                      <Input
                        id="probe-latencyThreshold"
                        type="number"
                        min={1}
                        step={1}
                        value={draft?.latencyThreshold ?? ''}
                        invalid={Boolean(errors.latencyThreshold)}
                        disabled={!canManage}
                        onChange={(event) => update('latencyThreshold', event.target.value)}
                      />
                    </FormField>
                    <FormField
                      label={t('facilitiesPage.networkProbe.packetLossThreshold')}
                      hint={t('facilitiesPage.networkProbe.optional')}
                      error={errors.packetLossThreshold}
                      htmlFor="probe-packetLossThreshold"
                    >
                      <Input
                        id="probe-packetLossThreshold"
                        type="number"
                        min={0}
                        max={100}
                        step={1}
                        value={draft?.packetLossThreshold ?? ''}
                        invalid={Boolean(errors.packetLossThreshold)}
                        disabled={!canManage}
                        onChange={(event) => update('packetLossThreshold', event.target.value)}
                      />
                    </FormField>
                  </div>
                </div>
              </SectionCard>
            </div>
          ) : (
            <div className="fac-scroll">
              <div className="fac-summary-strip" aria-label={t('facilitiesPage.networkProbe.summaryLabel')}>
                <div className="fac-summary">
                  <span className="fac-summary__label">{t('facilitiesPage.networkProbe.mode')}</span>
                  <span className="fac-summary__value">{modeSummary || '—'}</span>
                </div>
                <div className="fac-summary">
                  <span className="fac-summary__label">{t('facilitiesPage.networkProbe.intervalMinutes')}</span>
                  <span className="fac-summary__value">
                    {config ? t('facilitiesPage.networkProbe.minutesValue', { count: Math.max(1, Math.round((config.intervalSeconds || 60) / 60)) }) : '—'}
                  </span>
                </div>
                <div className="fac-summary">
                  <span className="fac-summary__label">{t('facilitiesPage.networkProbe.pingCount')}</span>
                  <span className="fac-summary__value">{config?.pingCount ?? '—'}</span>
                </div>
                <div className="fac-summary">
                  <span className="fac-summary__label">{t('facilitiesPage.networkProbe.pingTimeout')}</span>
                  <span className="fac-summary__value">
                    {config ? t('facilitiesPage.networkProbe.secondsValue', { count: config.pingTimeoutSeconds ?? 2 }) : '—'}
                  </span>
                </div>
              </div>

              <SectionCard
                title={t('facilitiesPage.networkProbe.resultsTitle')}
                description={t('facilitiesPage.networkProbe.resultsHint')}
              >
                <div className="fac-probe-meta">
                  <span className="fac-probe-meta__count">
                    {t('facilitiesPage.networkProbe.targetsSummary', { count: rows.length, probed: probedCount })}
                  </span>
                  <span>{t('facilitiesPage.networkProbe.resultsUpdated')} · {formatWhen(matrix?.updatedAt)}</span>
                </div>
                {resultsError ? (
                  <InfoBar
                    tone={matrix ? 'warning' : 'danger'}
                    title={t('facilitiesPage.networkProbe.resultsLoadFailed')}
                  >
                    <p className="fac-load-error__text">{resultsError}</p>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<RefreshCw aria-hidden="true" />}
                      loading={resultsRefreshing}
                      onClick={() => void refreshResults()}
                    >
                      {t('common.retry')}
                    </Button>
                  </InfoBar>
                ) : null}
                {allNoSources ? (
                  <InfoBar tone="warning" title={t('facilitiesPage.networkProbe.noSources')}>
                    <p className="fac-load-error__text">{t('facilitiesPage.networkProbe.noSourcesHint')}</p>
                  </InfoBar>
                ) : null}
                {rows.length === 0 ? (
                  resultsError ? null : (
                    <EmptyState
                      title={t('facilitiesPage.networkProbe.emptyTitle')}
                      description={t('facilitiesPage.networkProbe.emptyHint')}
                    />
                  )
                ) : (
                  <div className="fac-probe-list">
                    {rows.map(({ node, outcome, latencySeries, lossSeries }) => (
                      <article key={node.serverId} className="fac-probe-card">
                        <header className="fac-probe-card__head">
                          <div className="fac-probe-card__identity">
                            <h3 className="fac-probe-card__name">{node.name}</h3>
                            <span className="fac-probe-card__address fac-mono">{node.address || '—'}</span>
                          </div>
                          <Badge tone={probeAggregateOutcomeTone(outcome)} size="sm">
                            {t(OUTCOME_KEY[outcome])}
                          </Badge>
                        </header>
                        <dl className="fac-probe-card__stats">
                          <div className="fac-probe-card__stat">
                            <dt>{t('facilitiesPage.networkProbe.sources')}</dt>
                            <dd className="fac-mono">{node.sourceCount}</dd>
                          </div>
                          <div className="fac-probe-card__stat">
                            <dt>{t('facilitiesPage.networkProbe.latency')}</dt>
                            <dd className="fac-mono">{node.latencyMs === null ? '—' : formatLatency(node.latencyMs)}</dd>
                          </div>
                          <div className="fac-probe-card__stat">
                            <dt>{t('facilitiesPage.networkProbe.packetLoss')}</dt>
                            <dd className="fac-mono">{node.packetLossPercent === null ? '—' : formatPercent(node.packetLossPercent, 1)}</dd>
                            {node.worstPacketLossPercent !== null && node.worstPacketLossPercent !== node.packetLossPercent ? (
                              <span className="fac-subvalue fac-muted">
                                {t('facilitiesPage.networkProbe.worstPacketLoss', { value: formatPercent(node.worstPacketLossPercent, 1) })}
                              </span>
                            ) : null}
                          </div>
                          <div className="fac-probe-card__stat">
                            <dt>{t('facilitiesPage.networkProbe.sampledAt')}</dt>
                            <dd className="fac-mono">{formatWhen(node.sampledAt)}</dd>
                          </div>
                        </dl>
                        <div className="fac-chart-grid">
                          <ProbeChartBlock
                            title={t('facilitiesPage.networkProbe.historyLatency')}
                            series={latencySeries}
                            valueKind="latency"
                            threshold={latencyThreshold}
                            emptyText={t('facilitiesPage.networkProbe.historyEmpty')}
                          />
                          <ProbeChartBlock
                            title={t('facilitiesPage.networkProbe.historyPacketLoss')}
                            series={lossSeries}
                            valueKind="percent"
                            threshold={lossThreshold}
                            emptyText={t('facilitiesPage.networkProbe.historyEmpty')}
                          />
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </SectionCard>
            </div>
          )}
        </>
      )}
      {guard.dialog}
    </FacilityLayout>
  );
}

export default NetworkProbeFacility;
