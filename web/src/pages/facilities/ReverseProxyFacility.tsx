import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatDateTime } from '@/utils/datetime';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Activity, Globe, Pencil, Play, Plus, RefreshCw, RotateCcw, Save, Server, Settings2, Shield, Trash2 } from '@/icons';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  FormField,
  InfoBar,
  Input,
  Select,
  Switch,
  Table,
  TableEmptyRow,
  Tabs,
  useToast,
} from '@/components/ui';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import { reverseProxyFacilityApi } from '@/api/facilityApps';
import { serversApi } from '@/api/servers';
import type { ServerDto } from '@/types/servers';
import type { IpAccessMode } from '@/types/applications';
import type {
  ConfigRecord,
  FacilitySettings,
  FacilitySettingsSaveInput,
  ProxyDiagnostics,
  ProxyImageState,
  ProxyImageStatus,
  ReverseProxyConfig,
} from '@/types/facilityApps';
import {
  formatCustomDirectives,
  isValidNginxClientMaxBodySize,
  parseCustomDirectivesText,
  validateCustomDirectives,
} from '@/pages/applications/model';
import { FacilityLayout } from './FacilityLayout';
import { LoadError, LoadingBlock, MultiServerPicker, SectionCard, errorText, hasApiCode, isApiStatus, serverName } from './shared';
import { RecordEditor } from './ReverseProxyRecordEditor';
import { ReverseProxySecurityTab } from './ReverseProxySecurityTab';
import { gatewayDeploymentFailure, gatewayReconcileFailure } from './gatewayFailure';
import { operationStageLabel } from '@/pages/applications/statusText';
import { useReportDirty, useUnsavedGuard } from './unsavedGuard';

type RpTab = 'proxy' | 'configs' | 'dns' | 'security' | 'settings';
const RP_TABS: RpTab[] = ['proxy', 'configs', 'dns', 'security', 'settings'];

const TAB_KEYS: Record<RpTab, string> = {
  proxy: 'applicationsPage.facilityTabProxy',
  configs: 'applicationsPage.facilityTabConfigs',
  dns: 'applicationsPage.facilityTabDns',
  security: 'proxySecurity.tabLabel',
  settings: 'applicationsPage.facilityTabSettings',
};

function formatWhen(value: string | null | undefined): string {
  return formatDateTime(value, '—');
}

function shortDigest(value?: string | null): string {
  if (!value) return '—';
  const raw = String(value).replace(/^sha256:/i, '');
  return raw.length > 18 ? `${raw.slice(0, 12)}…${raw.slice(-4)}` : raw;
}

function imageStatusTone(status: string): 'neutral' | 'success' | 'warning' | 'danger' | 'info' {
  switch (status) {
    case 'up_to_date':
      return 'success';
    case 'update_available':
      return 'warning';
    case 'updating':
      return 'info';
    case 'failed':
      return 'danger';
    default:
      return 'neutral';
  }
}

function imageStatusLabel(status: string, t: (key: string) => string): string {
  const key = `applicationsPage.facilityImage.status.${status}`;
  const label = t(key);
  return label === key ? status : label;
}

function deploymentTone(state: string): 'neutral' | 'success' | 'warning' | 'danger' | 'info' {
  switch (state) {
    case 'running':
    case 'healthy':
    case 'ready':
      return 'success';
    case 'deploying':
    case 'pending':
    case 'starting':
    case 'reconciling':
      return 'info';
    case 'failed':
    case 'error':
    case 'unavailable':
      return 'danger';
    default:
      return 'neutral';
  }
}

function dnsTone(state: string): 'neutral' | 'success' | 'warning' | 'danger' | 'info' {
  switch (state) {
    case 'synced':
      return 'success';
    case 'pending':
      return 'info';
    case 'failed':
    case 'conflict':
      return 'danger';
    case 'skipped':
      return 'warning';
    default:
      return 'neutral';
  }
}

function dnsLabel(state: string, t: (key: string) => string): string {
  const key = `applicationsPage.dnsSync.${state}`;
  const label = t(key);
  return label === key ? state : label;
}

/* ------------------------------------------------------------------------- */
/* Proxy plane + node diagnostics tab                                        */
/* ------------------------------------------------------------------------- */

