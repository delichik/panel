import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Activity,
  Download,
  FileText,
  History,
  MoreHorizontal,
  Pencil,
  Play,
  PowerOff,
  RefreshCcw,
  ScrollText,
  Trash2,
  Upload,
  UploadCloud,
} from '@/icons';
import { applicationsApi } from '@/api/applications';
import { serversApi } from '@/api/servers';
import { saveBlobDownload } from '@/api/download';
import { eventsPath, logsPath } from '@/api/activityReference';
import type { ApplicationDto, ApplicationFile, ApplicationRuntime, ApplicationRuntimeInstance, Diagnostic, LifecycleOperation } from '@/types/applications';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  EmptyState,
  FormField,
  IconButton,
  InfoBar,
  Menu,
  PropertyList,
  Select,
  Skeleton,
  StatusBadge,
  Switch,
  Table,
  Tabs,
  useToast,
  type MenuItem,
} from '@/components/ui';
import { useErrorDialog } from '@/components/ui/errorDialog';
import { AppErrorInfoBar, AppErrorText } from './AppErrorNotice';
import {
  instanceStatusLabel,
  operationStageLabel,
  operationStatusLabel,
  operationTypeLabel,
  runtimeStatusLabel,
} from './statusText';
import { useI18n } from '@/i18n';
import { useMediaQuery } from '@/hooks';
import { useSessionStore } from '@/stores/session';
import { formatDateTime } from '@/utils/datetime';
import {
  applicationNodeCounts,
  applicationOperationStatus,
  applicationPlanningError,
  applicationRestoreTarget,
  applicationRuntimePollDelay,
  applicationStatus,
  draftFromApplication,
  hasBlockingDiagnostic,
  instanceOperationStatus,
  saveInputFromDraft,
  shouldPollApplicationRuntime,
  statusTone,
  type AppDetailTab,
} from './model';
import { ContainerFileBrowser } from './ContainerFileBrowser';
import { ApplicationLogsDialog } from './ApplicationLogsDialog';

const DETAIL_TABS: AppDetailTab[] = ['runtime', 'routes', 'files', 'containerFiles', 'data'];
const ACTIVE_OPERATION_STATUSES = new Set(['pending', 'queued', 'running', 'waiting', 'deploying', 'failed_retryable', 'execution_monitoring']);

function asTab(value: string | null): AppDetailTab {
  return value && (DETAIL_TABS as string[]).includes(value) ? (value as AppDetailTab) : 'runtime';
}

function dashboardOperationLink(appId: string, operation?: LifecycleOperation | null): string {
  if (!operation) return eventsPath({ resourceType: 'application', resourceId: appId });
  return eventsPath({
    resourceType: 'application',
    resourceId: appId,
    operationId: operation.operationId || operation.id,
    executionId: operation.executionId || operation.taskId,
  });
}

function operationDiagnosticsLink(operation?: LifecycleOperation | null): string {
  return logsPath({
    operationId: operation?.operationId || operation?.id,
    executionId: operation?.executionId || operation?.taskId,
    level: 'info,warning,error',
  });
}

function diagnosticDetailText(item: Diagnostic, t: (key: string, params?: Record<string, string | number>) => string): string {
  const details = item.details ?? {};
  const parts: string[] = [];
  const domain = typeof details.domain === 'string' ? details.domain : '';
  const path = typeof details.path === 'string' ? details.path : '';
  const assetName = typeof details.assetName === 'string' ? details.assetName : '';
  const serverId = typeof details.serverId === 'string' ? details.serverId : '';
  if (domain) parts.push(`${t('appsUi.detail.domain')}: ${domain}`);
  if (path) parts.push(`${t('appsUi.detail.path')}: ${path}`);
  if (assetName) parts.push(`${t('applicationsPage.assetReferenceName')}: ${assetName}`);
  if (serverId) parts.push(`${t('applicationsPage.server')}: ${serverId}`);
  return parts.length ? ` — ${parts.join(' · ')}` : '';
}

/** Inline list of diagnostics; each entry is one semantic InfoBar. */
export function ApplicationsDiagnosticsList({ items, emptyText = '' }: { items: Diagnostic[]; emptyText?: string }) {
  const { t } = useI18n();
  return (
    <div className="apps-diagnostics">
      {items.map((item, index) => (
        <InfoBar key={`${item.code}-${item.field ?? ''}-${index}`} tone={item.severity === 'error' ? 'danger' : item.severity === 'info' ? 'info' : 'warning'}>
          {item.field && item.code !== 'validation' ? `${item.field}: ` : ''}
          {item.message}
          {diagnosticDetailText(item, t)}
        </InfoBar>
      ))}
      {!items.length ? <p className="apps-muted-text">{emptyText || t('applicationsPage.noDiagnostics')}</p> : null}
    </div>
  );
}

