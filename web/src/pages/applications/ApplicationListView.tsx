import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  MoreHorizontal,
  Pencil,
  Play,
  PowerOff,
  Plus,
  RefreshCcw,
  ScrollText,
  Trash2,
  UploadCloud,
} from '@/icons';
import { applicationsApi } from '@/api/applications';
import type { ApplicationDto, ApplicationSummaryDto } from '@/types/applications';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  IconButton,
  InfoBar,
  Menu,
  Pagination,
  SearchInput,
  Skeleton,
  StatusBadge,
  Table,
  useToast,
  type MenuItem,
} from '@/components/ui';
import { useErrorDialog } from '@/components/ui/errorDialog';
import { Page, PageBody, PageHeader, PageToolbar } from '@/components/layout/Page';
import { useSessionStore } from '@/stores/session';
import { useI18n } from '@/i18n';
import { formatDateTime } from '@/utils/datetime';
import { applicationNodeCounts, applicationStatus, statusTone } from './model';
import { ApplicationLogsDialog } from './ApplicationLogsDialog';
import { AppErrorText } from './AppErrorNotice';

const PAGE_SIZE = 10;

interface RowEnrichment {
  loading?: boolean;
  image?: string;
  failed?: boolean;
}

export interface ApplicationListViewProps {
  refreshToken?: number;
  onCreate: () => void;
  onOpenDetail: (applicationId: string, search: URLSearchParams) => void;
  onOpenEdit?: (applicationId: string, search: URLSearchParams) => void;
}

/**
 * `/applications/apps` list (UI-APP-001/002/004/005/006/009/024).
 * URL state: `search`, `page`, `application` (highlighted selection).
 */
