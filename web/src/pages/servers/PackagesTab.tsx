import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PackageCheck, RefreshCw, RotateCw, ShieldAlert, Upload } from '@/icons';
import { packagesApi } from '@/api/packages';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  InfoBar,
  SearchInput,
  Select,
  Skeleton,
  Table,
  TableEmptyRow,
  useToast,
} from '@/components/ui';
import { useI18n } from '@/i18n';
import type { PackageUpdate, PackageUpdateList } from '@/types/resources';
import type { ServerDto } from '@/types/servers';
import { formatDateTime } from '@/utils/datetime';
import { serverRebootRequired, serverRebootRequiredPackages } from './model';
import {
  canMaintainPackages,
  filterPackages,
  packageBlockReason,
  packageUpdateKind,
  type PackageUpdateFilter,
} from './resourceModel';
import { errorText } from './tabUtils';

export interface PackagesTabProps {
  server: ServerDto;
  canRestart?: boolean;
  onRequestRestart?: () => void;
}

function acceptedText(result: { taskId?: string }, t: (key: string, params?: Record<string, string | number>) => string) {
  return result.taskId ? t('resourcesPage.taskAccepted', { taskId: result.taskId }) : t('resourcesPage.operationCompleted');
}

/** System → Packages tab (UI-SRV-018): pending package updates, selection, upgrade actions. */
export function PackagesTab({ server, canRestart = false, onRequestRestart }: PackagesTabProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [data, setData] = useState<PackageUpdateList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<PackageUpdateFilter>('all');
  const [selection, setSelection] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<'refresh' | 'selected' | 'all' | null>(null);
  const [upgradeAllOpen, setUpgradeAllOpen] = useState(false);
  const tokenRef = useRef(0);

  const blocked = packageBlockReason(server);
  const allowed = canMaintainPackages(server);

  const load = useCallback(async (silent: boolean) => {
    const token = ++tokenRef.current;
    if (!silent) setLoading(true);
    try {
      const next = await packagesApi.updates(server.id);
      if (token !== tokenRef.current) return;
      setData(next);
      setError(null);
      setSelection({});
    } catch (cause) {
      if (token !== tokenRef.current) return;
      setError(errorText(cause, t('resourcesPage.loadResourceFailed')));
    } finally {
      if (token === tokenRef.current) setLoading(false);
    }
  }, [server.id, t]);

  useEffect(() => {
    setData(null);
    setError(null);
    setSelection({});
    setSearch('');
    setKind('all');
    void load(false);
    return () => { tokenRef.current += 1; };
  }, [load]);

  const items = data?.updates ?? [];
  const counts = useMemo(() => {
    let security = 0;
    let regular = 0;
    let unknown = 0;
    for (const item of items) {
      const itemKind = packageUpdateKind(item);
      if (itemKind === 'security') security += 1;
      else if (itemKind === 'regular') regular += 1;
      else unknown += 1;
    }
    return { all: items.length, security, regular, unknown };
  }, [items]);

  const filtered = useMemo(() => filterPackages(items, search, kind), [items, search, kind]);
  // Only rows in the current snapshot/filter can be submitted (UI-SRV-018).
  const selectedNames = useMemo(
    () => filtered.filter((item) => selection[item.name]).map((item) => item.name),
    [filtered, selection],
  );
  const selectedVisible = useMemo(() => filtered.filter((item) => selection[item.name]).length, [filtered, selection]);
  const allVisibleSelected = filtered.length > 0 && selectedVisible === filtered.length;
  const someVisibleSelected = selectedVisible > 0 && !allVisibleSelected;

  // Drop selections that are hidden by the current search/type filter.
  useEffect(() => {
    setSelection((previous) => {
      const visible = new Set(filtered.map((item) => item.name));
      let changed = false;
      const next: Record<string, boolean> = {};
      for (const [name, checked] of Object.entries(previous)) {
        if (checked && visible.has(name)) next[name] = true;
        else changed = true;
      }
      return changed ? next : previous;
    });
  }, [filtered]);

  const toggleAll = (checked: boolean) => {
    setSelection((previous) => {
      const next = { ...previous };
      for (const item of filtered) {
        if (checked) next[item.name] = true;
        else delete next[item.name];
      }
      return next;
    });
  };

  const toggleOne = (name: string, checked: boolean) => {
    setSelection((previous) => {
      const next = { ...previous };
      if (checked) next[name] = true;
      else delete next[name];
      return next;
    });
  };

  const refreshMetadata = async () => {
    if (busy || !allowed) return;
    setBusy('refresh');
    try {
      const result = await packagesApi.refresh(server.id);
      if (result.taskId) toast.success(acceptedText(result, t));
      else toast.info(t('resourcesPage.refreshing'));
      await load(true);
    } catch (cause) {
      toast.error(errorText(cause, t('common.operationFailed')), t('resourcesPage.refreshMetadata'));
    } finally {
      setBusy(null);
    }
  };

  const upgradeSelected = async () => {
    if (busy || !allowed || !selectedNames.length) return;
    setBusy('selected');
    try {
      const result = await packagesApi.upgradeSelected(server.id, selectedNames);
      toast.success(acceptedText(result, t));
      setSelection({});
      await load(true);
    } catch (cause) {
      toast.error(errorText(cause, t('common.operationFailed')), t('resourcesPage.upgradeSelected'));
    } finally {
      setBusy(null);
    }
  };

  const upgradeAll = async () => {
    if (busy || !allowed) return;
    setBusy('all');
    try {
      const result = await packagesApi.upgradeAll(server.id);
      toast.success(acceptedText(result, t));
      setUpgradeAllOpen(false);
      setSelection({});
      await load(true);
    } catch (cause) {
      toast.error(errorText(cause, t('common.operationFailed')), t('resourcesPage.upgradeAll'));
    } finally {
      setBusy(null);
    }
  };

  const kindOptions = [
    { value: 'all', label: t('resourcesPage.filterAllUpdates', { count: counts.all }) },
    { value: 'security', label: t('resourcesPage.filterSecurityUpdates', { count: counts.security }) },
    { value: 'regular', label: t('resourcesPage.filterRegularUpdates', { count: counts.regular }) },
    { value: 'unknown', label: t('resourcesPage.filterUnknownUpdates', { count: counts.unknown }) },
  ];

  const renderUpdateBadge = (item: PackageUpdate) => {
    const itemKind = packageUpdateKind(item);
    if (itemKind === 'security') return <Badge tone="warning" icon={<ShieldAlert size={12} />}>{t('resourcesPage.securityUpdate')}</Badge>;
    if (itemKind === 'unknown') {
      return (
        <span title={t('resourcesPage.securityUnknownHint')}>
          <Badge tone="neutral">{t('resourcesPage.securityUnknown')}</Badge>
        </span>
      );
    }
    return <Badge tone="neutral">{t('resourcesPage.regularUpdate')}</Badge>;
  };

  return (
    <div className="srv-tab srv-tab--fill srv-packages" data-testid="server-packages-tab">
      <div className="srv-tab__toolbar">
        <div className="srv-tab__toolbar-lead">
          <span className="srv-tab__summary text-caption">{t('resourcesPage.packageSummary', { total: counts.all, security: counts.security, regular: counts.regular })}</span>
          {data?.lastRefreshedAt ? (
            <span className="srv-tab__meta text-caption">{t('resourcesPage.lastRefresh')}: {formatDateTime(data.lastRefreshedAt, t('common.never'))}</span>
          ) : null}
        </div>
        <div className="srv-tab__toolbar-actions">
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder={t('resourcesPage.searchPackages')}
            ariaLabel={t('resourcesPage.searchPackages')}
            className="srv-tab__search"
          />
          <Select
            value={kind}
            onChange={(event) => setKind(event.target.value as PackageUpdateFilter)}
            options={kindOptions}
            aria-label={t('resourcesPage.updateType')}
            className="srv-tab__filter"
          />
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={14} />}
            loading={busy === 'refresh' || Boolean(data?.refreshing)}
            disabled={!allowed || Boolean(busy)}
            onClick={() => { void refreshMetadata(); }}
          >
            {t('resourcesPage.refreshMetadata')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<Upload size={14} />}
            disabled={!allowed || Boolean(busy) || items.length === 0}
            onClick={() => setUpgradeAllOpen(true)}
          >
            {t('resourcesPage.upgradeAll')}
          </Button>
        </div>
      </div>

      {selectedNames.length > 0 ? (
        <div className="srv-batch-bar" data-testid="packages-batch-bar">
          <span className="srv-batch-bar__text">
            {t('resourcesPage.packagesSelectedCount', { count: selectedNames.length })}
          </span>
          <Button
            variant="primary"
            size="sm"
            icon={<PackageCheck size={14} />}
            loading={busy === 'selected'}
            disabled={!allowed || Boolean(busy)}
            onClick={() => { void upgradeSelected(); }}
          >
            {t('resourcesPage.upgradeSelected')}
          </Button>
        </div>
      ) : null}

      {serverRebootRequired(server) || data?.rebootRequired ? (() => {
        const isRequired = Boolean(data?.rebootRequired ?? serverRebootRequired(server));
        if (!isRequired) return null;
        const pkgs = data?.rebootRequiredPackages?.length ? data.rebootRequiredPackages : serverRebootRequiredPackages(server);
        return (
          <InfoBar tone="warning" title={t('serversPage.rebootRequiredTitle')} data-testid="packages-reboot-required">
            <div className="srv-reboot-banner">
              <div className="srv-reboot-banner__text">
                <span>{t('serversPage.rebootRequiredDescription')}</span>
                {pkgs.length > 0 ? (
                  <span className="srv-reboot-banner__pkgs text-caption">
                    {t('serversPage.rebootRequiredPackages', { packages: pkgs.join(', ') })}
                  </span>
                ) : null}
              </div>
              {canRestart && onRequestRestart ? (
                <Button variant="secondary" size="sm" icon={<RotateCw size={14} aria-hidden />} onClick={onRequestRestart}>
                  {t('serversPage.restart')}
                </Button>
              ) : null}
            </div>
          </InfoBar>
        );
      })() : null}
      {blocked ? (
        <InfoBar tone="warning" title={t('resourcesPage.upgradeAll')}>{t(blocked)}</InfoBar>
      ) : null}
      {error ? (
        <InfoBar tone={data ? 'warning' : 'danger'} title={t('resourcesPage.loadResourceFailed')}>
          <div className="srv-inline-error">
            <span>{error}</span>
            <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} loading={loading} onClick={() => { void load(Boolean(data)); }}>
              {t('common.retry')}
            </Button>
          </div>
        </InfoBar>
      ) : null}

      <Table wrapped stickyHeader density="sm" wrapClassName="fill-scroll" className="srv-table" aria-label={t('serversPage.tab.packages')}>
        <thead>
          <tr>
            <th scope="col" className="srv-col-check">
              <Checkbox
                aria-label={t('serversPage.selectAllRows')}
                checked={allVisibleSelected}
                indeterminate={someVisibleSelected}
                disabled={filtered.length === 0}
                onChange={(event) => toggleAll(event.target.checked)}
              />
            </th>
            <th scope="col">{t('serversPage.name')}</th>
            <th scope="col">{t('resourcesPage.installedVersion')}</th>
            <th scope="col">{t('resourcesPage.candidateVersion')}</th>
            <th scope="col">{t('resourcesPage.updateType')}</th>
          </tr>
        </thead>
        <tbody>
          {loading && !data ? (
            Array.from({ length: 5 }).map((_, index) => (
              <tr key={`skeleton-${index}`}>
                {Array.from({ length: 5 }).map((__, cell) => (
                  <td key={cell}><Skeleton width={cell === 0 ? 18 : '80%'} height={14} /></td>
                ))}
              </tr>
            ))
          ) : filtered.length === 0 ? (
            <TableEmptyRow colSpan={5}>
              <EmptyState
                compact
                icon={<PackageCheck size={22} />}
                title={items.length === 0 ? t('resourcesPage.noPackages') : t('common.filterEmpty')}
                description={items.length === 0 ? t('resourcesPage.noPackagesHint') : t('common.filterEmptyHint')}
              />
            </TableEmptyRow>
          ) : (
            filtered.map((item) => (
              <tr key={item.name}>
                <td className="srv-col-check">
                  <Checkbox
                    aria-label={t('serversPage.selectRow', { name: item.name })}
                    checked={Boolean(selection[item.name])}
                    onChange={(event) => toggleOne(item.name, event.target.checked)}
                  />
                </td>
                <td className="u-break"><span className="u-mono">{item.name}</span></td>
                <td className="u-mono srv-cell-nowrap">{item.installedVersion || '—'}</td>
                <td className="u-mono srv-cell-nowrap">{item.candidateVersion || '—'}</td>
                <td>{renderUpdateBadge(item)}</td>
              </tr>
            ))
          )}
        </tbody>
      </Table>

      <ConfirmDialog
        open={upgradeAllOpen}
        onOpenChange={(open) => { if (!busy) setUpgradeAllOpen(open); }}
        title={t('resourcesPage.upgradeAll')}
        description={t('resourcesPage.confirmDanger')}
        confirmLabel={t('resourcesPage.upgradeAll')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={busy === 'all'}
        onConfirm={upgradeAll}
      >
        <p className="srv-confirm-impact">{t('resourcesPage.confirmUpgradeAllImpact')}</p>
      </ConfirmDialog>
    </div>
  );
}

export default PackagesTab;
