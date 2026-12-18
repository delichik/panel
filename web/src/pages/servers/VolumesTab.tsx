import { useState } from 'react';
import { Database, Eraser, RefreshCw, Trash2 } from '@/icons';
import { containersApi } from '@/api/containers';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  IconButton,
  InfoBar,
  Skeleton,
  Table,
  TableEmptyRow,
  useToast,
} from '@/components/ui';
import { useI18n } from '@/i18n';
import type { VolumeDto } from '@/types/resources';
import type { ServerDto } from '@/types/servers';
import { canUseDockerResources, dockerBlockReason, volumeTone } from './resourceModel';
import { errorText } from './tabUtils';
import { useDockerSnapshot } from './useDockerSnapshot';

export interface VolumesTabProps {
  server: ServerDto;
}

/** Resources → Volumes tab (UI-SRV-018): snapshot list, prune unused and guarded delete. */
export function VolumesTab({ server }: VolumesTabProps) {
  const { t } = useI18n();
  const toast = useToast();
  const allowed = canUseDockerResources(server);
  const blockReason = dockerBlockReason(server);
  const { snapshot, loading, error, busy, reload, manualRefresh } = useDockerSnapshot<VolumeDto>({
    serverId: server.id,
    allowed,
    autoRefreshEmpty: true,
    load: containersApi.volumes,
    refresh: containersApi.refreshVolumes,
    loadFailedText: t('resourcesPage.loadResourceFailed'),
    taskAcceptedText: (taskId) => t('resourcesPage.taskAccepted', { taskId }),
    onRefreshAccepted: (message) => toast.info(message),
    onRefreshError: (message) => toast.error(message, t('common.refresh')),
  });

  const [pruneOpen, setPruneOpen] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<VolumeDto | null>(null);
  const [deleteChecked, setDeleteChecked] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const items = snapshot?.items ?? [];
  const unusedCount = items.filter((item) => !item.inUse).length;

  const prune = async () => {
    if (pruning) return;
    setPruning(true);
    try {
      const result = await containersApi.deleteUnusedVolumes(server.id);
      toast.success(result?.taskId ? t('resourcesPage.taskAccepted', { taskId: result.taskId }) : t('resourcesPage.operationCompleted'));
      setPruneOpen(false);
      await reload(true);
    } catch (cause) {
      toast.error(errorText(cause, t('common.operationFailed')), t('resourcesPage.pruneUnusedVolumes'));
    } finally {
      setPruning(false);
    }
  };

  const removeVolume = async () => {
    if (!deleteTarget || !deleteChecked || deleting) return;
    setDeleting(true);
    try {
      const result = await containersApi.deleteVolume(server.id, deleteTarget.name);
      toast.success(result?.taskId ? t('resourcesPage.taskAccepted', { taskId: result.taskId }) : t('resourcesPage.operationCompleted'));
      setDeleteTarget(null);
      setDeleteChecked(false);
      await reload(true);
    } catch (cause) {
      toast.error(errorText(cause, t('common.operationFailed')), t('common.delete'));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="srv-tab srv-tab--fill srv-volumes" data-testid="server-volumes-tab">
      <div className="srv-tab__toolbar">
        <div className="srv-tab__toolbar-lead">
          <span className="srv-tab__summary text-caption">
            {t('serversPage.tab.volumes')}
            {snapshot ? ` · ${items.length}` : ''}
          </span>
          {snapshot?.stale ? <Badge tone="warning">{t('serversPage.staleData')}</Badge> : null}
          {snapshot?.refreshing ? <Badge tone="info">{t('resourcesPage.refreshing')}</Badge> : null}
          {snapshot?.lastRefreshError ? <span className="srv-tab__meta srv-tab__meta--warning text-caption">{snapshot.lastRefreshError}</span> : null}
        </div>
        <div className="srv-tab__toolbar-actions">
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={14} />}
            loading={busy || loading}
            disabled={!allowed}
            onClick={() => { void manualRefresh(); }}
          >
            {t('common.refresh')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<Eraser size={14} />}
            disabled={!allowed || unusedCount === 0 || pruning}
            onClick={() => setPruneOpen(true)}
          >
            {t('resourcesPage.pruneUnusedVolumes')}
          </Button>
        </div>
      </div>

      {blockReason ? <InfoBar tone="warning" title={t('serversPage.tab.volumes')}>{t(blockReason)}</InfoBar> : null}
      {error ? (
        <InfoBar tone={snapshot ? 'warning' : 'danger'} title={t('resourcesPage.loadResourceFailed')}>
          <div className="srv-inline-error">
            <span>{error}</span>
            <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} loading={loading} onClick={() => { void reload(Boolean(snapshot)); }}>
              {t('common.retry')}
            </Button>
          </div>
        </InfoBar>
      ) : null}

      <Table wrapped stickyHeader density="sm" wrapClassName="fill-scroll" className="srv-table" aria-label={t('serversPage.tab.volumes')}>
        <thead>
          <tr>
            <th scope="col">{t('common.name')}</th>
            <th scope="col">{t('resourcesPage.driver')}</th>
            <th scope="col">{t('common.path')}</th>
            <th scope="col">{t('common.status')}</th>
            <th scope="col" className="srv-col-actions">{t('common.actions')}</th>
          </tr>
        </thead>
        <tbody>
          {loading && !snapshot && allowed ? (
            Array.from({ length: 4 }).map((_, index) => (
              <tr key={`skeleton-${index}`}>
                {Array.from({ length: 5 }).map((__, cell) => (
                  <td key={cell}><Skeleton width={cell === 4 ? 32 : '80%'} height={14} /></td>
                ))}
              </tr>
            ))
          ) : items.length === 0 ? (
            <TableEmptyRow colSpan={5}>
              <EmptyState
                compact
                icon={<Database size={22} />}
                title={t('resourcesPage.noVolumes')}
                description={blockReason ? t(blockReason) : t('resourcesPage.noVolumesHint')}
              />
            </TableEmptyRow>
          ) : (
            items.map((volume) => {
              const deleteDisabled = volume.inUse || deleting || !allowed || Boolean(pruning);
              return (
                <tr key={volume.name}>
                  <td className="u-break"><span className="srv-cell-title">{volume.name}</span></td>
                  <td>{volume.driver || '—'}</td>
                  <td className="u-mono u-break">{volume.mountpoint || '—'}</td>
                  <td>
                    <div className="srv-cell-stack">
                      <Badge tone={volumeTone(volume)}>{volume.inUse ? t('resourcesPage.inUse') : t('resourcesPage.unused')}</Badge>
                      {typeof volume.containerCount === 'number' && volume.containerCount > 0 ? (
                        <span className="text-caption muted">{t('resourcesPage.attachedContainers')}: {volume.containerCount}</span>
                      ) : null}
                    </div>
                  </td>
                  <td className="srv-col-actions">
                    <div className="srv-row-actions">
                      <span title={volume.inUse ? t('resourcesPage.volumeSafety') : undefined}>
                        <IconButton
                          label={t('common.delete')}
                          icon={<Trash2 size={15} />}
                          variant="ghost"
                          size="sm"
                          loading={deleting && deleteTarget?.name === volume.name}
                          disabled={deleteDisabled}
                          onClick={() => { if (!deleteDisabled) { setDeleteChecked(false); setDeleteTarget(volume); } }}
                        />
                      </span>
                    </div>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </Table>

      <ConfirmDialog
        open={pruneOpen}
        onOpenChange={(open) => { if (!pruning) setPruneOpen(open); }}
        title={t('resourcesPage.pruneUnusedVolumes')}
        description={t('resourcesPage.confirmDanger')}
        confirmLabel={t('resourcesPage.pruneUnusedVolumes')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={pruning}
        onConfirm={prune}
      >
        <p className="srv-confirm-impact">{t('resourcesPage.volumeSafety')}</p>
        <p className="srv-confirm-impact">{t('resourcesPage.unused')}: {unusedCount}</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => { if (!open && !deleting) { setDeleteTarget(null); setDeleteChecked(false); } }}
        title={`${t('common.delete')}${deleteTarget ? ` · ${deleteTarget.name}` : ''}`}
        description={t('resourcesPage.confirmDanger')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={deleting}
        onConfirm={removeVolume}
      >
        <p className="srv-confirm-impact">{t('resourcesPage.volumeSafety')}</p>
        <Checkbox
          checked={deleteChecked}
          onChange={(event) => setDeleteChecked(event.target.checked)}
          label={t('serversPage.confirmCheckbox')}
        />
      </ConfirmDialog>
    </div>
  );
}

export default VolumesTab;