export function ApplicationListView({ refreshToken = 0, onCreate, onOpenDetail, onOpenEdit }: ApplicationListViewProps) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const toast = useToast();
  const notifyError = useErrorDialog();
  const [searchParams, setSearchParams] = useSearchParams();
  const canCreate = useSessionStore((state) => state.can('applications.edit'));
  const canEdit = canCreate;
  const canDeploy = useSessionStore((state) => state.can('applications.deploy'));

  const urlSearch = searchParams.get('search') ?? '';
  const rawPage = Number.parseInt(searchParams.get('page') ?? '1', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const selectedId = searchParams.get('application') ?? '';

  const [searchInput, setSearchInput] = useState(urlSearch);
  const [items, setItems] = useState<ApplicationSummaryDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [enrichment, setEnrichment] = useState<Record<string, RowEnrichment>>({});
  const enrichmentRef = useRef<Record<string, RowEnrichment>>({});
  const [busyKey, setBusyKey] = useState('');
  const [logsTarget, setLogsTarget] = useState<{ id: string; name: string } | null>(null);
  const [stopTarget, setStopTarget] = useState<ApplicationSummaryDto | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ApplicationDto | null>(null);
  const [deletePersistent, setDeletePersistent] = useState(false);
  const [deleteAcknowledge, setDeleteAcknowledge] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const lastSearchRef = useRef(urlSearch);

  // Sync the input when the URL changes from outside (back/forward, clear).
  useEffect(() => {
    if (urlSearch !== lastSearchRef.current) {
      lastSearchRef.current = urlSearch;
      setSearchInput(urlSearch);
    }
  }, [urlSearch]);

  // Debounced search → URL (replace, reset page to 1).
  useEffect(() => {
    if (searchInput === urlSearch) return;
    const timer = window.setTimeout(() => {
      lastSearchRef.current = searchInput;
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        if (searchInput.trim()) next.set('search', searchInput.trim());
        else next.delete('search');
        next.delete('page');
        return next;
      }, { replace: true });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput, urlSearch, setSearchParams]);

  const load = useCallback(async (silent = false) => {
    const seq = ++seqRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    if (silent) setRefreshing(true);
    else setLoading(true);
    if (!silent) setError('');
    try {
      const result = await applicationsApi.list(
        { page, pageSize: PAGE_SIZE, q: urlSearch.trim() || undefined },
        { signal: controller.signal },
      );
      if (seq !== seqRef.current) return;
      const list = result.items ?? [];
      setItems(list);
      setTotal(result.total ?? list.length);
      setError('');
    } catch (err) {
      if (seq !== seqRef.current || controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : t('v3.common.loadFailed'));
    } finally {
      if (seq === seqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [page, urlSearch, t]);

  useEffect(() => {
    void load();
    return () => {
      seqRef.current += 1;
      abortRef.current?.abort();
    };
  }, [load]);

  const lastRefreshTokenRef = useRef(refreshToken);
  useEffect(() => {
    if (refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken;
      if (refreshToken > 0) void load(true);
    }
  }, [refreshToken, load]);

  // Per-row image enrichment: summaries may omit `imageReference`; fetch the
  // full detail lazily per row and show a skeleton until it resolves.
  useEffect(() => {
    const missing = items.filter((item) => item.imageReference === undefined || item.imageReference === '');
    if (!missing.length) return;
    let cancelled = false;
    for (const item of missing) {
      const existing = enrichmentRef.current[item.id];
      if (existing && (existing.loading || existing.image !== undefined || existing.failed)) continue;
      enrichmentRef.current = { ...enrichmentRef.current, [item.id]: { loading: true } };
      setEnrichment({ ...enrichmentRef.current });
      applicationsApi.get(item.id).then((detail) => {
        if (cancelled) return;
        enrichmentRef.current = { ...enrichmentRef.current, [item.id]: { image: detail.imageReference || '' } };
        setEnrichment({ ...enrichmentRef.current });
      }).catch(() => {
        if (cancelled) return;
        enrichmentRef.current = { ...enrichmentRef.current, [item.id]: { failed: true } };
        setEnrichment({ ...enrichmentRef.current });
      });
    }
    return () => { cancelled = true; };
  }, [items]);

  function setParam(name: string, value: string | null, replace = false) {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value === null || value === '') next.delete(name);
      else next.set(name, value);
      return next;
    }, { replace });
  }

  function openDetail(id: string) {
    setParam('application', id, true);
    const preserved = new URLSearchParams();
    if (urlSearch.trim()) preserved.set('search', urlSearch.trim());
    if (page > 1) preserved.set('page', String(page));
    onOpenDetail(id, preserved);
  }

  function clearSearch() {
    setSearchInput('');
    lastSearchRef.current = '';
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('search');
      next.delete('page');
      return next;
    }, { replace: true });
  }

  async function runOperation(item: ApplicationSummaryDto, action: 'deploy' | 'stop' | 'update') {
    const key = `${action}:${item.id}`;
    setBusyKey(key);
    try {
      const result = action === 'deploy'
        ? await applicationsApi.deploy(item.id)
        : action === 'stop'
          ? await applicationsApi.stop(item.id)
          : await applicationsApi.updateImage(item.id);
      const id = result?.operationId || result?.deploymentId || result?.taskId || '';
      if (result?.noChange) toast.info(t('appsUi.deploy.noChange'));
      else toast.success(id ? t(`appsUi.${action === 'update' ? 'image' : action}.accepted`, { id }) : t(`appsUi.${action === 'update' ? 'image' : action}.acceptedNoId`));
    } catch (err) {
      notifyError(t('appsUi.action.failed'), err);
    } finally {
      await load(true);
      setBusyKey('');
    }
  }

  async function requestDelete(item: ApplicationSummaryDto) {
    setBusyKey(`delete-prepare:${item.id}`);
    try {
      // The list may not carry persistent data flags; read authoritative detail
      // before the confirmation dialog. Failure never opens the dialog.
      const detail = await applicationsApi.get(item.id);
      setDeleteTarget(detail);
      setDeletePersistent(Boolean(detail.hasPersistentData));
      setDeleteAcknowledge(false);
      setDeleteOpen(true);
    } catch (err) {
      notifyError(t('appsUi.delete.prepareFailed'), err);
    } finally {
      setBusyKey('');
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || !deleteAcknowledge) return;
    setBusyKey(`delete:${deleteTarget.id}`);
    try {
      await applicationsApi.delete(deleteTarget.id, deletePersistent);
      toast.success(t('applicationsPage.deleted'));
      setDeleteOpen(false);
      setDeleteTarget(null);
      // Clear the highlighted selection when it pointed at the deleted row.
      if (selectedId === deleteTarget.id) setParam('application', null, true);
      await load(true);
    } catch (err) {
      notifyError(t('appsUi.delete.failed'), err);
    } finally {
      setBusyKey('');
    }
  }

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasFilters = Boolean(urlSearch.trim());
  const rowBusy = busyKey !== '';

  // A page beyond the last page after deletion/filtering is clamped back.
  useEffect(() => {
    if (loading || refreshing) return;
    if (total > 0 && page > pageCount) setParam('page', pageCount > 1 ? String(pageCount) : null, true);
  }, [loading, refreshing, total, page, pageCount]);

  const rows = useMemo(() => items, [items]);
  const stoppedCount = useMemo(() => items.filter((item) => item.reconcileStopped).length, [items]);

  return (
    <Page>
      <PageHeader
        title={t('routes.applications.title')}
        actions={(
          <>
            <Button variant="secondary" size="sm" icon={<RefreshCcw size={14} />} loading={refreshing} onClick={() => void load(true)}>
              {t('v3.common.refresh')}
            </Button>
            {canCreate ? (
              <Button variant="primary" size="sm" icon={<Plus size={15} />} onClick={onCreate}>
                {t('applicationsPage.createApplication')}
              </Button>
            ) : null}
          </>
        )}
      />
      <PageBody>
        <div className="apps-stack apps-list">
          <PageToolbar>
            <div className="apps-list__search">
              <SearchInput
                value={searchInput}
                onChange={setSearchInput}
                onEnter={() => load(true)}
                placeholder={t('applicationsPage.searchPlaceholder')}
                ariaLabel={t('applicationsPage.searchPlaceholder')}
              />
            </div>
            <div className="apps-list__meta">
              {total > 0 ? <span className="apps-muted-text">{t('appsUi.list.total', { total })}</span> : null}
            </div>
          </PageToolbar>

          {stoppedCount > 0 ? (
            <InfoBar tone="warning" title={t('appsUi.list.reconcileStoppedSummary', { count: stoppedCount })}>
              {t('applicationsPage.reconcileStoppedHint')}
            </InfoBar>
          ) : null}

          {error && items.length > 0 ? (
            <InfoBar tone="warning" closable onClose={() => setError('')}>
              <span className="apps-inline-error">
                <AppErrorText error={error} />
                <Button size="sm" variant="secondary" onClick={() => void load(true)}>{t('v3.common.retry')}</Button>
              </span>
            </InfoBar>
          ) : null}

          {loading && !items.length ? (
            <div className="apps-list__skeleton" aria-busy="true" aria-label={t('v3.common.loading')}>
              <Skeleton height={40} />
              <Skeleton height={52} />
              <Skeleton height={52} />
              <Skeleton height={52} />
              <Skeleton height={52} />
            </div>
          ) : error && !items.length ? (
            <EmptyState
              title={t('v3.common.loadFailed')}
              description={error}
              action={<Button variant="secondary" icon={<RefreshCcw size={14} />} loading={loading} onClick={() => void load()}>{t('v3.common.retry')}</Button>}
            />
          ) : !items.length ? (
            <EmptyState
              title={hasFilters ? t('appsUi.list.noResultsTitle') : t('applicationsPage.emptyApplications')}
              description={hasFilters ? t('appsUi.list.noResultsHint') : t('appsUi.list.emptyHint')}
              action={hasFilters
                ? <Button variant="secondary" size="sm" onClick={clearSearch}>{t('appsUi.list.clearSearch')}</Button>
                : canCreate ? <Button variant="primary" size="sm" icon={<Plus size={15} />} onClick={onCreate}>{t('applicationsPage.createApplication')}</Button> : undefined}
            />
          ) : (
            <>
              <Table density="sm" stickyHeader wrapClassName="apps-table-wrap">
                <thead>
                  <tr>
                    <th scope="col">{t('appsUi.col.name')}</th>
                    <th scope="col">{t('appsUi.col.status')}</th>
                    <th scope="col">{t('appsUi.col.nodes')}</th>
                    <th scope="col">{t('appsUi.col.imageUpdate')}</th>
                    <th scope="col">{t('appsUi.col.updatedAt')}</th>
                    <th scope="col" className="apps-cell-right">{t('v3.common.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((item) => {
                    const imageInfo = enrichment[item.id];
                    const imageKnown = item.imageReference !== undefined ? item.imageReference : imageInfo?.image;
                    const selected = selectedId === item.id;
                    const planning = item.planningError;
                    const nodeSummary = applicationNodeCounts(item);
                    const status = applicationStatus(item);
                    const rowMenu: MenuItem[] = [];
                    if (canDeploy) {
                      rowMenu.push(
                        {
                          label: t('applicationsPage.disable'),
                          icon: <PowerOff size={15} aria-hidden="true" />,
                          disabled: rowBusy || !item.enabled,
                          onSelect: () => setStopTarget(item),
                        },
                        {
                          label: item.imageUpdateAvailable ? t('applicationsPage.updateImage') : t('applicationsPage.imageUpToDate'),
                          icon: <UploadCloud size={15} aria-hidden="true" />,
                          disabled: rowBusy || !item.imageUpdateAvailable,
                          onSelect: () => void runOperation(item, 'update'),
                        },
                      );
                    }
                    rowMenu.push({
                      label: t('applicationsPage.logs'),
                      icon: <ScrollText size={15} aria-hidden="true" />,
                      disabled: rowBusy,
                      separatorBefore: canEdit || canDeploy,
                      onSelect: () => setLogsTarget({ id: item.id, name: item.name }),
                    });
                    if (canEdit) {
                      rowMenu.push({
                        label: t('v3.common.delete'),
                        icon: <Trash2 size={15} aria-hidden="true" />,
                        danger: true,
                        disabled: rowBusy,
                        separatorBefore: true,
                        onSelect: () => void requestDelete(item),
                      });
                    }
                    return (
                      <tr key={item.id} data-application-id={item.id} data-selected={selected ? 'true' : undefined} className={selected ? 'is-selected' : undefined}>
                        <td>
                          <div className="apps-name-cell">
                            <button type="button" className="apps-name-link" onClick={() => openDetail(item.id)} title={item.name}>
                              {item.name}
                            </button>
                            <span className="apps-name-cell__sub">
                              {imageInfo?.loading && !imageKnown ? (
                                <Skeleton height={14} width={140} />
                              ) : imageKnown ? (
                                <code className="apps-mono-text apps-ellipsis" title={imageKnown}>{imageKnown}</code>
                              ) : (
                                <Badge tone="neutral">{t('appsUi.list.imageUnavailable')}</Badge>
                              )}
                            </span>
                          </div>
                        </td>
                        <td>
                          <div className="apps-status-cell">
                            <StatusBadge
                              status={status}
                              domain="generic"
                              tone={item.enabled ? 'success' : 'neutral'}
                              label={item.enabled ? t('applicationsPage.status.enabled') : t('applicationsPage.status.disabled')}
                            />
                            {planning ? (
                              <Badge tone={statusTone('failed')} title={planning.message || planning.code}>{t('appsUi.list.planningBlocked')}</Badge>
                            ) : null}
                            {item.reconcileStopped ? <Badge tone="warning">{t('appsUi.list.reconcileStopped')}</Badge> : null}
                            {item.lastError && !planning ? (
                              <AppErrorText error={item.lastError} className="apps-error-text" />
                            ) : null}
                          </div>
                        </td>
                        <td>
                          <div className="apps-badge-row">
                            {nodeSummary.healthy > 0 ? <Badge tone="success">{t('appsUi.bucket.healthy', { count: nodeSummary.healthy })}</Badge> : null}
                            {nodeSummary.abnormal > 0 ? <Badge tone="danger">{t('appsUi.bucket.abnormal', { count: nodeSummary.abnormal })}</Badge> : null}
                            {nodeSummary.deploying > 0 ? <Badge tone="warning">{t('appsUi.bucket.deploying', { count: nodeSummary.deploying })}</Badge> : null}
                            {!nodeSummary.healthy && !nodeSummary.abnormal && !nodeSummary.deploying ? <span className="apps-muted-text">—</span> : null}
                          </div>
                        </td>
                        <td>
                          <div className="apps-badge-row">
                            {item.imageUpdateAvailable ? (
                              <Badge tone="warning">{t('applicationsPage.imageUpdateAvailable')}</Badge>
                            ) : (
                              <Badge tone="neutral">{t('applicationsPage.imageUpToDate')}</Badge>
                            )}
                          </div>
                        </td>
                        <td className="apps-mono-cell" data-label={t('appsUi.col.updatedAt')}>{formatDateTime(item.updatedAt, '—')}</td>
                        <td>
                          <div className="apps-row-actions">
                            <Button size="sm" variant="secondary" onClick={() => openDetail(item.id)}>{t('v3.common.details')}</Button>
                            {canEdit ? (
                              <Button
                                size="sm"
                                variant="secondary"
                                icon={<Pencil size={14} aria-hidden="true" />}
                                disabled={rowBusy}
                                onClick={() => {
                                  if (onOpenEdit) onOpenEdit(item.id, searchParams);
                                  else navigate(`/applications/apps/${encodeURIComponent(item.id)}/edit`);
                                }}
                              >
                                {t('v3.common.edit')}
                              </Button>
                            ) : null}
                            {canDeploy ? (
                              <Button
                                size="sm"
                                variant="secondary"
                                icon={<Play size={14} aria-hidden="true" />}
                                loading={busyKey === `deploy:${item.id}`}
                                disabled={rowBusy}
                                onClick={() => void runOperation(item, 'deploy')}
                              >
                                {t('applicationsPage.sync')}
                              </Button>
                            ) : null}
                            <Menu
                              trigger={
                                <IconButton
                                  label={`${t('ui.moreActions')} ${item.name}`}
                                  icon={<MoreHorizontal size={16} aria-hidden="true" />}
                                  variant="ghost"
                                  size="sm"
                                  disabled={rowBusy}
                                />
                              }
                              items={rowMenu}
                              align="end"
                              ariaLabel={`${t('ui.moreActions')} ${item.name}`}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>

              <Pagination
                page={page}
                pageSize={PAGE_SIZE}
                total={total}
                disabled={loading || refreshing}
                onPageChange={(next) => setParam('page', next > 1 ? String(next) : null)}
                className="apps-list__pagination"
              />
            </>
          )}
        </div>
      </PageBody>

      <ApplicationLogsDialog
        open={Boolean(logsTarget)}
        applicationId={logsTarget?.id ?? ''}
        applicationName={logsTarget?.name ?? ''}
        onOpenChange={(next) => { if (!next) setLogsTarget(null); }}
      />

      <ConfirmDialog
        open={Boolean(stopTarget)}
        onOpenChange={(next) => { if (!next) setStopTarget(null); }}
        tone="danger"
        title={t('applicationsPage.disable')}
        description={t('appsUi.stop.description', { name: stopTarget?.name ?? '' })}
        confirmLabel={t('applicationsPage.disable')}
        cancelLabel={t('v3.common.cancel')}
        loading={Boolean(stopTarget && busyKey === `stop:${stopTarget.id}`)}
        onConfirm={() => {
          const target = stopTarget;
          setStopTarget(null);
          if (target) void runOperation(target, 'stop');
        }}
      />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={(next) => { if (!busyKey.startsWith('delete:')) { setDeleteOpen(next); if (!next) setDeleteTarget(null); } }}
        tone="danger"
        title={deletePersistent ? t('appsUi.delete.persistentTitle') : t('applicationsPage.deleteApplicationTitle')}
        description={deletePersistent
          ? t('appsUi.delete.persistentDescription', { name: deleteTarget?.name ?? '' })
          : t('applicationsPage.deleteApplicationDescription', { name: deleteTarget?.name ?? '' })}
        confirmLabel={t('v3.common.delete')}
        cancelLabel={t('v3.common.cancel')}
        confirmDisabled={!deleteAcknowledge}
        loading={Boolean(deleteTarget && busyKey === `delete:${deleteTarget.id}`)}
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
    </Page>
  );
}

export default ApplicationListView;
