import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Anchor,
  History,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  RotateCw,
  ServerCog,
  ShieldCheck,
  Trash2,
  Wifi,
} from '@/icons';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  IconButton,
  InfoBar,
  Menu,
  Select,
  Skeleton,
  Tabs,
  useToast,
  type MenuItem,
} from '@/components/ui';
import { useI18n } from '@/i18n';
import { serversApi, type ServerMetricsRange, type ServerMetricsSeries } from '@/api/servers';
import { createLatestRequestGuard, isAbortError } from '@/utils/requestState';
import type { CredentialDto } from '@/types/credentials';
import type { ServerDto } from '@/types/servers';
import {
  architectureLabel,
  canRunPrivilegedOperation,
  connectionHost,
  normalizeServerNetworkSubtab,
  normalizeServerResourceSubtab,
  normalizeServerSystemSubtab,
  proxyErrorKey,
  proxyModeLabelKey,
  proxyShortLabelKey,
  proxyTunnelDisplayName,
  reportStabilityStatusKey,
  reportStabilityTone,
  serverDetailTabs,
  serverProxyMode,
  serverRebootRequired,
  serverSummaryStatusKey,
  serverSummaryTone,
  shouldShowListReportStability,
  type ServerDetailTab,
} from './model';
import { bucketSecondsForRange, metricsRangeOptions } from './metricsModel';
import { OverviewTab } from './OverviewTab';
import { AgentTab } from './AgentTab';
import { PackagesTab } from './PackagesTab';
import { ContainersTab } from './ContainersTab';
import { ImagesTab } from './ImagesTab';
import { NetworksTab } from './NetworksTab';
import { VolumesTab } from './VolumesTab';
import { FirewallTab } from './FirewallTab';
import { SshAccessTab } from './SshAccessTab';
import { autoRefreshIntervalMs, type AutoRefreshMode } from './MetricsPanel';

const TAB_LABEL_KEYS: Record<ServerDetailTab, string> = {
  overview: 'serversPage.tab.overview',
  system: 'serversPage.tab.system',
  resources: 'serversPage.tab.resources',
  'network-security': 'serversPage.tab.networkSecurity',
};

const SUBTAB_OPTIONS: Record<Exclude<ServerDetailTab, 'overview'>, Array<{ value: string; labelKey: string }>> = {
  system: [
    { value: 'agent', labelKey: 'serversPage.tab.agent' },
    { value: 'packages', labelKey: 'serversPage.tab.packages' },
  ],
  resources: [
    { value: 'containers', labelKey: 'serversPage.tab.containers' },
    { value: 'images', labelKey: 'serversPage.tab.images' },
    { value: 'networks', labelKey: 'serversPage.tab.networks' },
    { value: 'volumes', labelKey: 'serversPage.tab.volumes' },
  ],
  'network-security': [
    { value: 'firewall', labelKey: 'serversPage.tab.firewall' },
    { value: 'ssh-access', labelKey: 'serversPage.tab.sshAccess' },
  ],
};

const SUBTAB_HINT_KEYS: Record<Exclude<ServerDetailTab, 'overview'>, string> = {
  system: 'serversPage.subtabHint.system',
  resources: 'serversPage.subtabHint.resources',
  'network-security': 'serversPage.subtabHint.networkSecurity',
};

const SUBTAB_LABEL_KEYS: Record<Exclude<ServerDetailTab, 'overview'>, string> = {
  system: 'serversPage.subtabLabel',
  resources: 'serversPage.subtabLabel',
  'network-security': 'serversPage.subtabLabel',
};

export interface ServerDetailDialogProps {
  open: boolean;
  serverId: string | null;
  /** Detail when loaded; falls back to the list row while the detail request is in flight. */
  server: ServerDto | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onClose: () => void;
  tab: ServerDetailTab;
  onTabChange: (tab: ServerDetailTab) => void;
  /** Raw `subtab` URL value; normalized for the active tab. */
  subtab: string | null;
  onSubtabChange: (subtab: string) => void;
  canManage: boolean;
  onReload: () => void | Promise<void>;
  onEdit: (server: ServerDto) => void;
  onDelete: (server: ServerDto) => void;
  /** Resolve to true on success; parent reports the failure and returns false. */
  onTest: (server: ServerDto) => Promise<boolean>;
  onDeployAgent: (server: ServerDto) => Promise<boolean>;
  onRestart: (server: ServerDto) => Promise<boolean>;
  onTaskSettled: () => void;
  refreshToken: number;
}

