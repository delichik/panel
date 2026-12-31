import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatDateTime } from '@/utils/datetime';
import { useNavigate } from 'react-router-dom';
import { Download, Plus, RefreshCw, Save, Trash2 } from '@/icons';
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  FormField,
  Input,
  Select,
  Skeleton,
  Tabs,
  useToast,
} from '@/components/ui';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import { serversApi } from '@/api/servers';
import { storageShareFacilityApi } from '@/api/facilityApps';
import { saveBlobDownload } from '@/api/download';
import type { ServerDto } from '@/types/servers';
import type { StorageShareConfig, StorageShareStatus, StoragePartitionStatus } from '@/types/facilityApps';
import { FacilityLayout } from './FacilityLayout';
import { SectionCard, errorText } from './shared';

interface ServerRow {
  key: string;
  serverId: string;
  root: string;
  existing: boolean;
}

interface StorageDraft {
  enabled: boolean;
  servers: ServerRow[];
}

type RowErrors = { serverId?: string; root?: string };
type StorageErrors = { rows: Record<string, RowErrors>; general?: string };

function draftFromConfig(config: StorageShareConfig): StorageDraft {
  return {
    enabled: Boolean(config.enabled),
    servers: (config.servers ?? []).map((server, index) => ({
      key: `existing-${server.serverId}-${index}`,
      serverId: server.serverId,
      root: server.root ?? '',
      existing: true,
    })),
  };
}

function formatWhen(value: string | null | undefined): string {
  return formatDateTime(value, '—');
}

function safeFilename(value: string): string {
  return value.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '') || 'partition';
}