function OperationSummary({ appId, operation }: { appId: string; operation: LifecycleOperation }) {
  const { t } = useI18n();
  const monitoring = operation.status === 'execution_monitoring';
  const verifying = !operation.stage && ACTIVE_OPERATION_STATUSES.has(operation.status);
  const statusText = monitoring
    ? t('appsUi.runtime.monitoring')
    : verifying
      ? t('appsUi.runtime.verifying')
      : operationStatusLabel(operation.status, t) || '—';
  return (
    <div className="apps-operation">
      <div className="apps-operation__head">
        <Badge tone={monitoring ? 'info' : statusTone(instanceOperationStatus({ operation }))}>
          {statusText}
        </Badge>
        {operation.type ? <span className="apps-operation__type">{operationTypeLabel(operation.type, t)}</span> : null}
        {operation.stage ? <span className="apps-mono-text">{operationStageLabel(operation.stage, t)}</span> : null}
        <Link className="apps-link" to={dashboardOperationLink(appId, operation)}>
          <Activity size={13} aria-hidden="true" /> {t('appsUi.detail.viewOperation')}
        </Link>
        <Link className="apps-link" to={operationDiagnosticsLink(operation)}>
          <ScrollText size={13} aria-hidden="true" /> {t('appsUi.detail.viewLogs')}
        </Link>
      </div>
      <dl className="apps-operation__meta">
        {operation.attempt !== undefined && operation.attempt !== null ? (
          <div><dt>{t('appsUi.runtime.attempt')}</dt><dd>{operation.attempt}</dd></div>
        ) : null}
        {operation.nextRunAt ? (
          <div><dt>{t('appsUi.runtime.nextRunAt')}</dt><dd>{formatDateTime(operation.nextRunAt, '—')}</dd></div>
        ) : null}
        {operation.errorCode ? <div><dt>{t('appsUi.runtime.errorCode')}</dt><dd className="apps-mono-text">{operation.errorCode}</dd></div> : null}
        {operation.errorClass ? <div><dt>{t('appsUi.runtime.errorClass')}</dt><dd className="apps-mono-text">{operation.errorClass}</dd></div> : null}
        {operation.monitorReasonCode ? <div><dt>{t('appsUi.runtime.monitorReason')}</dt><dd className="apps-mono-text">{operation.monitorReasonCode}</dd></div> : null}
        {operation.evidenceDeadlineAt ? <div><dt>{t('appsUi.runtime.evidenceDeadline')}</dt><dd>{formatDateTime(operation.evidenceDeadlineAt, '—')}</dd></div> : null}
        {operation.graceDeadlineAt ? <div><dt>{t('appsUi.runtime.graceDeadline')}</dt><dd>{formatDateTime(operation.graceDeadlineAt, '—')}</dd></div> : null}
      </dl>
      {operation.error || operation.errorDetail ? (
        <AppErrorInfoBar error={[operation.error, operation.errorDetail]} />
      ) : null}
    </div>
  );
}

function RuntimeInstanceCard({ appId, instance }: { appId: string; instance: ApplicationRuntimeInstance }) {
  const { t } = useI18n();
  const operation = instance.operation;
  const instanceStatus = instance.status || instance.state || '';
  const operationStatus = operation ? instanceOperationStatus(instance) : '';
  const statusKey = operationStatus || instanceStatus;
  const displayStatus = operation
    ? (operation.status === 'execution_monitoring' ? t('appsUi.runtime.monitoring') : operationStatusLabel(operationStatus || instanceStatus, t) || '—')
    : instanceStatusLabel(instanceStatus, t) || '—';
  return (
    <article className="apps-instance-card" data-testid="runtime-instance-card">
      <header className="apps-instance-card__head">
        <div className="apps-instance-card__title">
          <span className="apps-instance-card__node">{instance.serverName || instance.serverId || '—'}</span>
          <span className="apps-instance-card__container" title={instance.containerName || instance.containerId || ''}>
            {instance.containerName || instance.containerId || instance.instanceId || instance.id || '—'}
          </span>
        </div>
        <Badge tone={operation?.status === 'execution_monitoring' ? 'info' : statusTone(statusKey)}>{displayStatus}</Badge>
      </header>
      <dl className="apps-instance-card__meta">
        <div><dt>{t('appsUi.runtime.container')}</dt><dd className="apps-mono-text">{instance.containerName || instance.containerId || '—'}</dd></div>
        <div><dt>{t('appsUi.runtime.generation')}</dt><dd>{instance.desiredGeneration != null ? `${instance.observedGeneration ?? '?'} / ${instance.desiredGeneration}` : '—'}</dd></div>
        <div><dt>{t('appsUi.runtime.image')}</dt><dd className="apps-mono-text" title={instance.image || ''}>{instance.image || '—'}</dd></div>
        <div><dt>{t('appsUi.runtime.updatedAt')}</dt><dd>{instance.updatedAt ? formatDateTime(instance.updatedAt, '—') : '—'}</dd></div>
      </dl>
      {instance.lastError ? <AppErrorInfoBar error={instance.lastError} /> : null}
      {operation ? <OperationSummary appId={appId} operation={operation} /> : null}
    </article>
  );
}

