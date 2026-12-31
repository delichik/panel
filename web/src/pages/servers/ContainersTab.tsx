import { useCallback, useEffect, useRef, useState } from 'react';
import { Boxes, MoreHorizontal, Play, RefreshCw, RotateCw, ScrollText, Square, Trash2 } from '@/icons';
import { containersApi } from '@/api/containers';
import {
  Badge,
  Button,
  ConfirmDialog,
  Dialog,
  EmptyState,
  IconButton,
  InfoBar,
  Menu,
  Skeleton,
  StatusBadge,
  Table,
  TableEmptyRow,
  useToast,
  type MenuItem,
} from '@/components/ui';
import { useI18n } from '@/i18n';
import type { ContainerDto, SnapshotList } from '@/types/resources';
import type { ServerDto } from '@/types/servers';
import {
  canUseDockerResources,
  containerActionDisabled,
  containerTone,
  dockerBlockReason,
} from './resourceModel';
import { errorText } from './tabUtils';

type ContainerAction = 'start' | 'stop' | 'restart' | 'delete';

export interface ContainersTabProps {
  server: ServerDto;
}

function containerName(row: ContainerDto) {
  return row.names?.[0]?.replace(/^\//, '') || row.id.slice(0, 12);
}

const CONTAINER_STATES = new Set(['running', 'exited', 'created', 'paused', 'restarting', 'removing', 'dead']);

function containerStateLabel(t: (key: string) => string, state: string | undefined) {
  const normalized = (state || '').toLowerCase();
  if (!normalized) return t('common.notAvailable');
  return CONTAINER_STATES.has(normalized) ? t(`resourcesPage.containerState.${normalized}`) : state;
}

function portsLabel(row: ContainerDto, t: (key: string) => string) {
  const parts = (row.ports ?? [])
    .filter((port) => port.publicPort)
    .map((port) => `${port.ip ? `${port.ip}:` : ''}${port.publicPort}→${port.privatePort}/${port.type}`);
  return parts.length ? parts.join(', ') : t('resourcesPage.noPortsMapped');
}

/** Resources → Containers tab (UI-SRV-018): snapshot list, row actions, logs and delete. */
export function ContainersTab({ server }: ContainersTabProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [snapshot, setSnapshot] = useState<SnapshotList<ContainerDto> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ row: ContainerDto; action: ContainerAction } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ row: ContainerDto; action: 'stop' | 'restart' | 'delete' } | null>(null);
  const [logsFor, setLogsFor] = useState<ContainerDto | null>(null);
  const [logs, setLogs] = useState('');
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const tokenRef = useRef(0);
  const logsTokenRef = useRef(0);

  const blockReason = dockerBlockReason(server);
  const allowed = canUseDockerResources(server);

  const load = useCallback(async (silent: boolean) => {
    const token = ++tokenRef.current;
    if (!silent) setLoading(true);
    try {
      const next = await containersApi.containers(server.id);
      if (token !== tokenRef.current) return;
      setSnapshot(next);
      setError(null);
    } catch (cause) {
      if (token !== tokenRef.current) return;
      setError(errorText(cause, t('resourcesPage.loadResourceFailed')));
    } finally {
      if (token === tokenRef.current) setLoading(false);
    }
  }, [server.id, t]);

  useEffect(() => {
    setSnapshot(null);
    setError(null);
    setConfirm(null);
    setLogsFor(null);
    setBusyKey(null);
    if (allowed) void load(false);
    else setLoading(false);
    return () => { tokenRef.current += 1; };
  }, [load, allowed]);

  const openLogs = async (row: ContainerDto) => {
    setLogsFor(row);
    setLogs('');
    setLogsError(null);
    setLogsLoading(true);
    const token = ++logsTokenRef.current;
    try {
      const result = await containersApi.containerLogs(server.id, row.id, 500);
      if (token !== logsTokenRef.current) return;
      setLogs(result.logs ?? '');
    } catch (cause) {
      if (token !== logsTokenRef.current) return;
      setLogsError(errorText(cause, t('resourcesPage.loadResourceFailed')));
    } finally {
      if (token === logsTokenRef.current) setLogsLoading(false);
    }
  };

  const runAction = async (row: ContainerDto, action: ContainerAction) => {
    const key = `${row.id}:${action}`;
    if (busyKey) return;
    setBusyKey(key);
    setPending({ row, action });
    try {
      if (action === 'delete') await containersApi.deleteContainer(server.id, row.id);
      else await containersApi.containerAction(server.id, row.id, action);
      toast.success(t('resourcesPage.operationCompleted'));
      setConfirm(null);
      await load(true);
    } catch (cause) {
      toast.error(errorText(cause, t('common.operationFailed')), t(`resourcesPage.${action}`));
    } finally {
      setBusyKey(null);
      setPending(null);
    }
  };

  const items = snapshot?.items ?? [];

  const renderRowMenu = (row: ContainerDto) => {
    const busy = pending?.row.id === row.id;
    const entries: Array<{ action: 'stop' | 'restart' | 'delete'; label: string; icon: React.ReactNode; danger?: boolean }> = [
      { action: 'stop', label: t('resourcesPage.stop'), icon: <Square size={14} /> },
      { action: 'restart', label: t('resourcesPage.restart'), icon: <RotateCw size={14} /> },
      { action: 'delete', label: t('common.delete'), icon: <Trash2 size={14} />, danger: true },
    ];
    const menuItems: MenuItem[] = entries.map((entry) => {
      const disabledReason = containerActionDisabled(row, entry.action);
      return {
        label: entry.label,
        icon: entry.icon,
        danger: entry.danger,
        disabled: Boolean(disabledReason) || busy || !allowed,
        onSelect: () => {
          if (disabledReason || busy || !allowed) return;
          setConfirm({ row, action: entry.action });
        },
      };
    });
    return (
      <Menu
        align="end"
        ariaLabel={t('common.moreActions')}
        trigger={<IconButton label={t('common.moreActions')} icon={<MoreHorizontal size={16} />} variant="ghost" size="sm" disabled={busy || !allowed} />}
        items={menuItems}
      />
    );
  };

  const confirmTitle = confirm
    ? confirm.action === 'delete'
      ? t('common.delete')
      : t(`resourcesPage.${confirm.action}`)
    : '';
  const confirmBody = confirm
    ? confirm.action === 'delete'
      ? `${t('resourcesPage.confirmContainerDeleteImpact')}${confirm.row.managed ? ` ${t('resourcesPage.managedContainerConfirmImpact')}` : ''}`
      : t('resourcesPage.confirmContainerActionImpact')
    : '';

  return (
    <div className="srv-tab srv-tab--fill srv-containers" data-testid="server-containers-tab">
      <div className="srv-tab__toolbar">
        <div className="srv-tab__toolbar-lead">
          <span className="srv-tab__summary text-caption">
            {t('resourcesPage.containers')}
            {snapshot ? ` · ${items.length}` : ''}
          </span>
          {snapshot?.stale ? <Badge tone="warning">{t('serversPage.staleData')}</Badge> : null}
          {snapshot?.lastRefreshError ? <span className="srv-tab__meta srv-tab__meta--warning text-caption">{snapshot.lastRefreshError}</span> : null}
        </div>
        <div className="srv-tab__toolbar-actions">
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={14} />}
            loading={loading || Boolean(snapshot?.refreshing)}
            disabled={!allowed}
            onClick={() => { void load(Boolean(snapshot)); }}
          >
            {t('common.refresh')}
          </Button>
        </div>
      </div>

      {blockReason ? (
        <InfoBar tone="warning" title={t('serversPage.tab.containers')}>{t(blockReason)}</InfoBar>
      ) : null}
      {error ? (
        <InfoBar tone={snapshot ? 'warning' : 'danger'} title={t('resourcesPage.loadResourceFailed')}>
          <div className="srv-inline-error">
            <span>{error}</span>
            <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} loading={loading} onClick={() => { void load(Boolean(snapshot)); }}>
              {t('common.retry')}
            </Button>
          </div>
        </InfoBar>
      ) : null}

      <Table wrapped stickyHeader density="sm" wrapClassName="fill-scroll" className="srv-table" aria-label={t('serversPage.tab.containers')}>
        <thead>
          <tr>
            <th scope="col">{t('common.name')}</th>
            <th scope="col">{t('resourcesPage.image')}</th>
            <th scope="col">{t('common.status')}</th>
            <th scope="col">{t('resourcesPage.ports')}</th>
            <th scope="col" className="srv-col-actions">{t('common.actions')}</th>
          </tr>
        </thead>
        <tbody>
          {loading && !snapshot && allowed ? (
            Array.from({ length: 5 }).map((_, index) => (
              <tr key={`skeleton-${index}`}>
                {Array.from({ length: 5 }).map((__, cell) => (
                  <td key={cell}><Skeleton width={cell === 4 ? 120 : '80%'} height={14} /></td>
                ))}
              </tr>
            ))
          ) : items.length === 0 ? (
            <TableEmptyRow colSpan={5}>
              <EmptyState
                compact
                icon={<Boxes size={22} />}
                title={t('resourcesPage.noContainers')}
                description={blockReason ? t(blockReason) : t('resourcesPage.noContainersHint')}
              />
            </TableEmptyRow>
          ) : (
            items.map((row) => {
              const name = containerName(row);
              const rowBusy = pending?.row.id === row.id;
              const startDisabled = Boolean(containerActionDisabled(row, 'start')) || rowBusy || !allowed || Boolean(pending);
              return (
                <tr key={row.id}>
                  <td className="u-break">
                    <div className="srv-cell-stack">
                      <span className="srv-cell-title">{name}</span>
                      {row.managed ? <Badge tone="info">{t('resourcesPage.managed')}</Badge> : null}
                    </div>
                  </td>
                  <td className="u-mono">{row.image}</td>
                  <td>
                    <div className="srv-cell-stack">
                      <Badge tone={containerTone(row)} title={row.status || row.state || undefined}>
                        {containerStateLabel(t, row.state)}
                      </Badge>
                    </div>
                  </td>
                  <td className="srv-nowrap">{portsLabel(row, t)}</td>
                  <td className="srv-col-actions">
                    <div className="srv-row-actions">
                      <IconButton
                        label={t('resourcesPage.start')}
                        icon={<Play size={15} />}
                        variant="ghost"
                        size="sm"
                        loading={pending?.row.id === row.id && pending.action === 'start'}
                        disabled={startDisabled}
                        onClick={() => { void runAction(row, 'start'); }}
                      />
                      <IconButton
                        label={t('resourcesPage.logs')}
                        icon={<ScrollText size={15} />}
                        variant="ghost"
                        size="sm"
                        disabled={rowBusy || !allowed}
                        onClick={() => { void openLogs(row); }}
                      />
                      {renderRowMenu(row)}
                    </div>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </Table>

      <ConfirmDialog
        open={Boolean(confirm)}
        onOpenChange={(open) => { if (!open && !busyKey) setConfirm(null); }}
        title={confirmTitle}
        description={t('resourcesPage.confirmDanger')}
        confirmLabel={confirmTitle || t('common.confirm')}
        cancelLabel={t('common.cancel')}
        tone={confirm?.action === 'delete' ? 'danger' : 'primary'}
        loading={Boolean(busyKey)}
        onConfirm={async () => {
          if (!confirm) return;
          await runAction(confirm.row, confirm.action);
        }}
      >
        <p className="srv-confirm-impact">{confirmBody}</p>
      </ConfirmDialog>

      <Dialog
        open={Boolean(logsFor)}
        onOpenChange={(open) => { if (!open) { logsTokenRef.current += 1; setLogsFor(null); } }}
        title={`${t('resourcesPage.logs')}${logsFor ? ` · ${containerName(logsFor)}` : ''}`}
        description={t('resourcesPage.logsDescription')}
        size="xl"
        className="srv-logs-dialog"
        footer={<Button variant="secondary" onClick={() => setLogsFor(null)}>{t('common.close')}</Button>}
      >
        {logsError ? (
          <InfoBar tone="danger" title={t('resourcesPage.loadResourceFailed')}>
            <div className="srv-inline-error">
              <span>{logsError}</span>
              {logsFor ? (
                <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} loading={logsLoading} onClick={() => { void openLogs(logsFor); }}>
                  {t('common.retry')}
                </Button>
              ) : null}
            </div>
          </InfoBar>
        ) : logsLoading ? (
          <div className="srv-container-logs"><Skeleton width="100%" height={14} lines={6} /></div>
        ) : logs ? (
          <pre className="srv-container-logs srv-logs" tabIndex={0} aria-label={t('resourcesPage.logs')}>{logs}</pre>
        ) : (
          <EmptyState compact icon={<ScrollText size={22} />} title={t('resourcesPage.logs')} description={t('resourcesPage.logsDescription')} />
        )}
      </Dialog>
    </div>
  );
}

export default ContainersTab;