function errorText(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function ServerDetailDialog({
  open,
  serverId,
  server,
  loading,
  error,
  onRetry,
  onClose,
  tab,
  onTabChange,
  subtab,
  onSubtabChange,
  canManage,
  onReload,
  onEdit,
  onDelete,
  onTest,
  onDeployAgent,
  onRestart,
  onTaskSettled,
  refreshToken,
}: ServerDetailDialogProps) {
  const { t } = useI18n();
  const toast = useToast();

  // ── Metrics state (owned by the dialog; cleared whenever the server changes) ──
  const [metrics, setMetrics] = useState<ServerMetricsSeries | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [metricsError, setMetricsError] = useState<string | null>(null);
  const [metricsRange, setMetricsRange] = useState<ServerMetricsRange>('1h');
  const [autoRefresh, setAutoRefresh] = useState<AutoRefreshMode>('10m');
  const metricsGuard = useRef<ReturnType<typeof createLatestRequestGuard> | null>(null);
  if (!metricsGuard.current) metricsGuard.current = createLatestRequestGuard();
  const loadMetrics = useCallback(
    async (range: ServerMetricsRange = metricsRange) => {
      if (!serverId) return;
      const guard = metricsGuard.current!;
      const requestId = guard.begin();
      setMetricsLoading(true);
      try {
        const data = await serversApi.metricsBucketed(serverId, range, bucketSecondsForRange(range));
        if (!guard.isCurrent(requestId)) return;
        setMetrics(data);
        setMetricsError(null);
      } catch (err) {
        if (!guard.isCurrent(requestId) || isAbortError(err)) return;
        setMetricsError(errorText(err, t('serversPage.metricsFailed')));
      } finally {
        if (guard.isCurrent(requestId)) setMetricsLoading(false);
      }
    },
    [serverId, metricsRange, t],
  );

  // Reset and initial load whenever the selected server changes.
  const metricsServerRef = useRef<string | null>(null);
  useEffect(() => {
    const guard = metricsGuard.current!;
    if (metricsServerRef.current !== serverId) {
      metricsServerRef.current = serverId;
      guard.invalidate();
      setMetrics(null);
      setMetricsError(null);
      setMetricsLoading(false);
      if (metricsRange !== '1h') {
        setMetricsRange('1h');
        return;
      }
      if (serverId) void loadMetrics('1h');
      return;
    }
    if (!serverId) {
      guard.invalidate();
      setMetrics(null);
      setMetricsError(null);
      setMetricsLoading(false);
      return;
    }
    if (open) void loadMetrics();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, serverId, metricsRange]);

  const refreshMetrics = useCallback(() => {
    void loadMetrics(metricsRange);
  }, [loadMetrics, metricsRange]);

  // Auto refresh: only while the dialog is open, the overview tab is active and the page is visible.
  const autoRefreshActive = open && tab === 'overview';
  useEffect(() => {
    if (!autoRefreshActive || !serverId) return undefined;
    const interval = autoRefreshIntervalMs(autoRefresh);
    if (!interval) return undefined;
    const tick = () => {
      if (document.visibilityState === 'visible') void loadMetrics();
    };
    const timer = window.setInterval(tick, interval);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [autoRefreshActive, autoRefresh, serverId, loadMetrics]);

  // ── Header actions ──
  const [busy, setBusy] = useState<'test' | 'deploy' | 'restart' | 'trust' | null>(null);
  const [restartOpen, setRestartOpen] = useState(false);
  const [trustOpen, setTrustOpen] = useState(false);
  const [trustChecked, setTrustChecked] = useState(false);

  useEffect(() => {
    if (!open) {
      setBusy(null);
      setRestartOpen(false);
      setTrustOpen(false);
      setTrustChecked(false);
    }
  }, [open]);

  // Clear action state when switching to another server.
  useEffect(() => {
    setBusy(null);
    setRestartOpen(false);
    setTrustOpen(false);
    setTrustChecked(false);
  }, [serverId]);

  const canRun = canRunPrivilegedOperation(server);
  const canOperate = Boolean(server);

  const handleTest = async () => {
    if (!server || busy) return;
    setBusy('test');
    try {
      await onTest(server);
    } finally {
      setBusy(null);
    }
  };

  const handleDeploy = async () => {
    if (!server || busy) return;
    setBusy('deploy');
    try {
      await onDeployAgent(server);
    } finally {
      setBusy(null);
    }
  };

  const handleRestartConfirm = async () => {
    if (!server || busy) return;
    setBusy('restart');
    try {
      const ok = await onRestart(server);
      if (ok) setRestartOpen(false);
    } finally {
      setBusy(null);
    }
  };

  const handleTrustConfirm = async () => {
    if (!server || busy || !trustChecked) return;
    setBusy('trust');
    try {
      await serversApi.trustHostKey(server.id);
      setTrustOpen(false);
      setTrustChecked(false);
      toast.success(t('serversPage.trustHostKeySucceeded', { name: server.name }));
      await onReload();
    } catch (cause) {
      toast.error(errorText(cause, t('common.operationFailed')), t('serversPage.trustHostKey'));
    } finally {
      setBusy(null);
    }
  };

  // ── Tabs / subtabs ──
  const tabs = useMemo(
    () => serverDetailTabs.map((value) => ({ value, label: t(TAB_LABEL_KEYS[value]) })),
    [t],
  );
  const subtabOptions = tab === 'overview' ? [] : SUBTAB_OPTIONS[tab];
  const activeSubtab =
    tab === 'system'
      ? normalizeServerSystemSubtab(subtab)
      : tab === 'resources'
        ? normalizeServerResourceSubtab(subtab)
        : tab === 'network-security'
          ? normalizeServerNetworkSubtab(subtab)
          : '';

  const moreItems: MenuItem[] = server
    ? [
        {
          label: t('serversPage.deployAgent'),
          icon: <ServerCog size={14} aria-hidden />,
          disabled: busy !== null || !canRun,
          onSelect: () => {
            void handleDeploy();
          },
        },
        {
          label: t('serversPage.deleteServer'),
          icon: <Trash2 size={14} aria-hidden />,
          danger: true,
          disabled: busy !== null || !canManage,
          onSelect: () => onDelete(server),
        },
      ]
    : [];

  const proxyMode = server ? serverProxyMode(server) : 'direct';
  const showProxyBadge = Boolean(server && proxyMode !== 'direct');
  const proxyHint = server
    ? server.proxyInvalid
      ? t(proxyErrorKey(server) ?? 'serversPage.proxy.error.unknown')
      : t('serversPage.proxy.listHint')
    : '';

  let content: ReactNode = null;
  if (server) {
    switch (tab) {
      case 'overview':
        content = (
          <OverviewTab
            server={server}
            metrics={metrics}
            metricsLoading={metricsLoading}
            metricsError={metricsError}
            metricsRange={metricsRange}
            onMetricsRangeChange={(next) => setMetricsRange(next)}
            autoRefresh={autoRefresh}
            onAutoRefreshChange={setAutoRefresh}
            onRefreshMetrics={refreshMetrics}
            refreshToken={refreshToken}
            onTaskSettled={onTaskSettled}
          />
        );
        break;
      case 'system':
        content =
          activeSubtab === 'packages' ? (
            <PackagesTab
              server={server}
              canRestart={canRun && busy === null}
              onRequestRestart={() => setRestartOpen(true)}
            />
          ) : (
            <AgentTab server={server} onReload={onReload} refreshToken={refreshToken} />
          );
        break;
      case 'resources':
        content =
          activeSubtab === 'images' ? (
            <ImagesTab server={server} />
          ) : activeSubtab === 'networks' ? (
            <NetworksTab server={server} />
          ) : activeSubtab === 'volumes' ? (
            <VolumesTab server={server} />
          ) : (
            <ContainersTab server={server} />
          );
        break;
      case 'network-security':
        content =
          activeSubtab === 'ssh-access' ? (
            <SshAccessTab server={server} active={open && tab === 'network-security' && activeSubtab === 'ssh-access'} />
          ) : (
            <FirewallTab server={server} />
          );
        break;
      default:
        content = null;
    }
  }

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
        closeOnBackdrop
        className="srv-detail-dialog"
        panelClassName="srv-detail-panel"
        size="xl"
        title={
          server ? (
            <span className="srv-detail-head__title-row">
              <span className="srv-detail-head__name">{server.name}</span>
              <span className="srv-detail-head__badges">
                <Badge tone={serverSummaryTone(server)}>{t(serverSummaryStatusKey(server))}</Badge>
                {server.isPanelHost ? (
                  <Badge
                    tone="info"
                    icon={<Anchor size={12} aria-hidden />}
                    title={t('serversPage.panelHostHint')}
                    data-testid="panel-host-badge"
                  >
                    {t('serversPage.panelHost')}
                  </Badge>
                ) : null}
                {serverRebootRequired(server) ? (
                  <Badge tone="warning" icon={<RotateCw size={12} aria-hidden />}>
                    {t('serversPage.rebootRequired')}
                  </Badge>
                ) : null}
                {shouldShowListReportStability(server) ? (
                  <Badge tone={reportStabilityTone(server)} icon={<History size={12} aria-hidden />}>
                    {t(reportStabilityStatusKey(server))}
                  </Badge>
                ) : null}
                {showProxyBadge ? (
                  <span title={proxyHint}>
                    <Badge tone={server!.proxyInvalid ? 'warning' : 'neutral'}>{t(proxyShortLabelKey(server!))}</Badge>
                  </span>
                ) : null}
              </span>
            </span>
          ) : (
            <span className="srv-detail-head__name">{t('common.loading')}</span>
          )
        }
        description={
          server ? (
            <span className="srv-detail-head__desc">
              <span className="u-mono">
                {connectionHost(server)}:{server.port}
              </span>
              {' · '}
              {server.os?.prettyName || t('common.notAvailable')}
              {' · '}
              {architectureLabel(server.architecture)}
            </span>
          ) : undefined
        }
      >
        {!server ? (
          error ? (
            <div className="srv-detail-state" role="alert">
              <InfoBar tone="danger" title={t('serversPage.detailLoadFailed')}>
                {error}
              </InfoBar>
              <div className="row">
                <Button variant="secondary" icon={<RefreshCw size={14} />} onClick={onRetry}>
                  {t('common.retry')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="srv-detail-state" aria-busy="true">
              <Skeleton lines={3} />
              <Skeleton lines={4} />
            </div>
          )
        ) : (
          <div className="srv-detail-body" data-testid="server-detail">
            <div className="srv-detail-topbar">
              <div className="srv-detail-topbar__tabs">
                <Tabs
                  tabs={tabs}
                  value={tab}
                  onChange={(next) => onTabChange(next as ServerDetailTab)}
                  ariaLabel={t('serversPage.detailTabs')}
                  idPrefix="srv-detail"
                />
              </div>
              <div className="srv-detail-topbar__actions">
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Wifi size={14} aria-hidden />}
                  loading={busy === 'test'}
                  disabled={!canOperate || (busy !== null && busy !== 'test')}
                  onClick={() => {
                    void handleTest();
                  }}
                >
                  {t('serversPage.testConnection')}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Pencil size={14} aria-hidden />}
                  disabled={!canManage || busy !== null || loading}
                  onClick={() => onEdit(server)}
                >
                  {t('common.edit')}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<RotateCw size={14} aria-hidden />}
                  loading={busy === 'restart'}
                  disabled={!canRun || busy !== null}
                  title={!canRun ? t('serversPage.agentNeedsPrivilege') : undefined}
                  onClick={() => setRestartOpen(true)}
                >
                  {t('serversPage.restart')}
                </Button>
                {moreItems.length > 0 ? (
                  <Menu
                    trigger={
                      <IconButton
                        label={t('serversPage.moreActions')}
                        icon={<MoreHorizontal size={16} aria-hidden />}
                        variant="ghost"
                        size="sm"
                        disabled={busy !== null}
                      />
                    }
                    items={moreItems}
                    align="end"
                    ariaLabel={t('serversPage.moreActions')}
                  />
                ) : null}
              </div>
            </div>

            {subtabOptions.length > 0 ? (
              <div className="srv-detail-subbar">
                <label className="srv-detail-subbar__label" htmlFor="srv-detail-subtab">
                  {t(SUBTAB_LABEL_KEYS[tab as Exclude<ServerDetailTab, 'overview'>])}
                </label>
                <Select
                  id="srv-detail-subtab"
                  className="srv-detail-subbar__select"
                  value={activeSubtab}
                  options={subtabOptions.map((option) => ({ value: option.value, label: t(option.labelKey) }))}
                  onChange={(event) => onSubtabChange(event.target.value)}
                />
                <span className="srv-detail-subbar__hint">
                  {t(SUBTAB_HINT_KEYS[tab as Exclude<ServerDetailTab, 'overview'>])}
                </span>
              </div>
            ) : null}

            {server.hostKeyMismatch ? (
              <div className="srv-detail-alert" data-testid="host-key-mismatch-alert">
                <InfoBar tone="warning" title={t('serversPage.hostKeyMismatchTitle')}>
                  <div className="row">
                    <span>{t('serversPage.hostKeyMismatchDescription')}</span>
                    <Button
                      variant="danger"
                      size="sm"
                      icon={<ShieldCheck size={14} aria-hidden />}
                      disabled={busy !== null}
                      onClick={() => {
                        setTrustChecked(false);
                        setTrustOpen(true);
                      }}
                    >
                      {t('serversPage.trustHostKey')}
                    </Button>
                  </div>
                </InfoBar>
              </div>
            ) : null}

            {error ? (
              <div className="srv-detail-alert" role="alert">
                <InfoBar tone="warning" title={t('serversPage.detailLoadFailed')}>
                  <span>{error}</span>{' '}
                  <Button variant="link" size="sm" onClick={onRetry}>
                    {t('common.retry')}
                  </Button>
                </InfoBar>
              </div>
            ) : null}

            {content ? (
              <div
                className="srv-tab-panel"
                role="tabpanel"
                id={`ui-tabpanel-${tab}`}
                aria-labelledby={`ui-tab-${tab}`}
              >
                {content}
              </div>
            ) : null}
          </div>
        )}
      </Dialog>

      <ConfirmDialog
        open={restartOpen}
        onOpenChange={(next) => {
          if (busy !== 'restart') setRestartOpen(next);
        }}
        title={t('serversPage.confirmRestartTitle')}
        description={server ? t('serversPage.confirmRestartDescription', { name: server.name }) : undefined}
        confirmLabel={t('serversPage.restart')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={busy === 'restart'}
        onConfirm={handleRestartConfirm}
      >
        <p className="srv-confirm-impact">
          {server ? t('serversPage.confirmRestartImpact', { name: server.name }) : ''}
        </p>
        {server?.isPanelHost ? (
          <div className="srv-confirm-warning">
            <InfoBar
              tone="warning"
              title={t('serversPage.confirmRestartPanelHostTitle')}
              data-testid="restart-panel-host-warning"
            >
              {t('serversPage.confirmRestartPanelHostWarning')}
            </InfoBar>
          </div>
        ) : null}
      </ConfirmDialog>

      <ConfirmDialog
        open={trustOpen}
        onOpenChange={(next) => {
          if (busy !== 'trust') {
            setTrustOpen(next);
            if (!next) setTrustChecked(false);
          }
        }}
        title={t('serversPage.confirmTrustHostKeyTitle')}
        description={server ? t('serversPage.confirmTrustHostKeyDescription', { name: server.name }) : undefined}
        confirmLabel={t('serversPage.trustHostKey')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={busy === 'trust'}
        confirmDisabled={!trustChecked}
        onConfirm={handleTrustConfirm}
      >
        <p className="srv-confirm-impact">{t('serversPage.confirmTrustHostKeyImpact')}</p>
        <Checkbox
          checked={trustChecked}
          onChange={(event) => setTrustChecked(event.target.checked)}
          label={t('serversPage.trustHostKeyCheckbox')}
        />
      </ConfirmDialog>
    </>
  );
}

export default ServerDetailDialog;