export function StorageShareFacility({ configure }: { configure: boolean }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const toast = useToast();
  const permissions = useSessionStore((state) => state.permissions);
  const canManage = permissions.includes('facilities.manage');
  const canView = canManage || permissions.includes('facilities.view');

  const [config, setConfig] = useState<StorageShareConfig | null>(null);
  const [status, setStatus] = useState<StorageShareStatus | null>(null);
  const [servers, setServers] = useState<ServerDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [statusError, setStatusError] = useState('');
  const [draft, setDraft] = useState<StorageDraft | null>(null);
  const [errors, setErrors] = useState<StorageErrors>({ rows: {} });
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [pendingLeaving, setPendingLeaving] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [uninstallOpen, setUninstallOpen] = useState(false);
  const [uninstalling, setUninstalling] = useState(false);
  const [partitionToDelete, setPartitionToDelete] = useState<StoragePartitionStatus | null>(null);
  const [deletingPartition, setDeletingPartition] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const toastId = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async (mode: 'initial' | 'refresh' = 'initial') => {
    if (mode === 'initial') setLoading(true);
    else setRefreshing(true);
    setLoadError('');
    setStatusError('');
    try {
      const [nextConfig, nextServers] = await Promise.all([storageShareFacilityApi.get(), serversApi.list({})]);
      if (!mounted.current) return;
      setConfig(nextConfig);
      setDraft(draftFromConfig(nextConfig));
      setErrors({ rows: {} });
      setFormError('');
      setServers(Array.isArray(nextServers) ? nextServers : []);
      try {
        const nextStatus = await storageShareFacilityApi.status();
        if (mounted.current) setStatus(nextStatus);
      } catch (err) {
        if (mounted.current) {
          setStatus(null);
          setStatusError(errorText(err, t));
        }
      }
    } catch (err) {
      if (mounted.current) setLoadError(errorText(err, t));
    } finally {
      if (mounted.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [t]);

  useEffect(() => {
    if (canView) void load();
    else setLoading(false);
  }, [canView, load]);

  const refreshStatus = useCallback(async () => {
    setRefreshing(true);
    setStatusError('');
    try {
      setStatus(await storageShareFacilityApi.status());
    } catch (err) {
      setStatusError(errorText(err, t));
    } finally {
      setRefreshing(false);
    }
  }, [t]);

  const dirty = useMemo(() => {
    if (!config || !draft) return false;
    const saved = draftFromConfig(config);
    return JSON.stringify({ enabled: saved.enabled, servers: saved.servers.map((s) => [s.serverId, s.root]) }) !==
      JSON.stringify({ enabled: draft.enabled, servers: draft.servers.map((s) => [s.serverId, s.root]) });
  }, [config, draft]);

  const title = t('applicationsPage.storageShareFacility');
  const description = t('applicationsPage.storageShareFacilityDescription');

  const setTab = (tab: string) => {
    if (tab === 'overview' && dirty) {
      setPendingLeaving(true);
      return;
    }
    navigate(tab === 'configure' ? '/applications/facility-apps/storage-share/config' : '/applications/facility-apps/storage-share');
  };

  const validate = (value: StorageDraft): StorageErrors => {
    const next: StorageErrors = { rows: {} };
    if (value.servers.length === 0) {
      next.general = t('applicationsPage.storageShareConfigRequired');
      return next;
    }
    const usedServers = new Map<string, number>();
    const usedRoots = new Map<string, number>();
    value.servers.forEach((row) => {
      const rowErrors: RowErrors = {};
      if (!row.serverId) rowErrors.serverId = t('facilitiesPage.storage.validation.serverRequired');
      else {
        usedServers.set(row.serverId, (usedServers.get(row.serverId) ?? 0) + 1);
        if ((usedServers.get(row.serverId) ?? 0) > 1) rowErrors.serverId = t('facilitiesPage.storage.validation.serverDuplicate');
      }
      const root = row.root.trim();
      if (!root) rowErrors.root = t('facilitiesPage.storage.validation.rootRequired');
      else if (!root.startsWith('/')) rowErrors.root = t('facilitiesPage.storage.validation.rootAbsolute');
      else if (root.split('/').includes('..')) rowErrors.root = t('facilitiesPage.storage.validation.rootNoParent');
      else {
        const normalized = root.replace(/\/+$/, '') || '/';
        usedRoots.set(normalized, (usedRoots.get(normalized) ?? 0) + 1);
        if ((usedRoots.get(normalized) ?? 0) > 1) rowErrors.root = t('facilitiesPage.storage.validation.rootUnique');
      }
      if (rowErrors.serverId || rowErrors.root) next.rows[row.key] = rowErrors;
    });
    return next;
  };

  const setRow = (key: string, patch: Partial<ServerRow>) => {
    setDraft((prev) => (prev ? { ...prev, servers: prev.servers.map((row) => (row.key === key ? { ...row, ...patch } : row)) } : prev));
    setErrors((prev) => {
      if (!prev.rows[key]) return prev;
      const nextRows = { ...prev.rows };
      delete nextRows[key];
      return { ...prev, rows: nextRows, general: undefined };
    });
    setFormError('');
  };

  const addRow = () => {
    toastId.current += 1;
    setDraft((prev) => (prev ? { ...prev, servers: [...prev.servers, { key: `new-${Date.now()}-${toastId.current}`, serverId: '', root: '', existing: false }] } : prev));
  };

  const removeRow = (key: string) => {
    setDraft((prev) => (prev ? { ...prev, servers: prev.servers.filter((row) => row.key !== key) } : prev));
  };

  const save = async () => {
    if (!draft || !config) return;
    const nextErrors = validate(draft);
    setErrors(nextErrors);
    if (nextErrors.general || Object.keys(nextErrors.rows).length > 0) {
      setFormError(nextErrors.general ?? t('facilitiesPage.validation.fixErrors'));
      const firstKey = Object.keys(nextErrors.rows)[0];
      if (firstKey) {
        const first = nextErrors.rows[firstKey];
        document.getElementById(`storage-${firstKey}-${first.serverId ? 'root' : 'serverId'}`)?.focus();
      }
      return;
    }
    setSaving(true);
    setFormError('');
    try {
      const saved = await storageShareFacilityApi.save({
        servers: draft.servers.map((row) => ({ serverId: row.serverId, root: row.root.trim() })),
        version: config.version,
      });
      setConfig(saved);
      setDraft(draftFromConfig(saved));
      toast.success(t('applicationsPage.storageShareConfigSaved'));
      void refreshStatus();
    } catch (err) {
      setFormError(errorText(err, t));
      toast.error(errorText(err, t), t('facilitiesPage.storage.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const reconcile = async () => {
    setReconciling(true);
    try {
      const result = await storageShareFacilityApi.reconcile();
      toast.success(result.taskId ? t('applicationsPage.storageShareReconcileTaskAccepted') : t('applicationsPage.storageShareReconcileAccepted'));
      if (result.config) {
        setConfig(result.config);
        setDraft(draftFromConfig(result.config));
      }
      void refreshStatus();
    } catch (err) {
      toast.error(errorText(err, t), t('facilitiesPage.storage.reconcileFailed'));
    } finally {
      setReconciling(false);
    }
  };

  const uninstall = async () => {
    setUninstalling(true);
    try {
      await storageShareFacilityApi.uninstall();
      setUninstallOpen(false);
      toast.success(t('applicationsPage.storageShareUninstalled'));
      await load('refresh');
    } catch (err) {
      toast.error(errorText(err, t), t('facilitiesPage.storage.uninstallFailed'));
    } finally {
      setUninstalling(false);
    }
  };

  const downloadPartition = async (partition: StoragePartitionStatus) => {
    setDownloadingId(partition.id);
    try {
      const result = await storageShareFacilityApi.downloadPartition(partition.id, `storage-${safeFilename(partition.applicationName || partition.id)}.tgz`);
      saveBlobDownload(result);
      toast.success(t('facilitiesPage.storage.downloadStarted'));
    } catch (err) {
      toast.error(errorText(err, t), t('facilitiesPage.storage.downloadFailed'));
    } finally {
      setDownloadingId(null);
    }
  };

  const confirmDeletePartition = async () => {
    if (!partitionToDelete) return;
    setDeletingPartition(true);
    try {
      await storageShareFacilityApi.deletePartition(partitionToDelete.id);
      toast.success(t('facilitiesPage.storage.deleteDone'));
      setPartitionToDelete(null);
      await load('refresh');
    } catch (err) {
      toast.error(errorText(err, t), t('facilitiesPage.storage.deleteFailed'));
    } finally {
      setDeletingPartition(false);
    }
  };

  if (!canView) {
    return (
      <FacilityLayout title={title} description={description}>
        <EmptyState title={t('facilitiesPage.permissionDenied.title')} description={t('facilitiesPage.permissionDenied.view')} />
      </FacilityLayout>
    );
  }

  const referencedApps = config?.references ?? [];
  const referencedIds = new Set(referencedApps.map((ref) => ref.applicationId));
  const uninstallBlocked = referencedApps.length > 0;
  const enabled = config?.enabled ?? false;
  const rows = status?.servers ?? [];
  const partitions = status?.partitions ?? [];
  const serverName = (id: string) => servers.find((server) => server.id === id)?.name ?? id;
  const statusByServer = new Map(rows.map((row) => [row.serverId, row]));
  const configRows = config?.servers ?? (rows.map((row) => ({ serverId: row.serverId, root: row.root })));
  const noStorageData = configRows.length === 0 && rows.length === 0 && partitions.length === 0;
  const reconcileAction = referencedApps.length > 0 || enabled ? (
    <Button
      size="sm"
      variant="secondary"
      icon={<RefreshCw aria-hidden="true" />}
      loading={reconciling}
      disabled={!canManage || !enabled}
      onClick={() => void reconcile()}
    >
      {t('applicationsPage.storageShareReconcile')}
    </Button>
  ) : undefined;
  const statusErrorBlock = statusError ? (
    <div className="fac-inline-error" role="alert">
      <span>{t('facilitiesPage.storage.statusFailed')}</span>
      <span className="fac-muted">{statusError}</span>
      <Button size="sm" variant="secondary" onClick={() => void refreshStatus()}>
        {t('common.retry')}
      </Button>
    </div>
  ) : null;

  const headerActions = (
    <div className="fac-actions">
      <Button
        size="sm"
        variant="secondary"
        icon={<RefreshCw aria-hidden="true" />}
        loading={refreshing}
        onClick={() => void (configure ? load('refresh') : refreshStatus())}
      >
        {t('facilitiesPage.common.refresh')}
      </Button>
      {configure ? (
        <Button size="sm" variant="primary" icon={<Save aria-hidden="true" />} loading={saving} disabled={!canManage || !draft} onClick={() => void save()}>
          {t('applicationsPage.storageShareSave')}
        </Button>
      ) : (
        <Button
          size="sm"
          variant="primary"
          icon={<RefreshCw aria-hidden="true" />}
          loading={reconciling}
          disabled={!canManage || !enabled}
          onClick={() => void reconcile()}
        >
          {t('applicationsPage.storageShareReconcile')}
        </Button>
      )}
    </div>
  );

  return (
    <FacilityLayout
      title={title}
      description={description}
      actions={headerActions}
      fill
      closeOnBackdrop={!configure}
      onBack={() => {
        if (dirty) setPendingLeaving(true);
        else navigate('/applications/facility-apps');
      }}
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
      {loading ? (
        <div className="fac-stack" aria-busy="true">
          <Skeleton className="fac-skeleton" />
          <Skeleton className="fac-skeleton fac-skeleton--tall" />
        </div>
      ) : loadError ? (
        <EmptyState
          title={t('facilitiesPage.storage.loadFailed')}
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
          <SectionCard title={t('applicationsPage.storageShareConfigTitle')} description={t('applicationsPage.storageShareConfigHint')}>
            <div className="fac-storage-enabled">
              <div className="fac-storage-enabled__state">
                <Badge tone={draft?.enabled ? 'success' : 'neutral'} size="sm">
                  {draft?.enabled ? t('applicationsPage.storageShareEnabled') : t('applicationsPage.storageShareDisabled')}
                </Badge>
                <span className="fac-muted">{t('facilitiesPage.storage.enabledHint')}</span>
              </div>
              {config ? <span className="fac-muted">{t('facilitiesPage.storage.savedAt', { time: formatWhen(config.updatedAt) })}</span> : null}
            </div>
            <div className="fac-storage-rows">
              {draft?.servers.length === 0 ? (
                <p className="fac-muted">{t('applicationsPage.storageShareConfigRequired')}</p>
              ) : (
                draft?.servers.map((row) => {
                  const rowErrors = errors.rows[row.key] ?? {};
                  const locked = Boolean(config?.enabled && row.existing);
                  const serverLocked = locked || !canManage;
                  const alreadyUsed = new Set(draft.servers.filter((item) => item.key !== row.key).map((item) => item.serverId));
                  const serverOptions = [
                    ...(row.serverId && !servers.some((server) => server.id === row.serverId)
                      ? [{ value: row.serverId, label: row.serverId, disabled: true }]
                      : []),
                    ...servers
                      .filter((server) => !alreadyUsed.has(server.id) || server.id === row.serverId)
                      .map((server) => ({ value: server.id, label: `${server.name} · ${server.host}`, disabled: alreadyUsed.has(server.id) && server.id !== row.serverId })),
                  ];
                  return (
                    <div key={row.key} className="fac-storage-row">
                      <FormField
                        label={t('applicationsPage.storageShareServer')}
                        error={rowErrors.serverId}
                        htmlFor={`storage-${row.key}-serverId`}
                        required
                      >
                        <Select
                          id={`storage-${row.key}-serverId`}
                          value={row.serverId}
                          placeholder={t('applicationsPage.storageShareServerPlaceholder')}
                          options={serverOptions}
                          invalid={Boolean(rowErrors.serverId)}
                          disabled={serverLocked}
                          onChange={(event) => setRow(row.key, { serverId: event.target.value })}
                        />
                      </FormField>
                      <FormField
                        label={t('applicationsPage.storageShareRoot')}
                        error={rowErrors.root}
                        hint={locked ? t('applicationsPage.storageShareRootImmutableHint') : t('applicationsPage.storageShareRootHint')}
                        htmlFor={`storage-${row.key}-root`}
                        required
                      >
                        <Input
                          id={`storage-${row.key}-root`}
                          value={row.root}
                          placeholder={t('applicationsPage.storageShareRootPlaceholder')}
                          invalid={Boolean(rowErrors.root)}
                          disabled={locked || !canManage}
                          onChange={(event) => setRow(row.key, { root: event.target.value })}
                          className="fac-mono"
                        />
                      </FormField>
                      <div className="fac-storage-row__actions">
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<Trash2 aria-hidden="true" />}
                          disabled={!canManage || locked}
                          onClick={() => removeRow(row.key)}
                        >
                          {t('facilitiesPage.storage.removeServer')}
                        </Button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
            {canManage ? (
              <div className="fac-storage-add">
                <Button size="sm" variant="secondary" icon={<Plus aria-hidden="true" />} onClick={addRow}>
                  {t('applicationsPage.storageShareAddServer')}
                </Button>
                <span className="fac-muted">{t('applicationsPage.storageShareServerRootHint')}</span>
              </div>
            ) : null}
          </SectionCard>
        </div>
      ) : (
        <div className="fac-scroll">
          <div className="fac-summary-strip" aria-label={t('facilitiesPage.storage.summaryLabel')}>
            <div className="fac-summary">
              <span className="fac-summary__label">{t('facilitiesPage.storage.state')}</span>
              <span className="fac-summary__value">{enabled ? t('applicationsPage.storageShareEnabled') : t('applicationsPage.storageShareDisabled')}</span>
            </div>
            <div className="fac-summary">
              <span className="fac-summary__label">{t('applicationsPage.storageShareServers')}</span>
              <span className="fac-summary__value">{configRows.length}</span>
            </div>
            <div className="fac-summary">
              <span className="fac-summary__label">{t('applicationsPage.storageSharePartitions')}</span>
              <span className="fac-summary__value">{partitions.length}</span>
            </div>
            <div className="fac-summary">
              <span className="fac-summary__label">{t('facilitiesPage.storage.savedAtLabel')}</span>
              <span className="fac-summary__value">{formatWhen(config?.updatedAt)}</span>
            </div>
          </div>

          {config?.lastError ? (
            <div className="fac-inline-error" role="alert">
              <strong>{t('applicationsPage.storageShareLastError')}</strong>
              <span>{config.lastError}</span>
            </div>
          ) : null}

          {noStorageData ? (
            <SectionCard
              title={t('facilitiesPage.storage.statusTitle')}
              description={t('facilitiesPage.storage.statusHint')}
              actions={reconcileAction}
            >
              {statusErrorBlock}
              <EmptyState
                title={t('applicationsPage.storageShareStateNoServers')}
                description={t('applicationsPage.storageShareStateNoServersHint')}
                action={
                  <Button size="sm" variant="primary" onClick={() => navigate('/applications/facility-apps/storage-share/config')}>
                    {t('applicationsPage.storageShareGoConfigure')}
                  </Button>
                }
              />
            </SectionCard>
          ) : (
            <>
              <SectionCard
                title={t('facilitiesPage.storage.statusTitle')}
                description={t('facilitiesPage.storage.statusHint')}
                actions={reconcileAction}
              >
                {statusErrorBlock}
                {rows.length === 0 ? (
                  statusError ? null : <p className="fac-muted">{t('facilitiesPage.storage.noStatus')}</p>
                ) : (
                  <div className="fac-table-wrap">
                    <table className="fac-table">
                      <thead>
                        <tr>
                          <th scope="col">{t('applicationsPage.storageShareServer')}</th>
                          <th scope="col">{t('applicationsPage.storageShareRoot')}</th>
                          <th scope="col">{t('facilitiesPage.storage.agent')}</th>
                          <th scope="col">{t('facilitiesPage.storage.nfs')}</th>
                          <th scope="col">{t('facilitiesPage.storage.rootState')}</th>
                          <th scope="col">{t('facilitiesPage.storage.exportState')}</th>
                          <th scope="col">{t('facilitiesPage.storage.detail')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((row) => (
                          <tr key={row.serverId}>
                            <th scope="row" className="fac-table__name">{serverName(row.serverId)}</th>
                            <td className="fac-mono">{row.root || '—'}</td>
                            <td>
                              <Badge tone={row.agentOnline ? 'success' : 'danger'} size="sm">
                                {row.agentOnline ? t('facilitiesPage.storage.online') : t('facilitiesPage.storage.offline')}
                              </Badge>
                            </td>
                            <td>
                              <Badge tone={row.serverInstalled ? 'success' : 'warning'} size="sm">
                                {row.serverInstalled ? t('facilitiesPage.storage.installed') : t('facilitiesPage.storage.notInstalled')}
                              </Badge>
                            </td>
                            <td>
                              <Badge tone={row.rootExists ? 'success' : 'warning'} size="sm">
                                {row.rootExists ? t('facilitiesPage.storage.present') : t('facilitiesPage.storage.missing')}
                              </Badge>
                            </td>
                            <td>
                              <Badge tone={row.exportLive ? 'success' : 'warning'} size="sm">
                                {row.exportLive ? t('facilitiesPage.storage.exportLive') : t('facilitiesPage.storage.exportInactive')}
                              </Badge>
                            </td>
                            <td className="fac-wrap">
                              {row.lastError ? <span className="fac-danger-text">{row.lastError}</span> : null}
                              {row.detail ? <span className="fac-muted">{row.detail}</span> : null}
                              {!row.lastError && !row.detail ? '—' : null}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {configRows.length > 0 ? (
                  <div className="fac-storage-config-list">
                    <h3 className="fac-subtitle">{t('applicationsPage.storageShareConfigTitle')}</h3>
                    <ul className="fac-storage-config-list__items">
                      {configRows.map((row) => (
                        <li key={row.serverId} className="fac-storage-config-item">
                          <span className="fac-storage-config-item__server">{serverName(row.serverId)}</span>
                          <span className="fac-storage-config-item__root fac-mono">{row.root}</span>
                          {!statusByServer.has(row.serverId) ? (
                            <Badge tone="neutral" size="sm">
                              {t('facilitiesPage.storage.unknown')}
                            </Badge>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </SectionCard>

              <SectionCard title={t('applicationsPage.storageSharePartitions')} description={t('applicationsPage.storageSharePartitionsHint')}>
                {partitions.length === 0 ? (
                  <EmptyState title={t('applicationsPage.storageShareNoPartitions')} description={t('applicationsPage.storageShareNoPartitionsHint')} />
                ) : (
                  <div className="fac-table-wrap">
                    <table className="fac-table">
                      <thead>
                        <tr>
                          <th scope="col">{t('facilitiesPage.storage.application')}</th>
                          <th scope="col">{t('facilitiesPage.storage.mountServer')}</th>
                          <th scope="col">{t('applicationsPage.storageShareRoot')}</th>
                          <th scope="col">{t('facilitiesPage.storage.target')}</th>
                          <th scope="col">{t('facilitiesPage.storage.volume')}</th>
                          <th scope="col">{t('facilitiesPage.storage.partitionState')}</th>
                          <th scope="col">{t('facilitiesPage.storage.updatedAt')}</th>
                          <th scope="col">{t('facilitiesPage.storage.actions')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {partitions.map((partition) => {
                          const ready = partition.volumeExists && partition.mounted && partition.writable;
                          const blocked = referencedIds.has(partition.applicationId);
                          return (
                            <tr key={partition.id}>
                              <th scope="row" className="fac-table__name">{partition.applicationName || partition.applicationId}</th>
                              <td>
                                <div className="fac-cell-stack">
                                  <span>{partition.storageServerName || (partition.storageServerId ? serverName(partition.storageServerId) : '—')}</span>
                                  {partition.serverName ? <span className="fac-muted fac-small">{t('facilitiesPage.storage.mountServerValue', { name: partition.serverName })}</span> : null}
                                </div>
                              </td>
                              <td className="fac-mono">{partition.path || '—'}</td>
                              <td className="fac-mono">{partition.target || '—'}</td>
                              <td className="fac-mono">{partition.volumeName || '—'}</td>
                              <td>
                                <div className="fac-badge-row">
                                  <Badge tone={ready ? 'success' : 'warning'} size="sm">
                                    {ready ? t('facilitiesPage.storage.ready') : t('facilitiesPage.storage.needsAttention')}
                                  </Badge>
                                  {!partition.volumeExists ? <Badge tone="warning" size="sm">{t('facilitiesPage.storage.noVolume')}</Badge> : null}
                                  {!partition.mounted ? <Badge tone="warning" size="sm">{t('facilitiesPage.storage.notMounted')}</Badge> : null}
                                  {!partition.writable && partition.mounted ? <Badge tone="warning" size="sm">{t('facilitiesPage.storage.readOnly')}</Badge> : null}
                                </div>
                              </td>
                              <td className="fac-mono">{formatWhen(partition.updatedAt)}</td>
                              <td>
                                <div className="fac-row-actions">
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    icon={<Download aria-hidden="true" />}
                                    loading={downloadingId === partition.id}
                                    disabled={!canManage}
                                    onClick={() => void downloadPartition(partition)}
                                  >
                                    {t('applicationsPage.storageShareDownload')}
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="danger"
                                    icon={<Trash2 aria-hidden="true" />}
                                    disabled={!canManage || blocked}
                                    title={blocked ? t('applicationsPage.storageShareDeletePartitionBlocked', { name: partition.applicationName || partition.applicationId }) : undefined}
                                    onClick={() => setPartitionToDelete(partition)}
                                  >
                                    {t('applicationsPage.storageShareDeletePartition')}
                                  </Button>
                                </div>
                                {blocked ? (
                                  <p className="fac-muted fac-small fac-row-hint">
                                    {t('applicationsPage.storageShareDeletePartitionBlocked', { name: partition.applicationName || partition.applicationId })}
                                  </p>
                                ) : null}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </SectionCard>
            </>
          )}

          <SectionCard
            title={t('facilitiesPage.storage.referencesTitle')}
            description={t('facilitiesPage.storage.referencesHint')}
            actions={
              <Button
                size="sm"
                variant="danger"
                icon={<Trash2 aria-hidden="true" />}
                disabled={!canManage || !config || uninstallBlocked}
                title={uninstallBlocked ? t('applicationsPage.storageShareUninstallBlocked', { names: referencedApps.map((ref) => ref.applicationName || ref.applicationId).join(', ') }) : undefined}
                onClick={() => setUninstallOpen(true)}
              >
                {t('applicationsPage.storageShareUninstall')}
              </Button>
            }
          >
            {uninstallBlocked ? (
              <p className="fac-blocked-note" role="note">
                {t('applicationsPage.storageShareUninstallBlocked', { names: referencedApps.map((ref) => ref.applicationName || ref.applicationId).join(', ') })}
                <span className="fac-muted"> {t('applicationsPage.storageShareUninstallHint')}</span>
              </p>
            ) : null}
            {referencedApps.length === 0 ? (
              <p className="fac-muted">{t('facilitiesPage.storage.referencesEmpty')}</p>
            ) : (
              <ul className="fac-reference-list">
                {referencedApps.map((ref) => (
                  <li key={ref.applicationId} className="fac-reference-item">
                    <span>{ref.applicationName || ref.applicationId}</span>
                    <Button size="sm" variant="ghost" onClick={() => navigate(`/applications/apps/${encodeURIComponent(ref.applicationId)}`)}>
                      {t('facilitiesPage.storage.openApplication')}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>
        </div>
      )}

      <ConfirmDialog
        open={pendingLeaving}
        onOpenChange={setPendingLeaving}
        title={t('facilitiesPage.unsaved.title')}
        description={t('facilitiesPage.unsaved.body')}
        confirmLabel={t('facilitiesPage.unsaved.discard')}
        cancelLabel={t('facilitiesPage.unsaved.keepEditing')}
        tone="danger"
        onConfirm={() => {
          setPendingLeaving(false);
          setDraft(config ? draftFromConfig(config) : null);
          setErrors({ rows: {} });
          setFormError('');
          if (configure) navigate('/applications/facility-apps/storage-share');
          else navigate('/applications/facility-apps');
        }}
      />
      <ConfirmDialog
        open={uninstallOpen}
        onOpenChange={setUninstallOpen}
        title={t('applicationsPage.storageShareUninstallConfirmTitle')}
        description={t('applicationsPage.storageShareUninstallImpact')}
        confirmLabel={t('applicationsPage.storageShareUninstall')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={uninstalling}
        onConfirm={() => void uninstall()}
      />
      <ConfirmDialog
        open={Boolean(partitionToDelete)}
        onOpenChange={(open) => {
          if (!open) setPartitionToDelete(null);
        }}
        title={t('applicationsPage.storageShareDeletePartitionConfirmTitle')}
        description={
          partitionToDelete
            ? t('applicationsPage.storageShareDeletePartitionImpact', { name: partitionToDelete.applicationName || partitionToDelete.applicationId })
            : ''
        }
        confirmLabel={t('applicationsPage.storageShareDeletePartition')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={deletingPartition}
        onConfirm={() => void confirmDeletePartition()}
      />
    </FacilityLayout>
  );
}

export default StorageShareFacility;