function ProxyTab({
  config,
  plane,
  servers,
  canManage,
  canSync,
  onReload,
}: {
  config: ReverseProxyConfig;
  plane: ReverseProxyConfig | null;
  servers: ServerDto[];
  canManage: boolean;
  canSync: boolean;
  onReload: () => Promise<void>;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const planeServers = config.deploymentServers ?? [];
  const [selection, setSelection] = useState<string[]>(planeServers);
  const [dirty, setDirty] = useState(false);
  useReportDirty(dirty);
  const [saving, setSaving] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [planeError, setPlaneError] = useState('');
  const [diag, setDiag] = useState<Record<string, { loading?: boolean; data?: ProxyDiagnostics; error?: string }>>({});
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!dirty) setSelection(planeServers);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.deploymentServers]);

  const deployments = useMemo(() => {
    if (config.deployments?.length) return config.deployments;
    return planeServers.map((serverId) => ({ serverId, serverName: serverName(servers, serverId), observedState: 'unknown', observedAt: undefined }));
  }, [config.deployments, planeServers, servers]);
  const stopped = Boolean(plane?.reconcileStopped || config.reconcileStopped);
  const failure = gatewayReconcileFailure(config);
  const configError = (plane?.lastError || config.lastError || '').trim();

  async function savePlane() {
    if (!canManage) return;
    if (!selection.length) {
      setPlaneError(t('applicationsPage.validationGatewayServers'));
      return;
    }
    setSaving(true);
    setPlaneError('');
    try {
      await reverseProxyFacilityApi.saveProxyPlane({ deploymentServers: selection });
      setDirty(false);
      toast.success(t('applicationsPage.gatewaySaved'));
      await onReload();
    } catch (err) {
      if (isApiStatus(err, 409) || hasApiCode(err, 'gateway_removal_blocked', 'facility_gateway_removal_blocked')) {
        setPlaneError(`${t('applicationsPage.gatewayRemovalBlocked')} ${t('applicationsPage.gatewayRemovalBlockedHint')}`);
      } else {
        setPlaneError(errorText(err, t));
      }
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

  async function reconcile() {
    if (!canSync) return;
    setReconciling(true);
    try {
      const result = await reverseProxyFacilityApi.reconcile({});
      const taskId = (result as { taskId?: string } | null)?.taskId;
      toast.success(taskId ? t('applicationsPage.gatewayReconcileAccepted', { taskId }) : t('applicationsPage.gatewayReconcileAcceptedWithoutId'));
      await onReload();
    } catch (err) {
      toast.error(errorText(err, t));
    } finally {
      if (mounted.current) setReconciling(false);
    }
  }

  async function inspect(serverId: string) {
    setDiag((prev) => ({ ...prev, [serverId]: { loading: true } }));
    try {
      const data = await reverseProxyFacilityApi.getDiagnostics(serverId);
      if (!mounted.current) return;
      setDiag((prev) => ({ ...prev, [serverId]: { data } }));
    } catch (err) {
      if (!mounted.current) return;
      setDiag((prev) => ({ ...prev, [serverId]: { error: errorText(err, t) } }));
    }
  }

  return (
    <div className="fac-stack">
      {!stopped && configError ? (
        <InfoBar tone="danger" title={t('facilityDiagnostics.configError')}>
          {configError}
        </InfoBar>
      ) : null}
      {stopped ? (
        <InfoBar tone="warning" title={t('facilityDiagnostics.stopped')}>
          <div className="fac-stack">
            {failure ? (
              <div className="fac-stack fac-rp-failure">
                <div className="fac-rp-inline">
                  {failure.serverName || failure.serverId ? (
                    <strong>{failure.serverName || failure.serverId}</strong>
                  ) : null}
                  {failure.stage ? (
                    <Badge tone="danger">{operationStageLabel(failure.stage, t)}</Badge>
                  ) : null}
                  {failure.code ? <code className="fac-rp-code">{failure.code}</code> : null}
                </div>
                {failure.error ? <p className="fac-rp-error">{failure.error}</p> : null}
                {failure.detail ? <pre className="fac-rp-code">{failure.detail}</pre> : null}
              </div>
            ) : configError ? (
              <p className="fac-rp-error">{configError}</p>
            ) : (
              <p className="fac-muted">{t('facilityDiagnostics.stoppedNoDetail')}</p>
            )}
            <div className="fac-actions">
              <Button
                size="sm"
                variant="secondary"
                icon={<RefreshCw size={14} aria-hidden="true" />}
                loading={reconciling}
                disabled={!canSync || reconciling || saving}
                onClick={() => void reconcile()}
              >
                {t('applicationsPage.reconcileGateway')}
              </Button>
              <span className="fac-muted">{t('facilityDiagnostics.stoppedHint')}</span>
            </div>
          </div>
        </InfoBar>
      ) : null}

      <SectionCard
        title={t('applicationsPage.proxyPlaneTitle')}
        description={t('applicationsPage.proxyPlaneHint')}
        actions={
          <Button
            size="sm"
            variant="secondary"
            icon={<RefreshCw size={14} aria-hidden="true" />}
            loading={reconciling}
            disabled={!canSync || reconciling || saving}
            onClick={() => void reconcile()}
          >
            {t('applicationsPage.reconcileGateway')}
          </Button>
        }
      >
        <div className="fac-stack">
          <FormField label={t('applicationsPage.gatewayNodes')} hint={t('applicationsPage.gatewayNodesHint')}>
            <MultiServerPicker
              label={t('applicationsPage.gatewayNodes')}
              servers={servers}
              selected={selection}
              onChange={(next) => {
                setSelection(next);
                setDirty(true);
                setPlaneError('');
              }}
              disabled={!canManage || saving}
              emptyHint={t('facilityDiagnostics.noNodesHint')}
            />
          </FormField>
          {planeError ? <InfoBar tone="danger">{planeError}</InfoBar> : null}
          {!canSync ? (
            <p className="fac-muted fac-readonly">{t('facilitiesPage.permissionDenied.manage')}</p>
          ) : !canManage ? (
            <p className="fac-muted fac-readonly">{t('facilityDiagnostics.readOnlyConfigHint')}</p>
          ) : null}
          <div className="fac-actions">
            <Button
              variant="primary"
              icon={<Save size={14} aria-hidden="true" />}
              loading={saving}
              disabled={!canManage || saving || !dirty || selection.length === 0}
              onClick={() => void savePlane()}
            >
              {t('applicationsPage.gatewaySave')}
            </Button>
          </div>
        </div>
      </SectionCard>

      <SectionCard title={t('facilityDiagnostics.title')} description={t('facilityDiagnostics.scope')}>
        {deployments.length === 0 ? (
          <EmptyState
            icon={<Server size={22} aria-hidden="true" />}
            title={t('facilityDiagnostics.noNodes')}
            description={t('facilityDiagnostics.noNodesHint')}
          />
        ) : (
          <div className="fac-rp-list">
            {deployments.map((dep) => {
              const entry = diag[dep.serverId];
              const data = entry?.data;
              const issues = data?.issues ?? [];
              const nodeFailure = gatewayDeploymentFailure(dep);
              return (
                <div key={dep.serverId} className="fac-rp-list__item fac-rp-node">
                  <div className="fac-rp-card__head">
                    <div className="fac-rp-inline">
                      <strong>{dep.serverName || serverName(servers, dep.serverId)}</strong>
                      <Badge tone={deploymentTone(dep.observedState)}>{dep.observedState || 'unknown'}</Badge>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Activity size={14} aria-hidden="true" />}
                      loading={Boolean(entry?.loading)}
                      disabled={Boolean(entry?.loading)}
                      onClick={() => void inspect(dep.serverId)}
                    >
                      {t('facilityDiagnostics.check')}
                    </Button>
                  </div>
                  {dep.observedAt ? (
                    <p className="fac-muted">
                      {t('facilityDiagnostics.checkedAt')}: {formatWhen(dep.observedAt)}
                    </p>
                  ) : null}
                  {nodeFailure ? (
                    <div className="fac-stack fac-rp-failure">
                      <div className="fac-rp-inline">
                        {nodeFailure.stage ? (
                          <Badge tone="danger">{operationStageLabel(nodeFailure.stage, t)}</Badge>
                        ) : null}
                        {nodeFailure.code ? <code className="fac-rp-code">{nodeFailure.code}</code> : null}
                      </div>
                      {nodeFailure.error ? <p className="fac-rp-error">{nodeFailure.error}</p> : null}
                      {nodeFailure.detail ? <pre className="fac-rp-code">{nodeFailure.detail}</pre> : null}
                    </div>
                  ) : dep.observedState === 'failed' ? (
                    <p className="fac-muted">{t('facilityDiagnostics.deploymentFailedHint')}</p>
                  ) : null}
                  {entry?.error ? <InfoBar tone="danger">{entry.error}</InfoBar> : null}
                  {data ? (
                    <div className="fac-stack">
                      {data.status !== 'sampled' ? <InfoBar tone="warning">{t('facilityDiagnostics.unavailable')}</InfoBar> : null}
                      <p className="fac-muted">
                        {t('facilityDiagnostics.checkedAt')}: {formatWhen(data.checkedAt)}
                      </p>
                      {issues.length === 0 ? (
                        <p className="fac-muted">{t('facilityDiagnostics.noErrors')}</p>
                      ) : (
                        <ul className="fac-rp-list">
                          {issues.map((issue, index) => {
                            const titleKey = `facilityDiagnostics.${issue.code}.title`;
                            const hintKey = `facilityDiagnostics.${issue.code}.hint`;
                            const title = t(titleKey);
                            const hint = t(hintKey);
                            return (
                              <li key={`${issue.code}-${index}`} className="fac-rp-rule">
                                <div className="fac-rp-inline">
                                  <strong>{title === titleKey ? issue.code : title}</strong>
                                  {issue.count ? (
                                    <Badge tone="warning">{t('facilityDiagnostics.occurrences', { count: issue.count })}</Badge>
                                  ) : null}
                                </div>
                                {hint !== hintKey ? <p className="fac-muted">{hint}</p> : null}
                                <dl className="fac-rp-kv">
                                  {issue.domain ? (
                                    <>
                                      <dt>{t('facilityDiagnostics.domain')}</dt>
                                      <dd>{issue.domain}</dd>
                                    </>
                                  ) : null}
                                  {issue.upstream ? (
                                    <>
                                      <dt>{t('facilityDiagnostics.upstream')}</dt>
                                      <dd>{issue.upstream}</dd>
                                    </>
                                  ) : null}
                                  {issue.lastSeen ? (
                                    <>
                                      <dt>{t('facilityDiagnostics.lastSeen')}</dt>
                                      <dd>{issue.lastSeen}</dd>
                                    </>
                                  ) : null}
                                </dl>
                                {issue.evidence ? <pre className="fac-rp-code">{issue.evidence}</pre> : null}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                      {data.truncated ? <InfoBar tone="info">{t('facilityDiagnostics.truncated')}</InfoBar> : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </SectionCard>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* Configuration records tab                                                 */
/* ------------------------------------------------------------------------- */

function ConfigsTab({
  config,
  records,
  canManage,
  canEnterConfig,
  onReload,
  onEdit,
  onAdd,
  onEnterConfig,
}: {
  config: ReverseProxyConfig;
  records: ConfigRecord[];
  canManage: boolean;
  /** Permission to open the config-mode editor for a single record. */
  canEnterConfig: boolean;
  onReload: () => Promise<void>;
  onEdit: (recordId: string) => void;
  onAdd: () => void;
  /** Navigate into `/config?tab=configs`, optionally opening one record. */
  onEnterConfig: (recordId?: string) => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const toast = useToast();
  const [deleting, setDeleting] = useState<ConfigRecord | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [busy, setBusy] = useState(false);
  const [applyingId, setApplyingId] = useState('');

  async function apply(record: ConfigRecord) {
    if (!canManage) return;
    setApplyingId(record.recordId);
    try {
      await reverseProxyFacilityApi.applyConfigRecord(record.recordId);
      toast.success(t('applicationsPage.configRecordApplyRequested', { domain: record.domain.domain || record.recordId }));
      await onReload();
    } catch (err) {
      toast.error(errorText(err, t));
    } finally {
      setApplyingId('');
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    setBusy(true);
    setDeleteError('');
    try {
      await reverseProxyFacilityApi.deleteConfigRecord(deleting.recordId, deleting.version);
      toast.success(t('applicationsPage.configRecordDeleted'));
      setDeleting(null);
      await onReload();
    } catch (err) {
      setDeleteError(isApiStatus(err, 409) ? t('applicationsPage.configRecordDeleteConflict') : errorText(err, t));
      await onReload();
    } finally {
      setBusy(false);
    }
  }

  const addButton = canManage ? (
    <Button variant="primary" size="sm" icon={<Plus size={14} aria-hidden="true" />} onClick={onAdd}>
      {t('applicationsPage.addDomainRecord')}
    </Button>
  ) : undefined;

  // Default detail stays read-only for records, so point users at config mode
  // without losing the current tab (UI-FAC-003/005).
  const enterConfigButton = canEnterConfig ? (
    <Button
      variant="secondary"
      size="sm"
      icon={<Settings2 size={14} aria-hidden="true" />}
      onClick={() => onEnterConfig()}
    >
      {t('facilitiesPage.reverseProxy.enterConfigMode')}
    </Button>
  ) : undefined;

  return (
    <SectionCard
      title={t('applicationsPage.configRecordsTitle')}
      description={t('applicationsPage.configRecordsHint')}
      actions={
        <div className="fac-actions">
          {addButton ?? enterConfigButton}
          <Button
            size="sm"
            variant="ghost"
            icon={<RefreshCw size={14} aria-hidden="true" />}
            onClick={() => void onReload()}
          >
            {t('common.refresh')}
          </Button>
        </div>
      }
    >
      {records.length === 0 ? (
        <EmptyState
          icon={<Globe size={22} aria-hidden="true" />}
          title={t('applicationsPage.configRecordEmpty')}
          description={t('applicationsPage.configRecordEmptyHint')}
          action={addButton ?? enterConfigButton}
        />
      ) : (
        <Table className="fac-rp-records-table">
          <thead>
            <tr>
              <th scope="col">{t('applicationsPage.domain')}</th>
              <th scope="col">{t('applicationsPage.configRecordSource')}</th>
              <th scope="col">{t('applicationsPage.configRecordVersion')}</th>
              <th scope="col">{t('applicationsPage.configRecordDns')}</th>
              <th scope="col">{t('applicationsPage.configRecordUpdatedAt')}</th>
              <th scope="col">{t('common.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {records.map((record) => {
              const domain = record.domain.domain || record.recordId;
              const dns = config.dnsSync?.[domain]?.state ?? 'unknown';
              const isFacility = record.kind === 'facility_domain';
              return (
                <tr key={`${record.kind}-${record.recordId}`}>
                  <td>
                    <div className="fac-rp-inline">
                      <strong>{domain}</strong>
                      {isFacility ? <Badge tone="neutral">{record.domain.paths?.length ?? 0}</Badge> : null}
                    </div>
                  </td>
                  <td>
                    {isFacility ? (
                      t('applicationsPage.configRecordSourceFacility')
                    ) : (
                      <div className="fac-rp-inline">
                        <span>{t('applicationsPage.configRecordSourceApplicationNamed', { name: record.applicationName || record.applicationId || record.recordId })}</span>
                        {record.applicationId ? (
                          <Button
                            size="sm"
                            variant="link"
                            icon={<Globe size={14} aria-hidden="true" />}
                            onClick={() => navigate(`/applications/apps/${encodeURIComponent(record.applicationId as string)}/edit`)}
                          >
                            {t('applicationsPage.configRecordOpenApplication')}
                          </Button>
                        ) : null}
                      </div>
                    )}
                  </td>
                  <td>v{record.version}</td>
                  <td>
                    <Badge tone={dnsTone(dns)}>{dnsLabel(dns, t)}</Badge>
                  </td>
                  <td>{formatWhen(record.updatedAt)}</td>
                  <td>
                    <div className="fac-actions">
                      {isFacility && canManage ? (
                        <>
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={<Pencil size={14} aria-hidden="true" />}
                            onClick={() => onEdit(record.recordId)}
                          >
                            {t('common.edit')}
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={<Play size={14} aria-hidden="true" />}
                            loading={applyingId === record.recordId}
                            disabled={Boolean(applyingId)}
                            onClick={() => void apply(record)}
                          >
                            {t('common.apply')}
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            icon={<Trash2 size={14} aria-hidden="true" />}
                            disabled={busy || Boolean(applyingId)}
                            onClick={() => {
                              setDeleteError('');
                              setDeleting(record);
                            }}
                          >
                            {t('common.delete')}
                          </Button>
                        </>
                      ) : isFacility && canEnterConfig ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<Pencil size={14} aria-hidden="true" />}
                          onClick={() => onEnterConfig(record.recordId)}
                        >
                          {t('common.edit')}
                        </Button>
                      ) : null}
                      {isFacility && !canManage && !canEnterConfig ? <span className="fac-muted">—</span> : null}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setDeleting(null);
            setDeleteError('');
          }
        }}
        title={t('applicationsPage.configRecordDeleteTitle')}
        description={
          deleting
            ? t('applicationsPage.configRecordDeleteDescription', { domain: deleting.domain.domain || deleting.recordId, version: deleting.version })
            : undefined
        }
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={busy}
        onConfirm={() => void confirmDelete()}
      >
        <div className="fac-stack">
          <p className="fac-muted">{t('applicationsPage.configRecordDeleteImpact')}</p>
          {deleteError ? <InfoBar tone="danger">{deleteError}</InfoBar> : null}
        </div>
      </ConfirmDialog>
    </SectionCard>
  );
}

/* ------------------------------------------------------------------------- */
/* DNS sync tab                                                              */
/* ------------------------------------------------------------------------- */

function DnsTab({
  config,
  canManage,
  onReload,
}: {
  config: ReverseProxyConfig;
  canManage: boolean;
  onReload: () => Promise<void>;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [busy, setBusy] = useState('');
  const [takeover, setTakeover] = useState<{ domain: string; ack: boolean } | null>(null);

  const rows = (config.domains ?? []).filter((domain) => Boolean((domain.domain ?? '').trim()));

  async function retry(domain: string) {
    if (!canManage || busy) return;
    setBusy(domain);
    try {
      const res = await reverseProxyFacilityApi.syncDNS({ domains: [domain] });
      toast.success(t('applicationsPage.dnsSyncRetryAccepted', { taskId: res.taskId || '—' }));
      await onReload();
    } catch (err) {
      toast.error(errorText(err, t));
    } finally {
      setBusy('');
    }
  }

  async function confirmTakeover() {
    if (!takeover || !takeover.ack || busy) return;
    const domain = takeover.domain;
    setBusy(domain);
    try {
      const res = await reverseProxyFacilityApi.syncDNS({ domains: [domain], takeover: true, confirmTakeover: true });
      toast.success(t('applicationsPage.dnsSyncTakeoverAccepted', { taskId: res.taskId || '—' }));
      setTakeover(null);
      await onReload();
    } catch (err) {
      toast.error(errorText(err, t));
    } finally {
      setBusy('');
    }
  }

  return (
    <SectionCard title={t('applicationsPage.dnsSyncTitle')} description={t('applicationsPage.dnsTabHint')}>
      {rows.length === 0 ? (
        <EmptyState icon={<Globe size={22} aria-hidden="true" />} title={t('applicationsPage.configRecordEmpty')} description={t('applicationsPage.configRecordEmptyHint')} />
      ) : (
        <Table>
          <thead>
            <tr>
              <th scope="col">{t('applicationsPage.domain')}</th>
              <th scope="col">{t('applicationsPage.configRecordDns')}</th>
              <th scope="col">{t('applicationsPage.configRecordUpdatedAt')}</th>
              <th scope="col">{t('common.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((domain) => {
              const name = domain.domain;
              const entry = config.dnsSync?.[name];
              const state = entry?.state ?? 'unknown';
              const canRetry = state !== 'synced';
              const canTakeover = state === 'failed' || state === 'conflict';
              return (
                <tr key={name}>
                  <td>
                    <div className="fac-stack">
                      <strong>{name}</strong>
                      <span className="fac-muted">{t('applicationsPage.dnsSyncSource.facility')}</span>
                    </div>
                  </td>
                  <td>
                    <div className="fac-stack">
                      <Badge tone={dnsTone(state)}>{dnsLabel(state, t)}</Badge>
                      {entry?.error ? <span className="fac-rp-error">{entry.error}</span> : null}
                    </div>
                  </td>
                  <td>{formatWhen(entry?.updatedAt)}</td>
                  <td>
                    {canManage ? (
                      <div className="fac-actions">
                        {canRetry ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={<RefreshCw size={14} aria-hidden="true" />}
                            loading={busy === name}
                            disabled={Boolean(busy)}
                            onClick={() => void retry(name)}
                          >
                            {t('applicationsPage.dnsSyncRetry')}
                          </Button>
                        ) : null}
                        {canTakeover ? (
                          <Button
                            size="sm"
                            variant="danger"
                            icon={<RotateCcw size={14} aria-hidden="true" />}
                            disabled={Boolean(busy)}
                            onClick={() => setTakeover({ domain: name, ack: false })}
                          >
                            {t('applicationsPage.dnsSyncTakeover')}
                          </Button>
                        ) : null}
                        {!canRetry && !canTakeover ? <span className="fac-muted">—</span> : null}
                      </div>
                    ) : (
                      <span className="fac-muted">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}

      <ConfirmDialog
        open={takeover !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setTakeover(null);
        }}
        title={t('applicationsPage.confirm.dnsTakeover.title')}
        description={takeover ? t('applicationsPage.confirm.dnsTakeover.description', { domain: takeover.domain }) : undefined}
        confirmLabel={t('applicationsPage.dnsSyncTakeover')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={Boolean(busy)}
        onConfirm={() => void confirmTakeover()}
      >
        <div className="fac-stack">
          <p className="fac-muted">{takeover ? t('applicationsPage.confirm.dnsTakeover.impact', { domain: takeover.domain }) : ''}</p>
          <Checkbox
            checked={takeover?.ack ?? false}
            disabled={Boolean(busy)}
            onChange={(event) => setTakeover((prev) => (prev ? { ...prev, ack: event.target.checked } : prev))}
            label={t('applicationsPage.confirm.dnsTakeover.checkbox')}
          />
        </div>
      </ConfirmDialog>
    </SectionCard>
  );
}

/* ------------------------------------------------------------------------- */
/* Settings + entrance-proxy image tab                                       */
/* ------------------------------------------------------------------------- */

interface SettingsDraft {
  httpPortMode: 'serve' | 'redirect';
  hstsEnabled: boolean;
  hstsMaxAge: string;
  hstsIncludeSubDomains: boolean;
  hstsPreload: boolean;
  imageAutoUpdateEnabled: boolean;
  imageUpdateIntervalSeconds: string;
  serviceTokenOfflineGraceSeconds: string;
  serverTokens: 'on' | 'off';
  clientMaxBodySize: string;
  tlsMinVersion: '1.2' | '1.3';
  customHttpDirectives: string;
  securityHeadersEnabled: boolean;
  xContentTypeOptions: string;
  xFrameOptions: string;
  referrerPolicy: string;
  permissionsPolicy: string;
  contentSecurityPolicy: string;
  rateLimitEnabled: boolean;
  rateLimitRps: string;
  rateLimitBurst: string;
  rateLimitMaxConns: string;
  realIpEnabled: boolean;
  realIpHeader: string;
  realIpRecursive: boolean;
  trustedProxiesText: string;
  ipAccessMode: IpAccessMode;
  ipAccessEntriesText: string;
}

function parseLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function settingsFromConfig(settings?: FacilitySettings): SettingsDraft {
  return {
    httpPortMode: settings?.httpPortMode === 'redirect' ? 'redirect' : 'serve',
    hstsEnabled: settings?.hsts?.enabled === true,
    hstsMaxAge: String(settings?.hsts?.maxAgeSeconds ?? 31536000),
    hstsIncludeSubDomains: settings?.hsts?.includeSubDomains === true,
    hstsPreload: settings?.hsts?.preload === true,
    imageAutoUpdateEnabled: settings?.imageAutoUpdateEnabled !== false,
    imageUpdateIntervalSeconds: String(settings?.imageUpdateIntervalSeconds ?? 0),
    serviceTokenOfflineGraceSeconds: String(settings?.serviceTokenOfflineGraceSeconds ?? 0),
    serverTokens: settings?.serverTokens === 'on' ? 'on' : 'off',
    clientMaxBodySize: (settings?.clientMaxBodySize ?? '50m').trim() || '50m',
    tlsMinVersion: settings?.tlsMinVersion === '1.3' ? '1.3' : '1.2',
    customHttpDirectives: formatCustomDirectives(settings?.customHttpDirectives ?? []),
    securityHeadersEnabled: settings?.securityHeaders?.enabled === true,
    xContentTypeOptions: settings?.securityHeaders?.xContentTypeOptions ?? 'nosniff',
    xFrameOptions: settings?.securityHeaders?.xFrameOptions ?? 'SAMEORIGIN',
    referrerPolicy: settings?.securityHeaders?.referrerPolicy ?? 'strict-origin-when-cross-origin',
    permissionsPolicy: settings?.securityHeaders?.permissionsPolicy ?? '',
    contentSecurityPolicy: settings?.securityHeaders?.contentSecurityPolicy ?? '',
    rateLimitEnabled: settings?.rateLimit?.enabled === true,
    rateLimitRps: String(settings?.rateLimit?.requestsPerSecond ?? 0),
    rateLimitBurst: String(settings?.rateLimit?.burst ?? 0),
    rateLimitMaxConns: String(settings?.rateLimit?.maxConnections ?? 0),
    realIpEnabled: settings?.realIp?.enabled === true,
    realIpHeader: settings?.realIp?.header || 'X-Forwarded-For',
    realIpRecursive: settings?.realIp?.recursive !== false,
    trustedProxiesText: (settings?.realIp?.trustedProxies ?? []).join('\n'),
    ipAccessMode: (settings?.ipAccess?.mode || 'off') as IpAccessMode,
    ipAccessEntriesText: (settings?.ipAccess?.entries ?? []).join('\n'),
  };
}

function SettingsTab({
  config,
  servers,
  canManage,
  onReload,
}: {
  config: ReverseProxyConfig;
  servers: ServerDto[];
  canManage: boolean;
  onReload: () => Promise<void>;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [draft, setDraft] = useState<SettingsDraft>(() => settingsFromConfig(config.settings));
  const [savedSig, setSavedSig] = useState(() => JSON.stringify(settingsFromConfig(config.settings)));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [imageBusy, setImageBusy] = useState<'' | 'check' | 'update' | 'rollback' | 'resume'>('');
  const [imageError, setImageError] = useState('');
  const [updateDialog, setUpdateDialog] = useState<{ ack: boolean } | null>(null);
  const [rollbackDialog, setRollbackDialog] = useState<{ ack: boolean } | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const savedSigRef = useRef(savedSig);
  savedSigRef.current = savedSig;

  useEffect(() => {
    const next = settingsFromConfig(config.settings);
    const nextSig = JSON.stringify(next);
    if (JSON.stringify(draftRef.current) === savedSigRef.current) setDraft(next);
    setSavedSig(nextSig);
  }, [config.settings]);

  const dirty = JSON.stringify(draft) !== savedSig;
  useReportDirty(dirty);
  const image: ProxyImageState | undefined = config.image;
  const gatewayIds = config.deploymentServers ?? [];
  const imageServerIds = image?.servers?.length ? image.servers.map((item) => item.serverId) : gatewayIds;

  function patch(next: Partial<SettingsDraft>) {
    setDraft((prev) => ({ ...prev, ...next }));
    setFormError('');
  }

  function validateDraft(value: SettingsDraft): Record<string, string> {
    const next: Record<string, string> = {};
    const intervalRaw = value.imageUpdateIntervalSeconds.trim();
    const interval = /^\d+$/.test(intervalRaw) ? Number(intervalRaw) : NaN;
    if (!Number.isInteger(interval) || interval < 0 || interval > 600) {
      next.imageUpdateIntervalSeconds = 'applicationsPage.facilitySettings.imageUpdateIntervalSecondsInvalid';
    }
    const serviceGraceRaw = value.serviceTokenOfflineGraceSeconds.trim();
    const serviceGrace = /^\d+$/.test(serviceGraceRaw) ? Number(serviceGraceRaw) : NaN;
    if (!Number.isInteger(serviceGrace) || serviceGrace < 0 || serviceGrace > 3600) {
      next.serviceTokenOfflineGraceSeconds = 'applicationsPage.facilitySettings.serviceTokenOfflineGraceSecondsInvalid';
    }
    const maxAgeRaw = value.hstsMaxAge.trim();
    if (!/^\d+$/.test(maxAgeRaw)) next.hstsMaxAge = 'applicationsPage.facilitySettings.hstsMaxAgeInvalid';
    if (!isValidNginxClientMaxBodySize(value.clientMaxBodySize.trim())) {
      next.clientMaxBodySize = 'applicationsPage.facilitySettings.clientMaxBodySizeInvalid';
    }
    const directives = validateCustomDirectives(parseCustomDirectivesText(value.customHttpDirectives), 'http');
    if (directives.errors.length) {
      const first = directives.errors[0];
      next.customHttpDirectives = t('applicationsPage.customDirectives.lineError', { line: first.line, message: t(first.key) });
    }
    return next;
  }

  async function saveSettings() {
    if (!canManage || saving) return;
    const nextErrors = validateDraft(draft);
    setErrors(nextErrors);
    setFormError('');
    if (Object.keys(nextErrors).length) return;
    const directives = validateCustomDirectives(parseCustomDirectivesText(draft.customHttpDirectives), 'http');
    const payload: FacilitySettingsSaveInput = {
      ...(typeof config.settings?.version === 'number' ? { version: config.settings.version } : {}),
      httpPortMode: draft.httpPortMode,
      hsts: {
        enabled: draft.hstsEnabled,
        maxAgeSeconds: Number(draft.hstsMaxAge.trim() || '0'),
        includeSubDomains: draft.hstsIncludeSubDomains,
        preload: draft.hstsEnabled && draft.hstsIncludeSubDomains ? draft.hstsPreload : false,
      },
      imageAutoUpdateEnabled: draft.imageAutoUpdateEnabled,
      imageUpdateIntervalSeconds: Number(draft.imageUpdateIntervalSeconds.trim()),
      serviceTokenOfflineGraceSeconds: Number(draft.serviceTokenOfflineGraceSeconds.trim()),
      customHttpDirectives: directives.normalized,
      serverTokens: draft.serverTokens,
      clientMaxBodySize: draft.clientMaxBodySize.trim(),
      tlsMinVersion: draft.tlsMinVersion,
      securityHeaders: {
        enabled: draft.securityHeadersEnabled,
        xContentTypeOptions: draft.xContentTypeOptions,
        xFrameOptions: draft.xFrameOptions,
        referrerPolicy: draft.referrerPolicy,
        permissionsPolicy: draft.permissionsPolicy.trim(),
        contentSecurityPolicy: draft.contentSecurityPolicy.trim(),
      },
      rateLimit: {
        enabled: draft.rateLimitEnabled,
        requestsPerSecond: Number(draft.rateLimitRps.trim() || '0') || 0,
        burst: Number(draft.rateLimitBurst.trim() || '0') || 0,
        maxConnections: Number(draft.rateLimitMaxConns.trim() || '0') || 0,
      },
      realIp: {
        enabled: draft.realIpEnabled,
        header: draft.realIpHeader,
        recursive: draft.realIpRecursive,
        trustedProxies: parseLines(draft.trustedProxiesText),
      },
      ipAccess: {
        mode: draft.ipAccessMode,
        entries: parseLines(draft.ipAccessEntriesText),
      },
      threatDetection: config.settings?.threatDetection,
    };
    setSaving(true);
    try {
      await reverseProxyFacilityApi.saveSettings(payload);
      setSavedSig(JSON.stringify(draft));
      toast.success(t('applicationsPage.facilitySettingsSaved'));
      await onReload();
    } catch (err) {
      setFormError(errorText(err, t));
    } finally {
      setSaving(false);
    }
  }

  async function checkImage() {
    if (!canManage || imageBusy) return;
    setImageBusy('check');
    setImageError('');
    try {
      const res = await reverseProxyFacilityApi.checkImage();
      toast.success(
        res.taskId
          ? t('applicationsPage.facilityImage.checkAccepted', { taskId: res.taskId })
          : t('applicationsPage.facilityImage.checkAcceptedWithoutId'),
      );
      await onReload();
    } catch (err) {
      setImageError(errorText(err, t));
    } finally {
      setImageBusy('');
    }
  }

  async function confirmUpdate() {
    if (!canManage || imageBusy || !updateDialog?.ack) return;
    setImageBusy('update');
    setImageError('');
    try {
      const res = await reverseProxyFacilityApi.updateImage({ serverIds: imageServerIds, confirm: true });
      toast.success(
        res.taskId
          ? t('applicationsPage.facilityImage.updateAccepted', { taskId: res.taskId })
          : t('applicationsPage.facilityImage.updateAcceptedWithoutId'),
      );
      setUpdateDialog(null);
      await onReload();
    } catch (err) {
      setImageError(errorText(err, t));
    } finally {
      setImageBusy('');
    }
  }

  async function confirmRollback() {
    if (!canManage || imageBusy || !rollbackDialog?.ack) return;
    setImageBusy('rollback');
    setImageError('');
    try {
      const res = await reverseProxyFacilityApi.rollbackImage({ serverIds: imageServerIds, confirm: true });
      if (res.skipped) {
        toast.info(t('applicationsPage.facilityImage.rollbackSkipped'));
      } else {
        toast.success(
          res.taskId
            ? t('applicationsPage.facilityImage.rollbackAccepted', { taskId: res.taskId })
            : t('applicationsPage.facilityImage.rollbackAcceptedWithoutId'),
        );
      }
      setRollbackDialog(null);
      await onReload();
    } catch (err) {
      setImageError(errorText(err, t));
    } finally {
      setImageBusy('');
    }
  }

  async function resumeImage() {
    if (!canManage || imageBusy) return;
    setImageBusy('resume');
    setImageError('');
    try {
      await reverseProxyFacilityApi.resumeImage(imageServerIds);
      toast.success(t('applicationsPage.facilityImage.resumeAccepted'));
      await onReload();
    } catch (err) {
      setImageError(errorText(err, t));
    } finally {
      setImageBusy('');
    }
  }

  const imagePaused = Boolean(image?.pinned || image?.autoUpdatePaused);
  const rollbackAvailable = Boolean(image?.previousDigest || image?.servers?.some((item) => item.previousDigest));
  const errorOf = (key: string) => (errors[key] ? t(errors[key]) : undefined);

  return (
    <div className="fac-stack">
      <SectionCard
        title={t('applicationsPage.facilityImage.title')}
        description={t('applicationsPage.facilityImage.hint')}
        actions={
          <div className="fac-actions">
            <Button
              size="sm"
              variant="secondary"
              icon={<RefreshCw size={14} aria-hidden="true" />}
              loading={imageBusy === 'check'}
              disabled={!canManage || Boolean(imageBusy)}
              onClick={() => void checkImage()}
            >
              {t('applicationsPage.facilityImage.check')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<Save size={14} aria-hidden="true" />}
              disabled={!canManage || Boolean(imageBusy) || !image}
              onClick={() => setUpdateDialog({ ack: false })}
            >
              {t('applicationsPage.facilityImage.update')}
            </Button>
          </div>
        }
      >
        <div className="fac-stack">
          {imageError ? <InfoBar tone="danger">{imageError}</InfoBar> : null}
          {!image ? (
            <InfoBar tone="info">{t('applicationsPage.facilityImage.unavailable')}</InfoBar>
          ) : (
            <>
              <div className="fac-rp-card">
                <div className="fac-rp-card__head">
                  <div className="fac-rp-inline">
                    <strong>{t('applicationsPage.facilityImage.reference')}</strong>
                    <code className="fac-rp-code">{image.reference || '—'}</code>
                  </div>
                  <Badge tone={imageStatusTone(image.status)}>{imageStatusLabel(image.status, t)}</Badge>
                </div>
                <dl className="fac-rp-kv">
                  <dt>{t('applicationsPage.facilityImage.runningDigest')}</dt>
                  <dd title={image.observedDigest || undefined}>{shortDigest(image.observedDigest)}</dd>
                  <dt>{t('applicationsPage.facilityImage.targetDigest')}</dt>
                  <dd title={image.targetDigest || undefined}>{shortDigest(image.targetDigest)}</dd>
                  <dt>{t('applicationsPage.facilityImage.previousDigest')}</dt>
                  <dd title={image.previousDigest || undefined}>{shortDigest(image.previousDigest)}</dd>
                  <dt>{t('applicationsPage.facilityImage.nginxVersion')}</dt>
                  <dd>{image.imageVersion || '—'}</dd>
                  <dt>{t('applicationsPage.facilityImage.updateAvailable')}</dt>
                  <dd>
                    {image.updateAvailable === true
                      ? t('applicationsPage.facilityImage.updateAvailableYes')
                      : image.updateAvailable === false
                        ? t('applicationsPage.facilityImage.updateAvailableNo')
                        : '—'}
                  </dd>
                  <dt>{t('applicationsPage.facilityImage.checkedAt')}</dt>
                  <dd>{formatWhen(image.checkedAt)}</dd>
                </dl>
                {image.pinned || image.autoUpdatePaused ? (
                  <InfoBar tone="warning" title={image.pinned ? t('applicationsPage.facilityImage.pinnedHint') : t('applicationsPage.facilityImage.autoUpdatePausedHint')}>
                    {typeof image.autoUpdateFailures === 'number' && image.autoUpdateFailures > 0 ? (
                      <span>
                        {t('applicationsPage.facilityImage.failureCount', { count: image.autoUpdateFailures })}
                        {image.autoUpdateSkipReason ? ` — ${image.autoUpdateSkipReason}` : ''}
                      </span>
                    ) : null}
                  </InfoBar>
                ) : null}
                {image.lastError ? <InfoBar tone="danger">{image.lastError}</InfoBar> : null}
                <div className="fac-actions">
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<RotateCcw size={14} aria-hidden="true" />}
                    disabled={!canManage || Boolean(imageBusy) || !rollbackAvailable}
                    title={!rollbackAvailable ? t('applicationsPage.facilityImage.rollbackUnavailable') : undefined}
                    onClick={() => setRollbackDialog({ ack: false })}
                  >
                    {t('applicationsPage.facilityImage.rollback')}
                  </Button>
                  {imagePaused ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Play size={14} aria-hidden="true" />}
                      loading={imageBusy === 'resume'}
                      disabled={!canManage || Boolean(imageBusy)}
                      onClick={() => void resumeImage()}
                    >
                      {t('applicationsPage.facilityImage.resume')}
                    </Button>
                  ) : null}
                </div>
                {!rollbackAvailable ? <p className="fac-muted">{t('applicationsPage.facilityImage.rollbackUnavailable')}</p> : null}
              </div>

              <Switch
                checked={draft.imageAutoUpdateEnabled}
                onChange={(checked) => patch({ imageAutoUpdateEnabled: checked })}
                label={t('applicationsPage.facilityImage.autoUpdate')}
                description={t('applicationsPage.facilityImage.autoUpdateHint')}
                disabled={!canManage || saving}
              />

              {image.servers?.length ? (
                <Table>
                  <thead>
                    <tr>
                      <th scope="col">{t('applicationsPage.gatewayNodes')}</th>
                      <th scope="col">{t('applicationsPage.facilityImage.statusLabel')}</th>
                      <th scope="col">{t('applicationsPage.facilityImage.runningDigest')}</th>
                      <th scope="col">{t('applicationsPage.facilityImage.targetDigest')}</th>
                      <th scope="col">{t('applicationsPage.facilityImage.nginxVersion')}</th>
                      <th scope="col">{t('applicationsPage.facilityImage.checkedAt')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {image.servers.map((item) => (
                      <tr key={item.serverId}>
                        <td>
                          <strong>{item.serverName || serverName(servers, item.serverId)}</strong>
                        </td>
                        <td>
                          <div className="fac-stack">
                            <Badge tone={imageStatusTone(item.status)}>{imageStatusLabel(item.status, t)}</Badge>
                            {item.lastError ? <span className="fac-rp-error">{item.lastError}</span> : null}
                            {typeof item.autoUpdateFailures === 'number' && item.autoUpdateFailures > 0 ? (
                              <span className="fac-muted">{t('applicationsPage.facilityImage.failureCount', { count: item.autoUpdateFailures })}</span>
                            ) : null}
                            {item.autoUpdatePaused && item.autoUpdateSkipReason ? <span className="fac-muted">{item.autoUpdateSkipReason}</span> : null}
                          </div>
                        </td>
                        <td title={item.observedDigest || undefined}>{shortDigest(item.observedDigest)}</td>
                        <td title={item.targetDigest || undefined}>{shortDigest(item.targetDigest)}</td>
                        <td>{item.imageVersion || '—'}</td>
                        <td>{formatWhen(item.checkedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              ) : (
                <p className="fac-muted">{t('facilityDiagnostics.noNodes')}</p>
              )}
            </>
          )}
        </div>
      </SectionCard>

      <SectionCard title={t('applicationsPage.facilitySettings.title')} description={t('applicationsPage.facilitySettings.hint')}>
        <div className="fac-stack">
          {formError ? <InfoBar tone="danger">{formError}</InfoBar> : null}
          <div className="fac-form-grid fac-form-grid--two">
            <FormField label={t('applicationsPage.facilitySettings.httpPortMode')} hint={t('applicationsPage.facilitySettings.httpPortModeHint')}>
              <Select
                value={draft.httpPortMode}
                disabled={!canManage || saving}
                onChange={(event) => patch({ httpPortMode: event.target.value === 'redirect' ? 'redirect' : 'serve' })}
                options={[
                  { value: 'serve', label: t('applicationsPage.facilitySettings.httpPortModeServe') },
                  { value: 'redirect', label: t('applicationsPage.facilitySettings.httpPortModeRedirect') },
                ]}
              />
            </FormField>
            <FormField
              label={t('applicationsPage.facilitySettings.imageUpdateIntervalSeconds')}
              hint={t('applicationsPage.facilitySettings.imageUpdateIntervalSecondsHint')}
              error={errorOf('imageUpdateIntervalSeconds')}
            >
              <Input
                type="number"
                min={0}
                max={600}
                step={1}
                value={draft.imageUpdateIntervalSeconds}
                invalid={Boolean(errors.imageUpdateIntervalSeconds)}
                disabled={!canManage || saving}
                onChange={(event) => patch({ imageUpdateIntervalSeconds: event.target.value })}
                inputMode="numeric"
              />
            </FormField>
            <FormField
              label={t('applicationsPage.facilitySettings.serviceTokenOfflineGraceSeconds')}
              hint={t('applicationsPage.facilitySettings.serviceTokenOfflineGraceSecondsHint')}
              error={errorOf('serviceTokenOfflineGraceSeconds')}
            >
              <Input
                type="number"
                min={0}
                max={3600}
                step={1}
                value={draft.serviceTokenOfflineGraceSeconds}
                invalid={Boolean(errors.serviceTokenOfflineGraceSeconds)}
                disabled={!canManage || saving}
                onChange={(event) => patch({ serviceTokenOfflineGraceSeconds: event.target.value })}
                inputMode="numeric"
              />
            </FormField>
            <FormField label={t('applicationsPage.facilitySettings.serverTokens')} hint={t('applicationsPage.facilitySettings.serverTokensHint')}>
              <Select
                value={draft.serverTokens}
                disabled={!canManage || saving}
                onChange={(event) => patch({ serverTokens: event.target.value === 'on' ? 'on' : 'off' })}
                options={[
                  { value: 'off', label: t('applicationsPage.facilitySettings.serverTokensOff') },
                  { value: 'on', label: t('applicationsPage.facilitySettings.serverTokensOn') },
                ]}
              />
            </FormField>
            <FormField
              label={t('applicationsPage.facilitySettings.clientMaxBodySize')}
              hint={t('applicationsPage.facilitySettings.clientMaxBodySizeHint')}
              error={errorOf('clientMaxBodySize')}
            >
              <Input
                value={draft.clientMaxBodySize}
                placeholder={t('applicationsPage.facilitySettings.clientMaxBodySizePlaceholder')}
                invalid={Boolean(errors.clientMaxBodySize)}
                disabled={!canManage || saving}
                onChange={(event) => patch({ clientMaxBodySize: event.target.value })}
              />
            </FormField>
            <FormField label={t('applicationsPage.facilitySettings.tlsMinVersion')} hint={t('applicationsPage.facilitySettings.tlsMinVersionHint')}>
              <Select
                value={draft.tlsMinVersion}
                disabled={!canManage || saving}
                onChange={(event) => patch({ tlsMinVersion: event.target.value === '1.3' ? '1.3' : '1.2' })}
                options={[
                  { value: '1.2', label: t('applicationsPage.facilitySettings.tlsMinVersion12') },
                  { value: '1.3', label: t('applicationsPage.facilitySettings.tlsMinVersion13') },
                ]}
              />
            </FormField>
            <FormField label={t('applicationsPage.facilitySettings.hsts')} hint={t('applicationsPage.facilitySettings.hstsHint')}>
              <div className="fac-stack">
                <Switch
                  checked={draft.hstsEnabled}
                  onChange={(checked) => patch({ hstsEnabled: checked })}
                  label={t('applicationsPage.facilitySettings.hsts')}
                  disabled={!canManage || saving}
                />
                <div className="fac-form-grid fac-form-grid--two">
                  <FormField label={t('applicationsPage.facilitySettings.hstsMaxAge')} error={errorOf('hstsMaxAge')}>
                    <Input
                      value={draft.hstsMaxAge}
                      invalid={Boolean(errors.hstsMaxAge)}
                      disabled={!canManage || saving || !draft.hstsEnabled}
                      onChange={(event) => patch({ hstsMaxAge: event.target.value })}
                      inputMode="numeric"
                    />
                  </FormField>
                  <Switch
                    checked={draft.hstsIncludeSubDomains}
                    onChange={(checked) => patch({ hstsIncludeSubDomains: checked, ...(checked ? {} : { hstsPreload: false }) })}
                    label={t('applicationsPage.facilitySettings.hstsIncludeSubDomains')}
                    disabled={!canManage || saving || !draft.hstsEnabled}
                  />
                  <Switch
                    checked={draft.hstsPreload}
                    onChange={(checked) => patch({ hstsPreload: checked })}
                    label={t('proxySecurity.settings.hstsPreload')}
                    description={t('proxySecurity.settings.hstsPreloadHint')}
                    disabled={!canManage || saving || !draft.hstsEnabled || !draft.hstsIncludeSubDomains}
                  />
                </div>
              </div>
            </FormField>
          </div>

          <div className="fac-rp-card">
            <div className="fac-rp-card__head">
              <strong>{t('proxySecurity.settings.headersTitle')}</strong>
              <Switch
                checked={draft.securityHeadersEnabled}
                onChange={(checked) => patch({ securityHeadersEnabled: checked })}
                label={t('proxySecurity.settings.headersEnabled')}
                disabled={!canManage || saving}
              />
            </div>
            <p className="fac-muted">{t('proxySecurity.settings.headersHint')}</p>
            {draft.securityHeadersEnabled ? (
              <div className="fac-form-grid fac-form-grid--two">
                <FormField label={t('proxySecurity.settings.xcto')}>
                  <Select
                    value={draft.xContentTypeOptions}
                    disabled={!canManage || saving}
                    onChange={(event) => patch({ xContentTypeOptions: event.target.value })}
                    options={[
                      { value: '', label: t('proxySecurity.settings.optionOff') },
                      { value: 'nosniff', label: 'nosniff' },
                    ]}
                  />
                </FormField>
                <FormField label={t('proxySecurity.settings.xfo')}>
                  <Select
                    value={draft.xFrameOptions}
                    disabled={!canManage || saving}
                    onChange={(event) => patch({ xFrameOptions: event.target.value })}
                    options={[
                      { value: '', label: t('proxySecurity.settings.optionOff') },
                      { value: 'SAMEORIGIN', label: 'SAMEORIGIN' },
                      { value: 'DENY', label: 'DENY' },
                    ]}
                  />
                </FormField>
                <FormField label={t('proxySecurity.settings.referrerPolicy')}>
                  <Select
                    value={draft.referrerPolicy}
                    disabled={!canManage || saving}
                    onChange={(event) => patch({ referrerPolicy: event.target.value })}
                    options={[
                      { value: '', label: t('proxySecurity.settings.optionOff') },
                      { value: 'strict-origin-when-cross-origin', label: 'strict-origin-when-cross-origin' },
                      { value: 'no-referrer', label: 'no-referrer' },
                      { value: 'same-origin', label: 'same-origin' },
                      { value: 'strict-origin', label: 'strict-origin' },
                    ]}
                  />
                </FormField>
                <FormField label={t('proxySecurity.settings.permissionsPolicy')}>
                  <Input
                    value={draft.permissionsPolicy}
                    placeholder="geolocation=(), microphone=()"
                    disabled={!canManage || saving}
                    onChange={(event) => patch({ permissionsPolicy: event.target.value })}
                  />
                </FormField>
                <FormField label={t('proxySecurity.settings.csp')}>
                  <Input
                    value={draft.contentSecurityPolicy}
                    placeholder="default-src 'self'"
                    disabled={!canManage || saving}
                    onChange={(event) => patch({ contentSecurityPolicy: event.target.value })}
                  />
                </FormField>
              </div>
            ) : null}
          </div>

          <div className="fac-rp-card">
            <div className="fac-rp-card__head">
              <strong>{t('proxySecurity.settings.rateLimitTitle')}</strong>
              <Switch
                checked={draft.rateLimitEnabled}
                onChange={(checked) => patch({ rateLimitEnabled: checked })}
                label={t('proxySecurity.settings.rateLimitEnabled')}
                disabled={!canManage || saving}
              />
            </div>
            <p className="fac-muted">{t('proxySecurity.settings.rateLimitHint')}</p>
            {draft.rateLimitEnabled ? (
              <div className="fac-form-grid fac-form-grid--two">
                <FormField label={t('proxySecurity.settings.rps')}>
                  <Input
                    type="number"
                    min={0}
                    max={100000}
                    value={draft.rateLimitRps}
                    disabled={!canManage || saving}
                    onChange={(event) => patch({ rateLimitRps: event.target.value })}
                  />
                </FormField>
                <FormField label={t('proxySecurity.settings.burst')}>
                  <Input
                    type="number"
                    min={0}
                    max={100000}
                    value={draft.rateLimitBurst}
                    disabled={!canManage || saving}
                    onChange={(event) => patch({ rateLimitBurst: event.target.value })}
                  />
                </FormField>
                <FormField label={t('proxySecurity.settings.maxConns')}>
                  <Input
                    type="number"
                    min={0}
                    max={10000}
                    value={draft.rateLimitMaxConns}
                    disabled={!canManage || saving}
                    onChange={(event) => patch({ rateLimitMaxConns: event.target.value })}
                  />
                </FormField>
              </div>
            ) : null}
          </div>

          <div className="fac-rp-card">
            <div className="fac-rp-card__head">
              <strong>{t('proxySecurity.settings.realIpTitle')}</strong>
              <Switch
                checked={draft.realIpEnabled}
                onChange={(checked) => patch({ realIpEnabled: checked })}
                label={t('proxySecurity.settings.realIpEnabled')}
                disabled={!canManage || saving}
              />
            </div>
            <p className="fac-muted">{t('proxySecurity.settings.realIpHint')}</p>
            {draft.realIpEnabled ? (
              <div className="fac-stack">
                <div className="fac-form-grid fac-form-grid--two">
                  <FormField label={t('proxySecurity.settings.realIpHeader')}>
                    <Select
                      value={draft.realIpHeader}
                      disabled={!canManage || saving}
                      onChange={(event) => patch({ realIpHeader: event.target.value })}
                      options={[
                        { value: 'X-Forwarded-For', label: 'X-Forwarded-For' },
                        { value: 'CF-Connecting-IP', label: 'CF-Connecting-IP' },
                        { value: 'X-Real-IP', label: 'X-Real-IP' },
                        { value: 'True-Client-IP', label: 'True-Client-IP' },
                      ]}
                    />
                  </FormField>
                  <Switch
                    checked={draft.realIpRecursive}
                    onChange={(checked) => patch({ realIpRecursive: checked })}
                    label={t('proxySecurity.settings.realIpRecursive')}
                    disabled={!canManage || saving}
                  />
                </div>
                <FormField label={t('proxySecurity.settings.trustedProxies')} hint={t('proxySecurity.settings.trustedProxiesHint')}>
                  <textarea
                    className="fac-rp-textarea"
                    rows={4}
                    spellCheck={false}
                    value={draft.trustedProxiesText}
                    placeholder={t('proxySecurity.settings.trustedProxiesPlaceholder')}
                    disabled={!canManage || saving}
                    onChange={(event) => patch({ trustedProxiesText: event.target.value })}
                  />
                </FormField>
              </div>
            ) : null}
          </div>

          <div className="fac-rp-card">
            <div className="fac-rp-card__head">
              <strong>{t('proxySecurity.settings.ipAccessTitle')}</strong>
            </div>
            <p className="fac-muted">{t('proxySecurity.settings.ipAccessHint')}</p>
            <FormField label={t('proxySecurity.settings.ipAccessMode')}>
              <Select
                value={draft.ipAccessMode}
                disabled={!canManage || saving}
                onChange={(event) => patch({ ipAccessMode: event.target.value as IpAccessMode })}
                options={[
                  { value: 'off', label: t('proxySecurity.settings.ipAccessOff') },
                  { value: 'allowlist', label: t('proxySecurity.settings.ipAccessAllowlist') },
                  { value: 'denylist', label: t('proxySecurity.settings.ipAccessDenylist') },
                ]}
              />
            </FormField>
            {draft.ipAccessMode === 'allowlist' || draft.ipAccessMode === 'denylist' ? (
              <FormField label={t('proxySecurity.settings.ipAccessEntries')}>
                <textarea
                  className="fac-rp-textarea"
                  rows={4}
                  spellCheck={false}
                  value={draft.ipAccessEntriesText}
                  placeholder={t('proxySecurity.settings.ipAccessPlaceholder')}
                  disabled={!canManage || saving}
                  onChange={(event) => patch({ ipAccessEntriesText: event.target.value })}
                />
              </FormField>
            ) : null}
          </div>

          <FormField
            label={t('applicationsPage.customDirectives.httpTitle')}
            hint={t('applicationsPage.customDirectives.hint')}
            error={errorOf('customHttpDirectives')}
          >
            <textarea
              className="fac-rp-textarea"
              rows={5}
              spellCheck={false}
              value={draft.customHttpDirectives}
              placeholder={t('applicationsPage.customDirectives.placeholder')}
              aria-invalid={Boolean(errors.customHttpDirectives)}
              disabled={!canManage || saving}
              onChange={(event) => patch({ customHttpDirectives: event.target.value })}
            />
          </FormField>
          <p className="fac-muted">{t('applicationsPage.customDirectives.httpDescription')}</p>

          {!canManage ? <p className="fac-muted fac-readonly">{t('facilitiesPage.permissionDenied.manage')}</p> : null}
          <div className="fac-actions">
            <Button
              variant="primary"
              icon={<Save size={14} aria-hidden="true" />}
              loading={saving}
              disabled={!canManage || saving || !dirty}
              onClick={() => void saveSettings()}
            >
              {t('common.save')}
            </Button>
          </div>
        </div>
      </SectionCard>

      <ConfirmDialog
        open={updateDialog !== null}
        onOpenChange={(open) => {
          if (!open && !imageBusy) setUpdateDialog(null);
        }}
        title={t('applicationsPage.facilityImage.updateConfirmTitle')}
        description={t('applicationsPage.facilityImage.updateConfirmDescription', { reference: image?.reference || '—' })}
        confirmLabel={t('applicationsPage.facilityImage.update')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={imageBusy === 'update'}
        onConfirm={() => void confirmUpdate()}
      >
        <div className="fac-stack">
          <p className="fac-muted">{t('applicationsPage.facilityImage.updateConfirmImpact')}</p>
          <Checkbox
            checked={updateDialog?.ack ?? false}
            disabled={imageBusy === 'update'}
            onChange={(event) => setUpdateDialog((prev) => (prev ? { ...prev, ack: event.target.checked } : prev))}
            label={t('applicationsPage.facilityImage.updateConfirmCheckbox')}
          />
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={rollbackDialog !== null}
        onOpenChange={(open) => {
          if (!open && !imageBusy) setRollbackDialog(null);
        }}
        title={t('applicationsPage.facilityImage.rollbackConfirmTitle')}
        description={t('applicationsPage.facilityImage.rollbackConfirmDescription', { reference: image?.reference || '—' })}
        confirmLabel={t('applicationsPage.facilityImage.rollback')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={imageBusy === 'rollback'}
        onConfirm={() => void confirmRollback()}
      >
        <div className="fac-stack">
          <p className="fac-muted">{t('applicationsPage.facilityImage.rollbackConfirmImpact')}</p>
          <Checkbox
            checked={rollbackDialog?.ack ?? false}
            disabled={imageBusy === 'rollback'}
            onChange={(event) => setRollbackDialog((prev) => (prev ? { ...prev, ack: event.target.checked } : prev))}
            label={t('applicationsPage.facilityImage.rollbackConfirmCheckbox')}
          />
        </div>
      </ConfirmDialog>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* Page shell                                                                */
/* ------------------------------------------------------------------------- */

export function ReverseProxyFacility({ configure }: { configure: boolean }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const permissions = useSessionStore((state) => state.permissions);
  const hasFacilityPermission = permissions.includes('facilities.manage');
  // Detail views remain read-only for configuration edits, but gateway sync is
  // an explicit recovery action and must stay reachable from the normal view.
  const canManage = configure && hasFacilityPermission;
  const canSync = hasFacilityPermission;

  const rawTab = searchParams.get('tab');
  const tab: RpTab = RP_TABS.includes(rawTab as RpTab) ? (rawTab as RpTab) : 'proxy';
  // The single-record editor is URL state so reloads and browser Back
  // round-trip: open pushes `editRecord`/`newRecord`, close replaces it away (FAC F-03).
  const editRecordParam = searchParams.get('editRecord');
  const newRecordParam = searchParams.get('newRecord') === '1';
  const editor = newRecordParam ? { recordId: '' } : editRecordParam ? { recordId: editRecordParam } : null;
  const editorOpen = editor !== null;
  const guard = useUnsavedGuard({ fallbackPath: '/applications/facility-apps/reverse-proxy' });

  const [config, setConfig] = useState<ReverseProxyConfig | null>(null);
  const [plane, setPlane] = useState<ReverseProxyConfig | null>(null);
  const [records, setRecords] = useState<ConfigRecord[]>([]);
  const [servers, setServers] = useState<ServerDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const wasEditing = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(
    async (silent = false) => {
      if (inFlight.current) return;
      inFlight.current = true;
      if (!silent) {
        setLoading(true);
        setLoadError('');
      }
      try {
        const [nextConfig, nextRecords] = await Promise.all([
          reverseProxyFacilityApi.getConfig(),
          reverseProxyFacilityApi.listConfigRecords().catch(() => null),
        ]);
        if (!mounted.current) return;
        setConfig(nextConfig);
        setPlane(nextConfig);
        if (Array.isArray(nextRecords)) setRecords(nextRecords);
      } catch (err) {
        if (!mounted.current) return;
        if (!silent) setLoadError(errorText(err, t));
      } finally {
        inFlight.current = false;
        if (mounted.current && !silent) setLoading(false);
      }
    },
    [t],
  );

  useEffect(() => {
    void load();
    let cancelled = false;
    serversApi
      .list()
      .then((list) => {
        if (!cancelled && mounted.current) setServers(Array.isArray(list) ? list : []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [load]);

  const hasPendingDns = useMemo(
    () => Boolean(config?.domains?.some((domain) => config.dnsSync?.[domain.domain]?.state === 'pending')),
    [config],
  );

  // UI-FAC-004: poll DNS state while any domain is pending, but stop while a
  // single record is being edited or once nothing is pending.
  useEffect(() => {
    if (editorOpen || !hasPendingDns) return;
    const timer = window.setInterval(() => {
      if (inFlight.current) return;
      inFlight.current = true;
      reverseProxyFacilityApi
        .getConfig()
        .then((next) => {
          if (mounted.current) {
            setConfig(next);
            setPlane(next);
          }
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight.current = false;
        });
    }, 3000);
    return () => window.clearInterval(timer);
  }, [editorOpen, hasPendingDns]);

  function setTab(next: RpTab) {
    const params = new URLSearchParams(searchParams);
    params.set('tab', next);
    setSearchParams(params, { replace: true });
  }

  function openEditor(recordId: string) {
    const params = new URLSearchParams(searchParams);
    params.delete('editRecord');
    params.delete('newRecord');
    if (recordId) params.set('editRecord', recordId);
    else params.set('newRecord', '1');
    setSearchParams(params, { replace: false });
  }

  const closeEditor = useCallback(() => {
    const params = new URLSearchParams(searchParams);
    params.delete('editRecord');
    params.delete('newRecord');
    setSearchParams(params, { replace: true });
  }, [searchParams, setSearchParams]);

  function enterConfigMode(recordId?: string) {
    const params = new URLSearchParams();
    params.set('tab', 'configs');
    if (recordId) params.set('editRecord', recordId);
    navigate(`/applications/facility-apps/reverse-proxy/config?${params.toString()}`);
  }

  const reload = useCallback(async () => {
    await load(true);
  }, [load]);

  // Refresh the list whenever the editor closes (close button or browser Back).
  useEffect(() => {
    if (wasEditing.current && !editorOpen) void load(true);
    wasEditing.current = editorOpen;
  }, [editorOpen, load]);

  if (editor) {
    if (!config) return null;
    return (
      <RecordEditor
        key={`${editor.recordId || '__new__'}:${config.version}:${config.updatedAt}`}
        recordId={editor.recordId}
        config={config}
        servers={servers}
        onClose={closeEditor}
        onSaved={(message) => {
          toast.success(message);
          closeEditor();
        }}
      />
    );
  }

  const headerActions = (
    <div className="fac-actions">
      {!configure ? (
        <Button
          size="sm"
          variant="secondary"
          icon={<Settings2 size={14} aria-hidden="true" />}
          onClick={() => navigate(`/applications/facility-apps/reverse-proxy/config?tab=${tab}`)}
        >
          {t('facilitiesPage.reverseProxy.enterConfigMode')}
        </Button>
      ) : null}
      <Button
        size="sm"
        variant="ghost"
        icon={<RefreshCw size={14} aria-hidden="true" />}
        loading={loading}
        onClick={() => void load()}
      >
        {t('common.refresh')}
      </Button>
    </div>
  );

  return (
    <FacilityLayout
      title={t('applicationsPage.gatewayEditor')}
      description={t('applicationsPage.gatewayEditorDescription')}
      actions={headerActions}
      fill
      closeOnBackdrop={!configure}
      guard={guard}
    >
      {loading && !config ? (
        <LoadingBlock label={t('common.loading')} />
      ) : loadError && !config ? (
        <LoadError message={loadError} onRetry={() => void load()} />
      ) : config ? (
        <div className="fac-rp-tabs">
          <Tabs
            ariaLabel={t('applicationsPage.gatewayEditor')}
            value={tab}
            onChange={(value) => guard.guard(() => setTab(value as RpTab))}
            tabs={[
              { value: 'proxy', label: t(TAB_KEYS.proxy), icon: <Server size={15} aria-hidden="true" /> },
              { value: 'configs', label: t(TAB_KEYS.configs), icon: <Globe size={15} aria-hidden="true" />, badge: records.length || undefined },
              {
                value: 'dns',
                label: t(TAB_KEYS.dns),
                icon: <Activity size={15} aria-hidden="true" />,
                badge: hasPendingDns ? '…' : undefined,
              },
              { value: 'security', label: t(TAB_KEYS.security), icon: <Shield size={15} aria-hidden="true" /> },
              { value: 'settings', label: t(TAB_KEYS.settings), icon: <Settings2 size={15} aria-hidden="true" /> },
            ]}
          />
          {/* The facility dialog body clips overflow on desktop; each active tab
              owns its own vertical scroll so tall content (security, settings,
              many config records) stays reachable while the tab bar stays put. */}
          <div className="fac-scroll fac-rp-tab-panel">
            {tab === 'proxy' ? (
              <ProxyTab
                key={config.version}
                config={config}
                plane={plane}
                servers={servers}
                canManage={canManage}
                canSync={canSync}
                onReload={reload}
              />
            ) : null}
            {tab === 'configs' ? (
              <ConfigsTab
                config={config}
                records={records}
                canManage={canManage}
                canEnterConfig={hasFacilityPermission}
                onReload={reload}
                onEdit={(recordId) => openEditor(recordId)}
                onAdd={() => openEditor('')}
                onEnterConfig={enterConfigMode}
              />
            ) : null}
            {tab === 'dns' ? <DnsTab config={config} canManage={canSync} onReload={reload} /> : null}
            {tab === 'security' ? <ReverseProxySecurityTab config={config} canManage={canManage} onReload={reload} /> : null}
            {tab === 'settings' ? <SettingsTab config={config} servers={servers} canManage={canManage} onReload={reload} /> : null}
          </div>
        </div>
      ) : null}
      {guard.dialog}
    </FacilityLayout>
  );
}

export default ReverseProxyFacility;
