import { Network as NetworkIcon, RefreshCw, Trash2 } from '@/icons';
import { containersApi } from '@/api/containers';
import {
  Badge,
  Button,
  EmptyState,
  IconButton,
  InfoBar,
  Skeleton,
  Table,
  TableEmptyRow,
  useToast,
} from '@/components/ui';
import { useI18n } from '@/i18n';
import type { NetworkDto } from '@/types/resources';
import type { ServerDto } from '@/types/servers';
import { canUseDockerResources, dockerBlockReason } from './resourceModel';
import { useDockerSnapshot } from './useDockerSnapshot';

export interface NetworksTabProps {
  server: ServerDto;
}

/** Resources → Networks tab (UI-SRV-018): read-only topology list; delete is intentionally disabled. */
export function NetworksTab({ server }: NetworksTabProps) {
  const { t } = useI18n();
  const toast = useToast();
  const allowed = canUseDockerResources(server);
  const blockReason = dockerBlockReason(server);
  const { snapshot, loading, error, busy, reload, manualRefresh } = useDockerSnapshot<NetworkDto>({
    serverId: server.id,
    allowed,
    autoRefreshEmpty: true,
    load: containersApi.networks,
    refresh: containersApi.refreshNetworks,
    loadFailedText: t('resourcesPage.loadResourceFailed'),
    taskAcceptedText: (taskId) => t('resourcesPage.taskAccepted', { taskId }),
    onRefreshAccepted: (message) => toast.info(message),
    onRefreshError: (message) => toast.error(message, t('common.refresh')),
  });

  const items = snapshot?.items ?? [];

  return (
    <div className="srv-tab srv-tab--fill srv-networks" data-testid="server-networks-tab">
      <div className="srv-tab__toolbar">
        <div className="srv-tab__toolbar-lead">
          <span className="srv-tab__summary text-caption">
            {t('serversPage.tab.networks')}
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
        </div>
      </div>

      {blockReason ? <InfoBar tone="warning" title={t('serversPage.tab.networks')}>{t(blockReason)}</InfoBar> : null}
      <InfoBar tone="info" title={t('resourcesPage.networkReadonly')}>{t('resourcesPage.networkDeleteUnavailable')}</InfoBar>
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

      <Table wrapped stickyHeader density="sm" wrapClassName="fill-scroll" className="srv-table" aria-label={t('serversPage.tab.networks')}>
        <thead>
          <tr>
            <th scope="col">{t('common.name')}</th>
            <th scope="col">{t('resourcesPage.driver')}</th>
            <th scope="col">{t('resourcesPage.scope')}</th>
            <th scope="col">{t('common.type')}</th>
            <th scope="col" className="srv-col-actions">{t('common.actions')}</th>
          </tr>
        </thead>
        <tbody>
          {loading && !snapshot && allowed ? (
            Array.from({ length: 4 }).map((_, index) => (
              <tr key={`skeleton-${index}`}>
                {Array.from({ length: 5 }).map((__, cell) => (
                  <td key={cell}><Skeleton width={cell === 4 ? 32 : '75%'} height={14} /></td>
                ))}
              </tr>
            ))
          ) : items.length === 0 ? (
            <TableEmptyRow colSpan={5}>
              <EmptyState
                compact
                icon={<NetworkIcon size={22} />}
                title={t('resourcesPage.noNetworks')}
                description={blockReason ? t(blockReason) : t('resourcesPage.noNetworksHint')}
              />
            </TableEmptyRow>
          ) : (
            items.map((row) => (
              <tr key={row.id || row.name}>
                <td className="u-break">
                  <span className="srv-cell-title">{row.name}</span>
                </td>
                <td>{row.driver || '—'}</td>
                <td>{row.scope || '—'}</td>
                <td>
                  <Badge tone={row.internal ? 'neutral' : 'info'}>{row.internal ? t('resourcesPage.internal') : t('resourcesPage.external')}</Badge>
                </td>
                <td className="srv-col-actions">
                  <div className="srv-row-actions">
                    <span title={t('resourcesPage.networkDeleteUnavailable')}>
                      <IconButton
                        label={t('common.delete')}
                        icon={<Trash2 size={15} />}
                        variant="ghost"
                        size="sm"
                        disabled
                      />
                    </span>
                  </div>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </Table>
    </div>
  );
}

export default NetworksTab;
