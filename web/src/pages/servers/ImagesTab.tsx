import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Download, Eraser, Image as ImageIcon, MoreHorizontal, RefreshCw, Sparkles, Trash2 } from '@/icons';
import { containersApi } from '@/api/containers';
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
  Input,
  Menu,
  Skeleton,
  Table,
  TableEmptyRow,
  useToast,
  type MenuItem,
} from '@/components/ui';
import { useI18n } from '@/i18n';
import type { ImageDto, ImageList } from '@/types/resources';
import type { ServerDto } from '@/types/servers';
import { formatDateTime } from '@/utils/datetime';
import { canUseDockerResources, dockerBlockReason, imageLabel, imageTone, imageUpgradeApplicationIds } from './resourceModel';
import { errorText } from './tabUtils';

export interface ImagesTabProps {
  server: ServerDto;
}

function imageSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Resources → Images tab (UI-SRV-018): pull, upgrade applications, prune and delete images. */
export function ImagesTab({ server }: ImagesTabProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [snapshot, setSnapshot] = useState<ImageList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'refresh' | 'upgrade' | 'upgradeAll' | 'prune' | null>(null);
  const [pullOpen, setPullOpen] = useState(false);
  const [pullRef, setPullRef] = useState('');
  const [pullError, setPullError] = useState<string | null>(null);
  const [pulling, setPulling] = useState(false);
  const [pruneOpen, setPruneOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ImageDto | null>(null);
  const [deleteChecked, setDeleteChecked] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const tokenRef = useRef(0);

  const blockReason = dockerBlockReason(server);
  const allowed = canUseDockerResources(server);

  const load = useCallback(async (silent: boolean) => {
    const token = ++tokenRef.current;
    if (!silent) setLoading(true);
    try {
      const next = await containersApi.images(server.id);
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
    setBusy(null);
    setDeleteTarget(null);
    setPruneOpen(false);
    setPullOpen(false);
    if (allowed) void load(false);
    else setLoading(false);
    return () => { tokenRef.current += 1; };
  }, [load, allowed]);

  const items = snapshot?.items ?? [];
  const upgradeAppIds = useMemo(() => imageUpgradeApplicationIds(items), [items]);
  const unusedCount = useMemo(() => items.filter((item) => !item.inUse).length, [items]);

  const acceptedOrDone = (result: { taskId?: string; refreshTaskId?: string }) => {
    const taskId = result.taskId || result.refreshTaskId;
    return taskId ? t('resourcesPage.taskAccepted', { taskId }) : t('resourcesPage.operationCompleted');
  };

  const refresh = async () => {
    if (busy) return;
    setBusy('refresh');
    try {
      const result = await containersApi.refreshImages(server.id);
      if (result?.taskId || (result as { refreshTaskId?: string }).refreshTaskId) toast.success(acceptedOrDone(result));
      await load(true);
    } catch (cause) {
      toast.error(errorText(cause, t('common.operationFailed')), t('common.refresh'));
    } finally {
      setBusy(null);
    }
  };

  const pull = async () => {
    const reference = pullRef.trim();
    if (!reference) {
      setPullError(t('resourcesPage.pullImageDescription'));
      return;
    }
    setPulling(true);
    setPullError(null);
    try {
      const result = await containersApi.pullImage(server.id, reference);
      toast.success(result?.taskId ? acceptedOrDone(result) : t('resourcesPage.imagePulled'));
      setPullOpen(false);
      setPullRef('');
      await load(true);
    } catch (cause) {
      const message = errorText(cause, t('common.operationFailed'));
      setPullError(message);
      toast.error(message, t('resourcesPage.pullImage'));
    } finally {
      setPulling(false);
    }
  };

  const upgradeApplications = async () => {
    if (busy || upgradeAppIds.length === 0) return;
    setBusy('upgrade');
    try {
      const result = await containersApi.upgradeSelectedImages(upgradeAppIds);
      toast.success(acceptedOrDone(result));
      await load(true);
    } catch (cause) {
      toast.error(errorText(cause, t('common.operationFailed')), t('resourcesPage.upgradeApplications'));
    } finally {
      setBusy(null);
    }
  };

  const upgradeAll = async () => {
    if (busy) return;
    setBusy('upgradeAll');
    try {
      const result = await containersApi.upgradeAllImages();
      toast.success(acceptedOrDone(result));
      await load(true);
    } catch (cause) {
      toast.error(errorText(cause, t('common.operationFailed')), t('resourcesPage.upgradeAllApplications'));
    } finally {
      setBusy(null);
    }
  };

  const prune = async () => {
    if (busy) return;
    setBusy('prune');
    try {
      const result = await containersApi.deleteUnusedImages(server.id);
      toast.success(acceptedOrDone(result));
      setPruneOpen(false);
      await load(true);
    } catch (cause) {
      toast.error(errorText(cause, t('common.operationFailed')), t('resourcesPage.pruneUnused'));
    } finally {
      setBusy(null);
    }
  };

  const removeImage = async () => {
    if (!deleteTarget || !deleteChecked || deletingId) return;
    setDeletingId(deleteTarget.id);
    try {
      const result = await containersApi.deleteImage(server.id, deleteTarget.id);
      toast.success(acceptedOrDone(result));
      setDeleteTarget(null);
      setDeleteChecked(false);
      await load(true);
    } catch (cause) {
      toast.error(errorText(cause, t('common.operationFailed')), t('common.delete'));
    } finally {
      setDeletingId(null);
    }
  };

  const menuItems: MenuItem[] = [
    {
      label: t('resourcesPage.upgradeApplications'),
      icon: <Sparkles size={14} />,
      disabled: upgradeAppIds.length === 0 || Boolean(busy),
      onSelect: () => { void upgradeApplications(); },
    },
    {
      label: t('resourcesPage.upgradeAllApplications'),
      icon: <Sparkles size={14} />,
      disabled: upgradeAppIds.length === 0 || Boolean(busy),
      onSelect: () => { void upgradeAll(); },
    },
    {
      label: t('resourcesPage.pruneUnused'),
      icon: <Eraser size={14} />,
      danger: true,
      disabled: unusedCount === 0 || Boolean(busy),
      onSelect: () => setPruneOpen(true),
      separatorBefore: true,
    },
  ];

  const imageStateBadge = (image: ImageDto) => {
    const tone = imageTone(image);
    const label = image.updateAvailable ? t('resourcesPage.updateAvailable') : image.inUse ? t('resourcesPage.inUse') : t('resourcesPage.unused');
    return (
      <div className="srv-cell-stack">
        <Badge tone={tone}>{label}</Badge>
        {image.lastError ? <span className="srv-tab__meta srv-tab__meta--warning text-caption">{image.lastError}</span> : null}
      </div>
    );
  };

  return (
    <div className="srv-tab srv-tab--fill srv-images" data-testid="server-images-tab">
      <div className="srv-tab__toolbar">
        <div className="srv-tab__toolbar-lead">
          <span className="srv-tab__summary text-caption">
            {t('serversPage.tab.images')}
            {snapshot ? ` · ${items.length}` : ''}
          </span>
          {snapshot?.stale ? <Badge tone="warning">{t('serversPage.staleData')}</Badge> : null}
          {snapshot?.refreshing ? <Badge tone="info">{t('resourcesPage.refreshing')}</Badge> : null}
          {snapshot?.lastRefreshedAt ? (
            <span className="srv-tab__meta text-caption">{t('resourcesPage.lastRefresh')}: {formatDateTime(snapshot.lastRefreshedAt, t('common.never'))}</span>
          ) : null}
          {snapshot?.lastRefreshError ? <span className="srv-tab__meta srv-tab__meta--warning text-caption">{snapshot.lastRefreshError}</span> : null}
        </div>
        <div className="srv-tab__toolbar-actions">
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={14} />}
            loading={busy === 'refresh' || loading}
            disabled={!allowed}
            onClick={() => { void refresh(); }}
          >
            {t('common.refresh')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={<Download size={14} />}
            disabled={!allowed}
            onClick={() => { setPullRef(''); setPullError(null); setPullOpen(true); }}
          >
            {t('resourcesPage.pullImage')}
          </Button>
          <Menu
            align="end"
            ariaLabel={t('common.moreActions')}
            trigger={<IconButton label={t('common.moreActions')} icon={<MoreHorizontal size={16} />} variant="secondary" size="sm" disabled={!allowed || Boolean(busy)} />}
            items={menuItems}
          />
        </div>
      </div>

      {blockReason ? (
        <InfoBar tone="warning" title={t('serversPage.tab.images')}>{t(blockReason)}</InfoBar>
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

      <Table wrapped stickyHeader density="sm" wrapClassName="fill-scroll" className="srv-table" aria-label={t('serversPage.tab.images')}>
        <thead>
          <tr>
            <th scope="col">{t('resourcesPage.image')}</th>
            <th scope="col">{t('resourcesPage.size')}</th>
            <th scope="col">{t('common.status')}</th>
            <th scope="col" className="srv-col-actions">{t('common.actions')}</th>
          </tr>
        </thead>
        <tbody>
          {loading && !snapshot && allowed ? (
            Array.from({ length: 5 }).map((_, index) => (
              <tr key={`skeleton-${index}`}>
                {Array.from({ length: 4 }).map((__, cell) => (
                  <td key={cell}><Skeleton width={cell === 3 ? 32 : '80%'} height={14} /></td>
                ))}
              </tr>
            ))
          ) : items.length === 0 ? (
            <TableEmptyRow colSpan={4}>
              <EmptyState
                compact
                icon={<ImageIcon size={22} />}
                title={t('resourcesPage.noImages')}
                description={blockReason ? t(blockReason) : t('resourcesPage.noImagesHint')}
              />
            </TableEmptyRow>
          ) : (
            items.map((image) => {
              const name = imageLabel(image);
              const deleteDisabled = image.inUse || deletingId === image.id || Boolean(busy) || !allowed;
              return (
                <tr key={image.id}>
                  <td className="u-break">
                    <div className="srv-cell-stack">
                      <span className="srv-cell-title u-mono">{name}</span>
                      <span className="text-caption muted u-mono">{image.id.slice(0, 12)}</span>
                    </div>
                  </td>
                  <td className="u-tabular srv-nowrap">{imageSize(image.size)}</td>
                  <td>{imageStateBadge(image)}</td>
                  <td className="srv-col-actions">
                    <div className="srv-row-actions">
                      <IconButton
                        label={t('common.delete')}
                        icon={<Trash2 size={15} />}
                        variant="ghost"
                        size="sm"
                        loading={deletingId === image.id}
                        disabled={deleteDisabled}
                        onClick={() => { if (!deleteDisabled) { setDeleteChecked(false); setDeleteTarget(image); } }}
                      />
                    </div>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </Table>

      <Dialog
        open={pullOpen}
        onOpenChange={(open) => { if (!pulling) setPullOpen(open); }}
        title={t('resourcesPage.pullImage')}
        description={t('resourcesPage.pullImageDescription')}
        size="md"
        dismissible={!pulling}
        footer={
          <>
            <Button variant="secondary" disabled={pulling} onClick={() => setPullOpen(false)}>{t('common.cancel')}</Button>
            <Button variant="primary" loading={pulling} onClick={() => { void pull(); }}>{t('resourcesPage.pullImage')}</Button>
          </>
        }
      >
        <FormField label={t('resourcesPage.image')} error={pullError} required>
          <Input
            value={pullRef}
            onChange={(event) => { setPullRef(event.target.value); if (pullError) setPullError(null); }}
            placeholder="nginx:latest"
            invalid={Boolean(pullError)}
            autoComplete="off"
            spellCheck={false}
            disabled={pulling}
          />
        </FormField>
      </Dialog>

      <ConfirmDialog
        open={pruneOpen}
        onOpenChange={(open) => { if (!busy) setPruneOpen(open); }}
        title={t('resourcesPage.pruneUnused')}
        description={t('resourcesPage.confirmDanger')}
        confirmLabel={t('resourcesPage.pruneUnused')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={busy === 'prune'}
        onConfirm={prune}
      >
        <p className="srv-confirm-impact">{t('resourcesPage.confirmDangerImpact')}</p>
        <p className="srv-confirm-impact">{t('resourcesPage.unused')}: {unusedCount}</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => { if (!open && !deletingId) { setDeleteTarget(null); setDeleteChecked(false); } }}
        title={`${t('common.delete')}${deleteTarget ? ` · ${imageLabel(deleteTarget)}` : ''}`}
        description={t('resourcesPage.confirmDanger')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={Boolean(deletingId)}
        onConfirm={removeImage}
      >
        <p className="srv-confirm-impact">{t('resourcesPage.confirmDangerImpact')}</p>
        <Checkbox
          checked={deleteChecked}
          onChange={(event) => setDeleteChecked(event.target.checked)}
          label={t('serversPage.confirmCheckbox')}
        />
      </ConfirmDialog>
    </div>
  );
}

export default ImagesTab;