function RoutesTab({ app, serverNames }: { app: ApplicationDto; serverNames: Record<string, string> }) {
  const { t } = useI18n();
  const routes = app.reverseProxy ?? [];
  if (!routes.length) {
    return <EmptyState icon={<Activity size={20} />} title={t('applicationsPage.noRoutes')} description={t('applicationsPage.noRoutesHint')} />;
  }
  const serverLabel = (id: string) => serverNames[id] || id;
  return (
    <div className="apps-route-grid">
      {routes.map((rule, index) => (
        <section className="apps-card" key={`${rule.domain}-${index}`}>
          <header className="apps-card__head">
            <div className="apps-card__title">
              <h3>{rule.domain || '—'}</h3>
              <span className="apps-muted-text">→ :{rule.targetPort || '—'}</span>
            </div>
            <div className="apps-badge-row">
              {rule.httpsEnabled !== false ? <Badge tone="success">HTTPS</Badge> : <Badge tone="neutral">HTTP</Badge>}
              {rule.http2Enabled !== false ? <Badge tone="neutral">HTTP/2</Badge> : null}
              {rule.http3Enabled === true ? <Badge tone="neutral">HTTP/3</Badge> : null}
              {rule.anyAccess?.enabled ? <Badge tone="info">{t('applicationsPage.anyAccess')}</Badge> : null}
            </div>
          </header>
          <dl className="apps-route-meta">
            <div>
              <dt>{t('applicationsPage.originServers', { count: (rule.originServerIds ?? []).length })}</dt>
              <dd>
                {(rule.originServerIds ?? []).length
                  ? rule.originServerIds.map(serverLabel).join(', ')
                  : t('appsUi.detail.derivedOrigins')}
              </dd>
            </div>
            {rule.httpPortMode ? <div><dt>{t('appsUi.detail.httpPortMode')}</dt><dd>{rule.httpPortMode}</dd></div> : null}
            {rule.clientMaxBodySize ? <div><dt>client_max_body_size</dt><dd className="apps-mono-text">{rule.clientMaxBodySize}</dd></div> : null}
            {rule.anyAccess?.enabled ? (
              <div><dt>{t('applicationsPage.loadBalancingStrategy')}</dt><dd>{rule.anyAccess.strategy || 'round_robin'}</dd></div>
            ) : null}
          </dl>
          <div className="apps-card__section">
            <h4 className="apps-card__subtitle">{t('appsUi.detail.paths')}</h4>
            {rule.paths?.length ? (
              <ul className="apps-path-list">
                {rule.paths.map((path, pathIndex) => {
                  const options = path.options;
                  return (
                    <li key={`${path.path}-${pathIndex}`} className="apps-path-item">
                      <code className="apps-path-item__path">{path.path || '/'}</code>
                      {options ? (
                        <div className="apps-path-item__chips">
                          {options.gzipMode && options.gzipMode !== 'inherit' ? <Badge tone="neutral">gzip: {options.gzipMode}</Badge> : null}
                          {options.webSocketMode && options.webSocketMode !== 'off' ? <Badge tone="neutral">ws: {options.webSocketMode}</Badge> : null}
                          {options.clientMaxBodySizeMb ? <Badge tone="neutral">body: {options.clientMaxBodySizeMb} MB</Badge> : null}
                          {options.connectTimeoutSeconds ? <Badge tone="neutral">connect: {options.connectTimeoutSeconds}s</Badge> : null}
                          {options.readTimeoutSeconds ? <Badge tone="neutral">read: {options.readTimeoutSeconds}s</Badge> : null}
                          {options.sendTimeoutSeconds ? <Badge tone="neutral">send: {options.sendTimeoutSeconds}s</Badge> : null}
                          {(options.requestHeaders?.length ?? 0) > 0 ? <Badge tone="neutral">{t('applicationsPage.requestHeaders')}: {options.requestHeaders!.length}</Badge> : null}
                          {(options.responseHeaders?.length ?? 0) > 0 ? <Badge tone="neutral">{t('applicationsPage.responseHeaders')}: {options.responseHeaders!.length}</Badge> : null}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : <p className="apps-muted-text">{t('applicationsPage.noPathsHint')}</p>}
            {rule.customServerDirectives?.length ? (
              <div className="apps-directive-preview">
                <span className="apps-muted-text">{t('appsUi.detail.customDirectives')}</span>
                <code>{rule.customServerDirectives.join('\n')}</code>
              </div>
            ) : null}
          </div>
        </section>
      ))}
    </div>
  );
}

export interface ApplicationDetailViewProps {
  applicationId: string;
  onBack: () => void;
  onOpenEdit: (applicationId: string) => void;
  onMutated?: () => void;
}

/**
 * Application detail card dialog (UI-APP-002/003/004/005/006/008/009/010/011/024).
 * Owns the tab state in the URL, runtime polling, lifecycle actions and the
 * persistent-data / delete workflows.
 */
export function ApplicationDetailView({ applicationId, onBack, onOpenEdit, onMutated }: ApplicationDetailViewProps) {
  const { t } = useI18n();
  const toast = useToast();
  const notifyError = useErrorDialog();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = asTab(searchParams.get('tab'));

  const canEdit = useSessionCan('applications.edit');
  const canDeploy = useSessionCan('applications.deploy');
  const narrowActions = useMediaQuery('(max-width: 639.98px)');

  const [app, setApp] = useState<ApplicationDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(true);
  const [detailError, setDetailError] = useState('');
  const [runtime, setRuntime] = useState<ApplicationRuntime | null>(null);
  const [runtimeLoading, setRuntimeLoading] = useState(false);
  const [runtimeError, setRuntimeError] = useState('');
  const [files, setFiles] = useState<ApplicationFile[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState('');
  const [serverNames, setServerNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  const [logsOpen, setLogsOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteDetail, setDeleteDetail] = useState<ApplicationDto | null>(null);
  const [deletePersistent, setDeletePersistent] = useState(false);
  const [deleteAcknowledge, setDeleteAcknowledge] = useState(false);
  const [stopOpen, setStopOpen] = useState(false);
  const [downloadingData, setDownloadingData] = useState(false);
  const [dataServerId, setDataServerId] = useState('');
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [restoreAcknowledge, setRestoreAcknowledge] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const appSeq = useRef(0);
  const runtimeSeq = useRef(0);
  const filesSeq = useRef(0);
  const runtimeRef = useRef<ApplicationRuntime | null>(null);
  runtimeRef.current = runtime;
  const pollCountRef = useRef(0);
  const pollStartRef = useRef(0);
  const restoreInputRef = useRef<HTMLInputElement>(null);

  const loadDetail = useCallback(async (silent = false) => {
    const seq = ++appSeq.current;
    if (!silent) {
      setDetailLoading(true);
      setDetailError('');
    }
    try {
      const result = await applicationsApi.get(applicationId);
      if (seq !== appSeq.current) return;
      setApp(result);
      setDetailError('');
    } catch (err) {
      if (seq !== appSeq.current) return;
      setDetailError(err instanceof Error ? err.message : t('applicationsPage.loadFailed'));
    } finally {
      if (seq === appSeq.current) setDetailLoading(false);
    }
  }, [applicationId, t]);

  const loadFiles = useCallback(async (silent = false) => {
    const seq = ++filesSeq.current;
    if (!silent) {
      setFilesLoading(true);
      setFilesError('');
    }
    try {
      const result = await applicationsApi.listFiles(applicationId);
      if (seq !== filesSeq.current) return;
      setFiles(result ?? []);
      setFilesError('');
    } catch (err) {
      if (seq !== filesSeq.current) return;
      setFilesError(err instanceof Error ? err.message : t('common.loadFailed'));
    } finally {
      if (seq === filesSeq.current) setFilesLoading(false);
    }
  }, [applicationId, t]);

  const loadRuntime = useCallback(async (silent = false) => {
    const seq = ++runtimeSeq.current;
    if (!silent) {
      setRuntimeLoading(true);
      setRuntimeError('');
    }
    try {
      const result = await applicationsApi.runtime(applicationId);
      if (seq !== runtimeSeq.current) return;
      setRuntime(result);
      setRuntimeError('');
    } catch (err) {
      if (seq !== runtimeSeq.current) return;
      setRuntimeError(err instanceof Error ? err.message : t('applicationsPage.runtimeUnavailable'));
      if (!silent) setRuntime(null);
    } finally {
      if (seq === runtimeSeq.current) setRuntimeLoading(false);
    }
  }, [applicationId, t]);

  useEffect(() => {
    // Reset everything when the selected application changes so stale runtime /
    // errors from the previous application never render.
    appSeq.current += 1;
    runtimeSeq.current += 1;
    filesSeq.current += 1;
    pollCountRef.current = 0;
    pollStartRef.current = 0;
    setApp(null);
    setRuntime(null);
    setFiles([]);
    setDetailError('');
    setRuntimeError('');
    setFilesError('');
    setLogsOpen(false);
    setDeleteOpen(false);
    setRestoreOpen(false);
    setRestoreFile(null);
    setDataServerId('');
    setBusy('');
    void loadDetail();
    void loadRuntime();
    void loadFiles();
  }, [applicationId, loadDetail, loadRuntime, loadFiles]);

  useEffect(() => {
    let cancelled = false;
    serversApi.list({}).then((list) => {
      if (cancelled) return;
      const map: Record<string, string> = {};
      for (const server of list ?? []) map[server.id] = server.name || server.id;
      setServerNames(map);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Auto-select the single persistent data node; multi-node requires an explicit choice.
  useEffect(() => {
    const nodes = app?.persistentServers ?? [];
    setDataServerId((current) => (current && nodes.includes(current) ? current : nodes.length === 1 ? nodes[0] : ''));
  }, [app?.persistentServers]);

  // Bounded background polling: active instance operations or planning errors.
  // At most 24 polls / 2 minutes, aligned with the earliest nextRunAt, paused
  // while the document is hidden.
  useEffect(() => {
    if (!runtime || !shouldPollApplicationRuntime(runtime)) {
      if (!runtime) {
        pollCountRef.current = 0;
        pollStartRef.current = 0;
      }
      return;
    }
    if (pollCountRef.current === 0) pollStartRef.current = Date.now();
    if (pollCountRef.current >= 24 || Date.now() - pollStartRef.current > 120_000) return;
    let timer: number | undefined;
    const schedule = () => {
      if (document.hidden) return;
      timer = window.setTimeout(() => {
        if (document.hidden) return;
        pollCountRef.current += 1;
        void loadRuntime(true);
      }, applicationRuntimePollDelay(runtime));
    };
    schedule();
    const onVisibility = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
      if (!document.hidden) schedule();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [runtime, loadRuntime]);

  const reloadAll = useCallback(async () => {
    await Promise.all([loadDetail(true), loadRuntime(true), loadFiles(true)]);
  }, [loadDetail, loadRuntime, loadFiles]);

  function changeTab(next: string) {
    setSearchParams((prev) => {
      const nextParams = new URLSearchParams(prev);
      if (next === 'runtime') nextParams.delete('tab');
      else nextParams.set('tab', next);
      return nextParams;
    });
  }

  async function runOperation(name: string, fn: () => Promise<{ operationId?: string; taskId?: string; deploymentId?: string; noChange?: boolean }>, successKey: string) {
    setBusy(name);
    try {
      const result = await fn();
      if (result?.noChange) {
        toast.info(t('appsUi.deploy.noChange'));
      } else {
        const id = result?.operationId || result?.deploymentId || result?.taskId || '';
        toast.success(id ? t(successKey, { id }) : t(`${successKey}Noop`));
      }
      onMutated?.();
    } catch (err) {
      notifyError(t('appsUi.action.failed'), err);
    } finally {
      await reloadAll();
      setBusy('');
    }
  }

  async function changeAutoUpdate(next: boolean) {
    if (!app || busy) return;
    setBusy('autoUpdate');
    let sessionId = '';
    try {
      const input = { ...saveInputFromDraft(draftFromApplication(app)), autoUpdateEnabled: next };
      const session = await applicationsApi.beginEditSession(app.id);
      sessionId = session.id;
      const patched = await applicationsApi.patchEditSession(session.id, session.revision, input);
      const preview = await applicationsApi.previewEditSession(session.id, patched.revision);
      if (hasBlockingDiagnostic(preview.diagnostics)) {
        await applicationsApi.discardEditSession(session.id).catch(() => {});
        sessionId = '';
        notifyError(t('appsUi.autoUpdate.blocked'), undefined);
        return;
      }
      const committed = await applicationsApi.commitEditSession(patched, preview);
      sessionId = '';
      setApp(committed.application);
      onMutated?.();
      toast.success(t('v3.common.saved'));
    } catch (err) {
      if (sessionId) await applicationsApi.discardEditSession(sessionId).catch(() => {});
      notifyError(t('appsUi.autoUpdate.failed'), err);
    } finally {
      setBusy('');
    }
  }

  async function requestDelete() {
    if (busy) return;
    setBusy('delete-prepare');
    try {
      // Re-read the full detail before showing the confirmation so persistent
      // data state is authoritative; a failed reload never opens the dialog.
      const detail = await applicationsApi.get(applicationId);
      setDeleteDetail(detail);
      setDeletePersistent(Boolean(detail.hasPersistentData));
      setDeleteAcknowledge(false);
      setDeleteOpen(true);
    } catch (err) {
      notifyError(t('appsUi.delete.prepareFailed'), err);
    } finally {
      setBusy('');
    }
  }

  async function confirmDelete() {
    if (!deleteDetail) return;
    setBusy('delete');
    try {
      if (!deleteAcknowledge) return;
      await applicationsApi.delete(applicationId, deletePersistent);
      toast.success(t('applicationsPage.deleted'));
      setDeleteOpen(false);
      onMutated?.();
      onBack();
    } catch (err) {
      notifyError(t('appsUi.delete.failed'), err);
    } finally {
      setBusy('');
    }
  }

  async function downloadPersistentData() {
    if (!app || !dataServerId) return;
    setDownloadingData(true);
    try {
      const result = await applicationsApi.downloadPersistentData(app.id, dataServerId);
      saveBlobDownload(result);
      toast.success(t('applicationsPage.downloadStarted'));
    } catch (err) {
      notifyError(t('appsUi.data.downloadFailed'), err);
    } finally {
      setDownloadingData(false);
    }
  }

  function pickRestoreFile(file: File | null) {
    if (!file) return;
    setRestoreFile(file);
    setRestoreAcknowledge(false);
    setRestoreOpen(true);
  }

  async function confirmRestore() {
    if (!app || !restoreFile || !restoreAcknowledge) return;
    setRestoring(true);
    try {
      const result = await applicationsApi.restorePersistentData(app.id, restoreFile);
      const id = (result as { operationId?: string; taskId?: string } | undefined)?.operationId || (result as { taskId?: string } | undefined)?.taskId || '';
      toast.success(id ? t('applicationsPage.restoreAccepted', { id }) : t('applicationsPage.restoreAcceptedWithoutId'));
      setRestoreOpen(false);
      setRestoreFile(null);
      if (restoreInputRef.current) restoreInputRef.current.value = '';
      onMutated?.();
    } catch (err) {
      notifyError(t('appsUi.data.restoreFailed'), err);
    } finally {
      setRestoring(false);
    }
  }

  const nodeCounts = useMemo(() => (app ? applicationNodeCounts(app, runtime) : { healthy: 0, abnormal: 0, deploying: 0 }), [app, runtime]);
  const planningError = app ? applicationPlanningError(app, runtime) : undefined;
  const instances = runtime?.instances ?? [];
  const dataNodes = app?.persistentServers ?? [];
  const persistent = Boolean(app?.hasPersistentData || app?.persistentPath);
  const restoreTarget = app ? applicationRestoreTarget(app, runtime, serverNames) : null;
  const restoreTargetText = restoreTarget?.kind === 'runtime'
    ? restoreTarget.label
      ? t('appsUi.data.restoreTargetRuntime', { node: restoreTarget.label })
      : t('appsUi.data.restoreTargetRuntimeUnknown')
    : restoreTarget?.kind === 'deployment'
      ? t('appsUi.data.restoreTargetDeployment', { node: restoreTarget.label })
      : t('appsUi.data.restoreTargetUnknown');

  const detailMoreItems: MenuItem[] = [];
  if (app && canDeploy) {
    detailMoreItems.push(
      {
        label: t('applicationsPage.disable'),
        icon: <PowerOff size={15} aria-hidden="true" />,
        disabled: !app.enabled || busy !== '',
        onSelect: () => setStopOpen(true),
      },
      {
        label: t('applicationsPage.updateImage'),
        icon: <UploadCloud size={15} aria-hidden="true" />,
        disabled: !app.imageUpdateAvailable || busy !== '',
        onSelect: () => void runOperation('image', () => applicationsApi.updateImage(applicationId), 'appsUi.image.accepted'),
      },
    );
  }
  if (app && canEdit) {
    detailMoreItems.push({
      label: t('v3.common.delete'),
      icon: <Trash2 size={15} aria-hidden="true" />,
      danger: true,
      separatorBefore: canDeploy,
      disabled: busy !== '',
      onSelect: () => void requestDelete(),
    });
  }
  // Narrow screens keep the topbar compact: secondary actions move into More
  // while the primary sync action stays inline.
  const secondaryItems: MenuItem[] = app
    ? [
        {
          label: t('v3.common.refresh'),
          icon: <RefreshCcw size={15} aria-hidden="true" />,
          disabled: busy !== '',
          onSelect: () => void reloadAll(),
        },
        {
          label: t('applicationsPage.logs'),
          icon: <ScrollText size={15} aria-hidden="true" />,
          onSelect: () => setLogsOpen(true),
        },
        {
          label: t('appsUi.detail.records'),
          icon: <History size={15} aria-hidden="true" />,
          onSelect: () => navigate(eventsPath({ resourceType: 'application', resourceId: app.id })),
        },
        ...(canEdit
          ? [
              {
                label: t('v3.common.edit'),
                icon: <Pencil size={15} aria-hidden="true" />,
                disabled: busy !== '',
                onSelect: () => onOpenEdit(applicationId),
              },
            ]
          : []),
      ]
    : [];
  const moreItems = narrowActions
    ? [...secondaryItems, ...detailMoreItems.map((item, index) => (index === 0 ? { ...item, separatorBefore: true } : item))]
    : detailMoreItems;
  const detailMoreLoading =
    busy === 'stop' || busy === 'image' || busy === 'delete-prepare' || (narrowActions && (detailLoading || runtimeLoading));

  const detailActions = app ? (
    <div className="apps-detail-actions">
      {!narrowActions ? (
        <>
          <Button size="sm" variant="secondary" icon={<RefreshCcw size={14} />} loading={detailLoading || runtimeLoading} onClick={() => void reloadAll()}>{t('v3.common.refresh')}</Button>
          <Button size="sm" variant="secondary" icon={<ScrollText size={14} />} onClick={() => setLogsOpen(true)}>{t('applicationsPage.logs')}</Button>
          <Button size="sm" variant="secondary" icon={<History size={14} />} onClick={() => navigate(eventsPath({ resourceType: 'application', resourceId: app.id }))}>
            {t('appsUi.detail.records')}
          </Button>
          {canEdit ? (
            <Button size="sm" variant="secondary" icon={<Pencil size={14} />} disabled={!canEdit} onClick={() => onOpenEdit(applicationId)}>{t('v3.common.edit')}</Button>
          ) : null}
        </>
      ) : null}
      {canDeploy ? (
        <Button size="sm" variant="primary" icon={<Play size={14} />} loading={busy === 'deploy'} disabled={!canDeploy || busy !== ''} onClick={() => void runOperation('deploy', () => applicationsApi.deploy(applicationId), 'appsUi.deploy.accepted')}>{t('applicationsPage.sync')}</Button>
      ) : null}
      {moreItems.length ? (
        <Menu
          trigger={
            <IconButton
              label={`${t('ui.moreActions')} ${app.name}`}
              icon={<MoreHorizontal size={16} aria-hidden="true" />}
              variant="secondary"
              size="sm"
              disabled={busy !== ''}
              loading={detailMoreLoading}
            />
          }
          items={moreItems}
          align="end"
          ariaLabel={`${t('ui.moreActions')} ${app.name}`}
        />
      ) : null}
    </div>
  ) : null;

  const tabItems = app ? [
    { value: 'runtime', label: t('applicationsPage.runtime') },
    { value: 'routes', label: t('applicationsPage.routes'), badge: app.reverseProxy?.length ? String(app.reverseProxy.length) : undefined },
    { value: 'files', label: t('applicationsPage.files'), badge: files.length ? String(files.length) : undefined },
    { value: 'containerFiles', label: t('applicationsPage.containerFiles') },
    { value: 'data', label: t('applicationsPage.persistentData') },
  ] : [];

  const dialogTitle = app ? (
    <span className="apps-title-row">
      <span className="apps-title-row__name">{app.name}</span>
      <StatusBadge status={applicationStatus(app, runtime)} domain="generic" label={app.enabled ? t('applicationsPage.status.enabled') : t('applicationsPage.status.disabled')} tone={app.enabled ? 'success' : 'neutral'} />
      {nodeCounts.healthy > 0 ? <Badge tone="success">{t('appsUi.bucket.healthy', { count: nodeCounts.healthy })}</Badge> : null}
      {nodeCounts.abnormal > 0 ? <Badge tone="danger">{t('appsUi.bucket.abnormal', { count: nodeCounts.abnormal })}</Badge> : null}
      {nodeCounts.deploying > 0 ? <Badge tone="warning">{t('appsUi.bucket.deploying', { count: nodeCounts.deploying })}</Badge> : null}
    </span>
  ) : t('routes.applications.title');

  const dialogDescription = app?.imageReference ? <code className="apps-mono-text">{app.imageReference}</code> : undefined;

  return (
    <>
      <Dialog
        variant="page"
        size="xl"
        bodyFlush
        closeOnBackdrop
        open
        onOpenChange={(next) => { if (!next) onBack(); }}
        title={dialogTitle}
        description={dialogDescription}
        closeLabel={t('common.close')}
        className="apps-detail-dialog"
      >
        {detailLoading && !app ? (
          <div className="apps-detail-scroll">
            <div className="apps-stack" aria-busy="true" aria-label={t('v3.common.loading')}>
              <Skeleton height={40} />
              <Skeleton height={140} />
              <Skeleton height={220} />
            </div>
          </div>
        ) : detailError && !app ? (
          <div className="apps-detail-scroll">
            <EmptyState
              title={t('common.loadFailed')}
              description={detailError}
              action={<Button variant="secondary" icon={<RefreshCcw size={14} />} loading={detailLoading} onClick={() => void loadDetail()}>{t('v3.common.retry')}</Button>}
            />
          </div>
        ) : app ? (
          <div className="apps-detail-body">
            <div className="apps-detail-topbar">
              <div className="apps-detail-topbar__tabs">
                <Tabs tabs={tabItems} value={tab} onChange={changeTab} ariaLabel={t('appsUi.detail.tabsLabel')} idPrefix="applications-tab" />
              </div>
              {detailActions}
            </div>
            <div className="apps-detail-scroll">
              <div className="apps-stack">
                {detailError ? (
                  <InfoBar tone="warning" closable onClose={() => setDetailError('')}>
                    <AppErrorText error={detailError} />
                  </InfoBar>
                ) : null}
                {planningError ? (
                  <InfoBar tone="danger" title={t('appsUi.detail.planningBlocked')}>
                    <div className="apps-inline-error">
                      <span>{planningError.message}</span>
                      <span className="apps-inline-error__actions">
                        <Link className="apps-link" to={eventsPath({ resourceType: 'application', resourceId: app.id, operationId: planningError.operationId })}>
                          <Activity size={13} aria-hidden="true" /> {t('appsUi.detail.viewOperation')}
                        </Link>
                        <Link className="apps-link" to={logsPath({ operationId: planningError.operationId, level: 'info,warning,error' })}>
                          <ScrollText size={13} aria-hidden="true" /> {t('appsUi.detail.viewLogs')}
                        </Link>
                      </span>
                    </div>
                  </InfoBar>
                ) : null}
                {app.reconcileStopped ? (
                  <InfoBar tone="warning" title={t('appsUi.detail.reconcileStopped')}>{t('applicationsPage.reconcileStoppedHint')}</InfoBar>
                ) : null}
                {app.lastError && !planningError ? (
                  <AppErrorInfoBar error={app.lastError} title={t('appsUi.detail.lastError')} />
                ) : null}

          {tab === 'runtime' ? (
            <section role="tabpanel" aria-labelledby="applications-tab-runtime" className="apps-tab-panel">
              <section className="apps-card apps-overview">
                <header className="apps-card__head">
                  <h2 className="apps-card__title-text">{t('appsUi.detail.overview')}</h2>
                  <div className="apps-autoupdate">
                    <Switch
                      checked={app.autoUpdateEnabled !== false}
                      disabled={!canEdit || busy !== ''}
                      label={t('appsUi.detail.autoUpdate')}
                      description={t('appsUi.detail.autoUpdateHint')}
                      onChange={(next) => void changeAutoUpdate(next)}
                    />
                  </div>
                </header>
                <PropertyList
                  columns={2}
                  items={[
                    { label: t('applicationsPage.image'), value: app.imageReference ? <code className="apps-mono-text">{app.imageReference}</code> : '—', wide: true },
                    { label: t('applicationsPage.namespace'), value: app.namespace || '—', mono: true },
                    { label: t('appsUi.detail.generation'), value: String(app.generation ?? '—') },
                    { label: t('appsUi.detail.deploymentTargets'), value: app.deploymentMode === 'all' ? t('applicationsPage.allServers') : (app.deploymentServers ?? []).map((id) => serverNames[id] || id).join(', ') || '—' },
                    { label: t('appsUi.detail.updatedAt'), value: formatDateTime(app.updatedAt, '—') },
                    { label: t('appsUi.detail.persistentPath'), value: app.persistentPath || '—', mono: true },
                    { label: t('appsUi.detail.backup'), value: app.backupEnabled ? t('appsUi.detail.enabledOn') : t('appsUi.detail.enabledOff') },
                  ]}
                />
              </section>
              {runtimeError ? (
                <EmptyState
                  title={t('applicationsPage.runtimeUnavailable')}
                  description={runtimeError}
                  action={<Button size="sm" variant="secondary" icon={<RefreshCcw size={14} />} loading={runtimeLoading} onClick={() => void loadRuntime()}>{t('v3.common.retry')}</Button>}
                />
              ) : runtimeLoading && !runtime ? (
                <div className="apps-stack" aria-busy="true"><Skeleton height={90} /><Skeleton height={150} /><Skeleton height={150} /></div>
              ) : (
                <>
                  <section className="apps-card">
                    <header className="apps-card__head">
                      <div className="apps-card__title">
                        <h2 className="apps-card__title-text">{t('appsUi.detail.runtimeSummary')}</h2>
                        {runtime?.status ? <Badge tone={statusTone(runtime.status)}>{runtimeStatusLabel(runtime.status, t)}</Badge> : null}
                        {runtime?.operation ? (
                          <Badge tone={runtime.operation.status === 'execution_monitoring' ? 'info' : statusTone(applicationOperationStatus(runtime))}>
                            {operationStatusLabel(applicationOperationStatus(runtime), t) || '—'}
                          </Badge>
                        ) : null}
                      </div>
                      <div className="apps-badge-row">
                        {nodeCounts.healthy > 0 ? <Badge tone="success">{t('appsUi.bucket.healthy', { count: nodeCounts.healthy })}</Badge> : null}
                        {nodeCounts.abnormal > 0 ? <Badge tone="danger">{t('appsUi.bucket.abnormal', { count: nodeCounts.abnormal })}</Badge> : null}
                        {nodeCounts.deploying > 0 ? <Badge tone="warning">{t('appsUi.bucket.deploying', { count: nodeCounts.deploying })}</Badge> : null}
                        {runtime?.observedAt ? <span className="apps-muted-text">{formatDateTime(runtime.observedAt, '')}</span> : null}
                      </div>
                    </header>
                    {runtime?.operation ? <OperationSummary appId={app.id} operation={runtime.operation} /> : null}
                    {runtime?.planningError ? (
                      <InfoBar tone="danger" title={t('appsUi.detail.planningBlocked')}>{runtime.planningError.message}</InfoBar>
                    ) : null}
                    {!runtime?.operation && !runtime?.planningError && !nodeCounts.healthy && !nodeCounts.abnormal && !nodeCounts.deploying ? (
                      <EmptyState compact title={t('applicationsPage.noRuntime')} description={t('applicationsPage.noRuntimeHint')} />
                    ) : null}
                  </section>

                  {instances.length ? (
                    <div className="apps-instance-grid">
                      {instances.map((instance, index) => (
                        <RuntimeInstanceCard key={instance.id || instance.instanceId || instance.containerName || index} appId={app.id} instance={instance} />
                      ))}
                    </div>
                  ) : (
                    <EmptyState title={t('applicationsPage.noInstances')} description={t('applicationsPage.noInstancesHint')} />
                  )}
                </>
              )}
            </section>
          ) : null}

          {tab === 'routes' ? (
            <section role="tabpanel" aria-labelledby="applications-tab-routes" className="apps-tab-panel">
              <RoutesTab app={app} serverNames={serverNames} />
            </section>
          ) : null}

          {tab === 'files' ? (
            <section role="tabpanel" aria-labelledby="applications-tab-files" className="apps-tab-panel">
              {filesError ? (
                <EmptyState
                  title={t('common.loadFailed')}
                  description={filesError}
                  action={<Button size="sm" variant="secondary" icon={<RefreshCcw size={14} />} loading={filesLoading} onClick={() => void loadFiles()}>{t('v3.common.retry')}</Button>}
                />
              ) : filesLoading && !files.length ? (
                <div className="apps-stack" aria-busy="true"><Skeleton height={38} /><Skeleton height={120} /></div>
              ) : !files.length ? (
                <EmptyState icon={<FileText size={20} />} title={t('applicationsPage.noFiles')} description={t('applicationsPage.noFilesHint')} />
              ) : (
                <Table density="sm" stickyHeader>
                  <thead>
                    <tr>
                      <th scope="col">{t('common.name')}</th>
                      <th scope="col">{t('applicationsPage.fileKind')}</th>
                      <th scope="col">{t('appsUi.files.size')}</th>
                      <th scope="col">{t('appsUi.files.updatedAt')}</th>
                      <th scope="col" className="apps-cell-right">{t('v3.common.actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {files.map((file) => (
                      <tr key={file.name}>
                        <td><span className="apps-file-name"><FileText size={14} aria-hidden="true" />{file.name}</span></td>
                        <td><Badge tone="neutral">{file.kind}</Badge></td>
                        <td className="apps-mono-cell">{file.size} B</td>
                        <td className="apps-mono-cell">{formatDateTime(file.updatedAt, '—')}</td>
                        <td className="apps-cell-right">
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={<Download size={14} />}
                            loading={busy === `download:${file.name}`}
                            onClick={async () => {
                              setBusy(`download:${file.name}`);
                              try {
                                const result = await applicationsApi.downloadFile(app.id, file.name, file.name);
                                saveBlobDownload(result);
                              } catch (err) {
                                notifyError(t('appsUi.files.downloadFailed'), err);
                              } finally {
                                setBusy('');
                              }
                            }}
                          >
                            {t('appsUi.files.download')}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </section>
          ) : null}

          {tab === 'containerFiles' ? (
            <section role="tabpanel" aria-labelledby="applications-tab-containerFiles" className="apps-tab-panel">
              <div className="apps-card apps-card--pad">
                <ContainerFileBrowser applicationId={app.id} instances={instances} loading={runtimeLoading && !runtime} />
              </div>
            </section>
          ) : null}

          {tab === 'data' ? (
            <section role="tabpanel" aria-labelledby="applications-tab-data" className="apps-tab-panel">
              <div className="apps-data-grid">
                <section className="apps-card apps-card--pad">
                  <h2 className="apps-card__title-text">{t('applicationsPage.persistentData')}</h2>
                  <p className="apps-muted-text">{t('appsUi.data.downloadHint')}</p>
                  {!dataNodes.length && !app.persistentPath ? (
                    <EmptyState compact title={t('applicationsPage.persistentDataUnavailable')} description={t('appsUi.data.unavailableHint')} />
                  ) : (
                    <>
                      <FormField label={t('applicationsPage.persistentDataNode')} hint={dataNodes.length > 1 ? t('appsUi.data.multiNodeHint') : undefined}>
                        <Select
                          value={dataServerId}
                          placeholder={t('applicationsPage.selectPersistentDataNode')}
                          options={dataNodes.map((id) => ({ value: id, label: serverNames[id] || id }))}
                          disabled={!dataNodes.length || downloadingData}
                          onChange={(event) => setDataServerId(event.target.value)}
                        />
                      </FormField>
                      <div className="apps-data-actions">
                        <Button
                          variant="secondary"
                          icon={<Download size={15} />}
                          loading={downloadingData}
                          disabled={!dataServerId}
                          onClick={() => void downloadPersistentData()}
                        >
                          {t('applicationsPage.downloadPersistentData')}
                        </Button>
                        {app.persistentPath ? null : <span className="apps-muted-text">{t('appsUi.data.noPersistentPathHint')}</span>}
                      </div>
                    </>
                  )}
                </section>

                <section className="apps-card apps-card--pad">
                  <h2 className="apps-card__title-text">{t('applicationsPage.restorePersistentData')}</h2>
                  <p className="apps-muted-text">{t('appsUi.data.restoreHint')}</p>
                  <div className="apps-restore-target">
                    <span className="apps-restore-target__label">{t('appsUi.data.restoreTargetLabel')}</span>
                    <span>{restoreTargetText}</span>
                  </div>
                  <div className="apps-restore-row">
                    <input
                      ref={restoreInputRef}
                      id="apps-restore-file"
                      type="file"
                      accept=".zip,application/zip,application/x-zip-compressed"
                      className="sr-only"
                      tabIndex={-1}
                      aria-hidden="true"
                      disabled={!app.persistentPath || restoring}
                      onChange={(event) => pickRestoreFile(event.target.files?.[0] ?? null)}
                    />
                    <div className="apps-restore-picker">
                      <Button
                        variant="secondary"
                        icon={<Upload size={15} />}
                        disabled={!app.persistentPath || restoring}
                        onClick={() => restoreInputRef.current?.click()}
                      >
                        {t('appsUi.data.chooseFile')}
                      </Button>
                      <span className="apps-muted-text">{restoreFile ? restoreFile.name : t('appsUi.data.noFileChosen')}</span>
                    </div>
                    {!app.persistentPath ? (
                      <p className="apps-muted-text">{t('appsUi.data.noPersistentPathHint')}</p>
                    ) : (
                      <p className="apps-muted-text">{t('appsUi.data.restoreHint2')}</p>
                    )}
                  </div>
                </section>
              </div>
            </section>
          ) : null}
              </div>
            </div>
          </div>
        ) : null}
      </Dialog>

      {app ? (
        <>
          <ApplicationLogsDialog open={logsOpen} applicationId={app.id} applicationName={app.name} onOpenChange={setLogsOpen} />

          <ConfirmDialog
            open={stopOpen}
            onOpenChange={setStopOpen}
            tone="danger"
            title={t('applicationsPage.disable')}
            description={t('appsUi.stop.description', { name: app.name })}
            confirmLabel={t('applicationsPage.disable')}
            cancelLabel={t('v3.common.cancel')}
            loading={busy === 'stop'}
            onConfirm={() => { setStopOpen(false); void runOperation('stop', () => applicationsApi.stop(applicationId), 'appsUi.stop.accepted'); }}
          />

          <ConfirmDialog
            open={deleteOpen}
            onOpenChange={(next) => { if (busy !== 'delete') setDeleteOpen(next); }}
            tone="danger"
            title={deletePersistent ? t('appsUi.delete.persistentTitle') : t('applicationsPage.deleteApplicationTitle')}
            description={deletePersistent ? t('appsUi.delete.persistentDescription', { name: app.name }) : t('applicationsPage.deleteApplicationDescription', { name: app.name })}
            confirmLabel={t('v3.common.delete')}
            cancelLabel={t('v3.common.cancel')}
            confirmDisabled={!deleteAcknowledge}
            loading={busy === 'delete'}
            onConfirm={() => { if (deleteAcknowledge) return confirmDelete(); return undefined; }}
          >
            {deletePersistent ? (
              <InfoBar tone="danger" title={t('appsUi.delete.persistentImpactTitle')}>
                {t('appsUi.delete.persistentImpact')}
              </InfoBar>
            ) : null}
            <Checkbox
              checked={deleteAcknowledge}
              onChange={(event) => setDeleteAcknowledge(event.target.checked)}
              label={deletePersistent ? t('appsUi.delete.persistentCheckbox') : t('appsUi.delete.checkbox')}
            />
          </ConfirmDialog>

          <ConfirmDialog
            open={restoreOpen}
            onOpenChange={(next) => { if (!restoring) { setRestoreOpen(next); if (!next) { setRestoreFile(null); setRestoreAcknowledge(false); if (restoreInputRef.current) restoreInputRef.current.value = ''; } } }}
            tone="danger"
            title={t('applicationsPage.restorePersistentData')}
            description={t('appsUi.restore.confirmDescription', { name: app.name, file: restoreFile?.name || '' })}
            confirmLabel={t('applicationsPage.restorePersistentData')}
            cancelLabel={t('v3.common.cancel')}
            confirmDisabled={!restoreAcknowledge}
            loading={restoring}
            onConfirm={() => { if (restoreAcknowledge) return confirmRestore(); return undefined; }}
          >
            <p className="apps-restore-target">{t('appsUi.restore.target', { target: restoreTargetText })}</p>
            <InfoBar tone="warning">{t('appsUi.restore.impact')}</InfoBar>
            <Checkbox
              checked={restoreAcknowledge}
              onChange={(event) => setRestoreAcknowledge(event.target.checked)}
              label={t('appsUi.restore.checkbox')}
            />
          </ConfirmDialog>
        </>
      ) : null}
    </>
  );
}

/** Session permission helper kept local so the component stays testable without the store. */
function useSessionCan(permission: string): boolean {
  const can = useSessionStore((state) => state.can);
  const permissions = useSessionStore((state) => state.permissions);
  void permissions;
  return can(permission);
}

export default ApplicationDetailView;
