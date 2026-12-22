import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, Eye, MoreHorizontal, Pencil, Plus, RefreshCw, Trash2 } from '@/icons';
import { Page, PageBody, PageHeader, PageToolbar } from '@/components/layout/Page';
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  IconButton,
  InfoBar,
  Menu,
  Pagination,
  SearchInput,
  Spinner,
  Table,
  TableEmptyRow,
  useToast,
  type MenuItem,
} from '@/components/ui';
import { dnsApi } from '@/api/dns';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import type { DnsDomainDto, DnsRecordDto, DnsRecordSnapshot } from '@/types/dns';
import { formatDateTime } from '@/utils/datetime';
import { domainTone } from './model';
import { DomainFormDialog, RecordFormDialog } from './DnsDialogs';
import { SecretRevealDialog, type SecretRevealItem } from '../certificates/SecretRevealDialog';
import './dns.css';

const PAGE_SIZE = 50;

type DomainDialogState = { mode: 'create' | 'edit'; domain: DnsDomainDto | null } | null;
type RecordDialogState = { domain: DnsDomainDto; record: DnsRecordDto | null } | null;
type DeleteTarget =
  | { kind: 'domain'; domain: DnsDomainDto }
  | { kind: 'record'; record: DnsRecordDto }
  | null;

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function isAbortError(error: unknown) {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

/**
 * DNS management: Cloudflare domains + their DNS records.
 *
 * The list is server-paginated and filtered through URL state (`q`, `page`);
 * opening a domain stores `domain=<id>` so the record view survives reloads
 * and browser navigation. All queries and confirmations are URL/state driven
 * so the page never scrolls the document on desktop.
 */
export default function DnsPage() {
  const { t } = useI18n();
  const toast = useToast();
  const location = useLocation();
  const navigate = useNavigate();
  const permissions = useSessionStore((state) => state.permissions);
  const canManage = permissions.includes('dns.manage');

  const params = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const q = params.get('q') ?? '';
  const parsedPage = Number.parseInt(params.get('page') ?? '1', 10);
  const page = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const domainId = params.get('domain') ?? '';
  const showDetail = Boolean(domainId);

  const updateQuery = useCallback(
    (patch: Record<string, string | undefined>, options?: { replace?: boolean }) => {
      const next = new URLSearchParams(location.search);
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined || value === '') next.delete(key);
        else next.set(key, value);
      }
      const search = next.toString();
      navigate(
        { pathname: location.pathname, search: search ? `?${search}` : '' },
        { replace: options?.replace ?? true },
      );
    },
    [location.pathname, location.search, navigate],
  );

  /* ------------------------------------------------------------------ */
  /* Domain list                                                        */
  /* ------------------------------------------------------------------ */
  const [domains, setDomains] = useState<DnsDomainDto[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [listReloadKey, setListReloadKey] = useState(0);
  const [searchText, setSearchText] = useState(q);
  const [domainDialog, setDomainDialog] = useState<DomainDialogState>(null);

  useEffect(() => {
    setSearchText(q);
  }, [q]);

  // Debounced search: typing updates the URL after a short pause and resets
  // pagination; the fetch effect below is driven by the URL value so back /
  // forward and reloads restore the same result set.
  useEffect(() => {
    if (searchText === q) return;
    const timer = window.setTimeout(() => {
      updateQuery({ q: searchText || undefined, page: undefined }, { replace: true });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchText, q, updateQuery]);

  const reloadList = useCallback(() => {
    setListReloadKey((key) => key + 1);
  }, []);

  useEffect(() => {
    let active = true;
    setListLoading(true);
    setListError('');
    dnsApi
      .listDomainPage({ page, pageSize: PAGE_SIZE, q: q || undefined })
      .then((result) => {
        if (!active) return;
        const maxPage = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
        if (page > maxPage) {
          updateQuery({ page: maxPage > 1 ? String(maxPage) : undefined }, { replace: true });
          return;
        }
        setDomains(result.items);
        setTotal(result.total);
        setListLoading(false);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setListError(errorMessage(error, t('common.loadFailed')));
        setListLoading(false);
      });
    return () => {
      active = false;
    };
  }, [page, q, listReloadKey, t, updateQuery]);

  /* ------------------------------------------------------------------ */
  /* Active domain + record snapshot                                    */
  /* ------------------------------------------------------------------ */
  const [activeDomain, setActiveDomain] = useState<DnsDomainDto | null>(null);
  const [detailResolving, setDetailResolving] = useState(false);
  const [detailResolveError, setDetailResolveError] = useState('');
  const [detailNotFound, setDetailNotFound] = useState(false);
  const [resolveReloadKey, setResolveReloadKey] = useState(0);

  useEffect(() => {
    if (!domainId) {
      setActiveDomain(null);
      setDetailResolving(false);
      setDetailResolveError('');
      setDetailNotFound(false);
      return;
    }
    if (activeDomain?.id === domainId) return;
    const fromList = domains.find((item) => item.id === domainId);
    if (fromList) {
      setActiveDomain(fromList);
      setDetailResolving(false);
      setDetailResolveError('');
      setDetailNotFound(false);
      return;
    }
    if (listLoading) return;
    let active = true;
    setDetailResolving(true);
    setDetailResolveError('');
    setDetailNotFound(false);
    dnsApi
      .listDomains()
      .then((all) => {
        if (!active) return;
        const found = all.find((item) => item.id === domainId);
        if (found) {
          setActiveDomain(found);
        } else {
          setActiveDomain(null);
          setDetailNotFound(true);
        }
      })
      .catch((error: unknown) => {
        if (!active) return;
        setActiveDomain(null);
        setDetailResolveError(errorMessage(error, t('common.loadFailed')));
      })
      .finally(() => {
        if (active) setDetailResolving(false);
      });
    return () => {
      active = false;
    };
  }, [domainId, domains, listLoading, activeDomain?.id, resolveReloadKey, t]);

  const [snapshot, setSnapshot] = useState<DnsRecordSnapshot | null>(null);
  const [recordsLoading, setRecordsLoading] = useState(false);
  const [recordsError, setRecordsError] = useState('');
  const [recordsReloadKey, setRecordsReloadKey] = useState(0);
  const [recordsRefreshPending, setRecordsRefreshPending] = useState(false);
  const snapshotDomainRef = useRef('');

  useEffect(() => {
    const id = activeDomain?.id ?? '';
    if (!id) {
      snapshotDomainRef.current = '';
      setSnapshot(null);
      setRecordsLoading(false);
      setRecordsError('');
      return;
    }
    if (snapshotDomainRef.current !== id) {
      snapshotDomainRef.current = id;
      setSnapshot(null);
    }
    const controller = new AbortController();
    setRecordsLoading(true);
    setRecordsError('');
    dnsApi
      .listRecords(id, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setSnapshot(next);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || isAbortError(error)) return;
        setRecordsError(errorMessage(error, t('common.loadFailed')));
      })
      .finally(() => {
        if (!controller.signal.aborted) setRecordsLoading(false);
      });
    return () => controller.abort();
  }, [activeDomain?.id, recordsReloadKey, t]);

  /* ------------------------------------------------------------------ */
  /* Navigation helpers                                                 */
  /* ------------------------------------------------------------------ */
  const openDomain = useCallback(
    (domain: DnsDomainDto) => {
      setActiveDomain(domain);
      updateQuery({ domain: domain.id }, { replace: false });
    },
    [updateQuery],
  );

  const closeDomain = useCallback(() => {
    setActiveDomain(null);
    setSnapshot(null);
    snapshotDomainRef.current = '';
    updateQuery({ domain: undefined }, { replace: true });
  }, [updateQuery]);

  const handlePageChange = useCallback(
    (next: number) => {
      updateQuery({ page: next > 1 ? String(next) : undefined });
    },
    [updateQuery],
  );

  const handleRefreshList = useCallback(() => {
    reloadList();
  }, [reloadList]);

  async function handleRefreshRecords() {
    if (!activeDomain || recordsRefreshPending) return;
    setRecordsRefreshPending(true);
    try {
      const accepted = await dnsApi.refreshRecords(activeDomain.id);
      toast.success(
        accepted?.taskId
          ? t('dnsPage.recordsRefreshAccepted', { taskId: accepted.taskId })
          : t('dnsPage.recordsRefreshAcceptedWithoutId'),
      );
      setRecordsReloadKey((key) => key + 1);
    } catch (error) {
      toast.error(errorMessage(error, t('common.operationFailed')));
    } finally {
      setRecordsRefreshPending(false);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Secret reveal                                                      */
  /* ------------------------------------------------------------------ */
  const [secretTarget, setSecretTarget] = useState<DnsDomainDto | null>(null);
  const [secretLoading, setSecretLoading] = useState(false);
  const [secretError, setSecretError] = useState('');
  const [secretItems, setSecretItems] = useState<SecretRevealItem[]>([]);
  const secretRequestRef = useRef(0);

  const openSecret = useCallback(
    async (domain: DnsDomainDto) => {
      const requestId = secretRequestRef.current + 1;
      secretRequestRef.current = requestId;
      setSecretTarget(domain);
      setSecretLoading(true);
      setSecretError('');
      setSecretItems([]);
      try {
        const secret = await dnsApi.domainSecret(domain.id);
        if (requestId !== secretRequestRef.current) return;
        setSecretItems(
          secret.apiToken
            ? [
                {
                  key: 'apiToken',
                  label: t('dnsPage.apiToken'),
                  value: secret.apiToken,
                  masked: true,
                  filename: `${secret.name || domain.name}-token.txt`,
                },
              ]
            : [],
        );
      } catch (error) {
        if (requestId !== secretRequestRef.current) return;
        setSecretError(errorMessage(error, t('common.loadFailed')));
      } finally {
        if (requestId === secretRequestRef.current) setSecretLoading(false);
      }
    },
    [t],
  );

  function closeSecret() {
    secretRequestRef.current += 1;
    setSecretTarget(null);
    setSecretLoading(false);
  }

  /* ------------------------------------------------------------------ */
  /* Delete domain / record                                             */
  /* ------------------------------------------------------------------ */
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget>(null);
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);

  function askDelete(target: DeleteTarget) {
    setDeleteError('');
    setDeleting(false);
    setDeleteTarget(target);
  }

  function closeDelete() {
    if (deleting) return;
    setDeleteTarget(null);
    setDeleteError('');
  }

  async function confirmDelete() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError('');
    try {
      if (deleteTarget.kind === 'domain') {
        const removedId = deleteTarget.domain.id;
        await dnsApi.deleteDomain(removedId);
        toast.success(t('dnsPage.domainDeleted'));
        setDeleteTarget(null);
        if (domainId === removedId) closeDomain();
        reloadList();
      } else {
        if (!activeDomain) return;
        await dnsApi.deleteRecord(activeDomain.id, deleteTarget.record.id);
        toast.success(t('dnsPage.recordDeleted'));
        setDeleteTarget(null);
        setRecordsReloadKey((key) => key + 1);
      }
    } catch (error) {
      const message = errorMessage(error, t('dnsPage.deleteFailed'));
      setDeleteError(message);
      toast.error(message);
    } finally {
      setDeleting(false);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Saved callbacks                                                    */
  /* ------------------------------------------------------------------ */
  function handleDomainSaved(saved: DnsDomainDto, mode: 'create' | 'edit') {
    setDomainDialog(null);
    if (mode === 'edit' && activeDomain?.id === saved.id) setActiveDomain(saved);
    reloadList();
  }

  function handleRecordSaved() {
    setRecordDialog(null);
    setRecordsReloadKey((key) => key + 1);
  }

  const [recordDialog, setRecordDialog] = useState<RecordDialogState>(null);

  const recordToneErrorId = domainId && recordsError ? domainId : undefined;
  const detailTitle = activeDomain?.name ?? '';

  const headerActions = showDetail ? (
    <>
      <Button
        variant="secondary"
        size="sm"
        icon={<RefreshCw aria-hidden="true" />}
        loading={recordsRefreshPending || recordsLoading}
        disabled={!activeDomain}
        onClick={() => void handleRefreshRecords()}
      >
        {t('dnsPage.refreshRecords')}
      </Button>
      {canManage ? (
        <Button
          variant="primary"
          size="sm"
          icon={<Plus aria-hidden="true" />}
          disabled={!activeDomain}
          onClick={() => activeDomain && setRecordDialog({ domain: activeDomain, record: null })}
        >
          {t('dnsPage.addRecord')}
        </Button>
      ) : null}
    </>
  ) : (
    <>
      <Button
        variant="secondary"
        size="sm"
        icon={<RefreshCw aria-hidden="true" />}
        loading={listLoading}
        onClick={handleRefreshList}
      >
        {t('common.refresh')}
      </Button>
      {canManage ? (
        <Button
          variant="primary"
          size="sm"
          icon={<Plus aria-hidden="true" />}
          onClick={() => setDomainDialog({ mode: 'create', domain: null })}
        >
          {t('dnsPage.addDomain')}
        </Button>
      ) : null}
    </>
  );

  return (
    <Page className="dns-page">
      <PageHeader title={t('routes.dns.title')} description={t('routes.dns.description')} actions={headerActions} />
      <PageBody fill>
        <div className="dns-viewport">
          {/* ----------------------------- domain list ----------------------------- */}
          <section
            className="dns-layer dns-layer--list"
            aria-label={t('routes.dns.title')}
            aria-hidden={showDetail || undefined}
            inert={showDetail}
          >
            <PageToolbar className="dns-toolbar">
              <SearchInput
                className="dns-search"
                value={searchText}
                onChange={setSearchText}
                  placeholder={t('dnsPage.searchDomainsPlaceholder')}
                ariaLabel={t('common.search')}
              />
              {q && !listError ? (
                <span className="text-caption dns-count" aria-live="polite">
                  {t('dnsPage.zones')} · {total}
                </span>
              ) : null}
            </PageToolbar>

            {listError ? (
              <div className="dns-state fill-scroll">
                <EmptyState
                  icon={<RefreshCw aria-hidden="true" />}
                  title={t('common.loadFailed')}
                  description={listError}
                  action={
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<RefreshCw aria-hidden="true" />}
                      onClick={handleRefreshList}
                    >
                      {t('common.retry')}
                    </Button>
                  }
                />
              </div>
            ) : (
              <>
                <div className="dns-table-region" aria-busy={listLoading || undefined}>
                  <Table wrapped stickyHeader wrapClassName="fill-scroll" className="dns-table">
                    <thead>
                      <tr>
                        <th scope="col">{t('common.name')}</th>
                        <th scope="col">{t('dnsPage.provider')}</th>
                        <th scope="col">{t('dnsPage.updatedAt')}</th>
                        <th scope="col" className="dns-col-actions">
                          {t('common.actions')}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {listLoading && domains.length === 0 ? (
                        <TableEmptyRow colSpan={4}>
                          <span className="row dns-loading">
                            <Spinner size="sm" /> {t('common.loading')}
                          </span>
                        </TableEmptyRow>
                      ) : null}
                      {!listLoading && domains.length === 0 && !q ? (
                        <TableEmptyRow colSpan={4}>
                          <EmptyState
                            compact
                            icon={<Plus aria-hidden="true" />}
                            title={t('dnsPage.noDomains')}
                            description={t('dnsPage.noDomainsHint')}
                            action={
                              canManage ? (
                                <Button
                                  variant="primary"
                                  size="sm"
                                  icon={<Plus aria-hidden="true" />}
                                  onClick={() => setDomainDialog({ mode: 'create', domain: null })}
                                >
                                  {t('dnsPage.addDomain')}
                                </Button>
                              ) : undefined
                            }
                          />
                        </TableEmptyRow>
                      ) : null}
                      {!listLoading && domains.length === 0 && q ? (
                        <TableEmptyRow colSpan={4}>
                          <EmptyState
                            compact
                            title={t('common.filterEmpty')}
                            description={t('common.filterEmptyHint')}
                            action={
                              <Button variant="secondary" size="sm" onClick={() => setSearchText('')}>
                                {t('common.clearSearch')}
                              </Button>
                            }
                          />
                        </TableEmptyRow>
                      ) : null}
                      {domains.map((domain) => {
                        const domainMenu: MenuItem[] = canManage
                          ? [
                              {
                                label: t('secrets.reveal'),
                                icon: <Eye size={15} aria-hidden="true" />,
                                onSelect: () => void openSecret(domain),
                              },
                              {
                                label: t('common.edit'),
                                icon: <Pencil size={15} aria-hidden="true" />,
                                onSelect: () => setDomainDialog({ mode: 'edit', domain }),
                              },
                              {
                                label: t('common.delete'),
                                icon: <Trash2 size={15} aria-hidden="true" />,
                                danger: true,
                                separatorBefore: true,
                                onSelect: () => askDelete({ kind: 'domain', domain }),
                              },
                            ]
                          : [];
                        return (
                        <tr key={domain.id} data-domain-id={domain.id}>
                          <td>
                            <strong className="dns-cell-name">{domain.name}</strong>
                          </td>
                          <td>
                            <Badge tone={domainTone(domain, domain.id === recordToneErrorId ? domain.id : undefined)}>
                              {domain.provider}
                            </Badge>
                          </td>
                          <td className="dns-cell-muted">{formatDateTime(domain.updatedAt, t('common.never'))}</td>
                          <td className="dns-col-actions">
                            <div className="dns-actions">
                              <Button variant="secondary" size="sm" onClick={() => openDomain(domain)}>
                                {t('dnsPage.manageRecords')}
                              </Button>
                              {domainMenu.length > 0 ? (
                                <Menu
                                  trigger={
                                    <IconButton
                                      label={`${t('ui.moreActions')} ${domain.name}`}
                                      icon={<MoreHorizontal size={16} aria-hidden="true" />}
                                      variant="ghost"
                                      size="sm"
                                    />
                                  }
                                  items={domainMenu}
                                  align="end"
                                  ariaLabel={`${t('ui.moreActions')} ${domain.name}`}
                                />
                              ) : null}
                            </div>
                          </td>
                        </tr>
                        );
                      })}
                    </tbody>
                  </Table>
                </div>
                {!listError && total > 0 ? (
                  <Pagination
                    className="dns-pagination"
                    page={page}
                    pageSize={PAGE_SIZE}
                    total={total}
                    onPageChange={handlePageChange}
                    disabled={listLoading}
                  />
                ) : null}
              </>
            )}
          </section>

          {/* ----------------------------- record detail --------------------------- */}
          {showDetail ? (
            <section
              className="dns-layer dns-layer--detail"
              aria-label={detailTitle ? `${t('dnsPage.records')} · ${detailTitle}` : t('dnsPage.records')}
            >
              <div className="dns-detail-header">
                <div className="dns-detail-heading">
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<ArrowLeft aria-hidden="true" />}
                    onClick={closeDomain}
                  >
                    {t('common.back')}
                  </Button>
                  <h2 className="dns-detail-title">{activeDomain?.name ?? detailTitle}</h2>
                  {activeDomain ? (
                    <Badge tone={domainTone(activeDomain, domainId === recordToneErrorId ? domainId : undefined)}>
                      {activeDomain.provider}
                    </Badge>
                  ) : null}
                  {snapshot?.stale ? <Badge tone="warning">{t('dnsPage.staleSnapshot')}</Badge> : null}
                </div>
                <div className="dns-detail-meta">
                  {snapshot?.observedAt ? (
                    <span className="text-caption">
                      {t('dnsPage.snapshotAt', { time: formatDateTime(snapshot.observedAt, t('common.never')) })}
                    </span>
                  ) : null}
                </div>
              </div>

              {!activeDomain && detailResolving ? (
                <div className="dns-state fill-scroll" role="status">
                  <span className="row dns-loading">
                    <Spinner size="sm" /> {t('common.loading')}
                  </span>
                </div>
              ) : null}

              {!activeDomain && !detailResolving && detailResolveError ? (
                <div className="dns-state fill-scroll">
                  <EmptyState
                    icon={<RefreshCw aria-hidden="true" />}
                    title={t('common.loadFailed')}
                    description={detailResolveError}
                    action={
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<RefreshCw aria-hidden="true" />}
                        onClick={() => setResolveReloadKey((key) => key + 1)}
                      >
                        {t('common.retry')}
                      </Button>
                    }
                  />
                </div>
              ) : null}

              {!activeDomain && !detailResolving && !detailResolveError && detailNotFound ? (
                <div className="dns-state fill-scroll">
                  <EmptyState
                    icon={<RefreshCw aria-hidden="true" />}
                    title={t('dnsPage.domainNotFound')}
                    description={t('dnsPage.selectDomainHint')}
                    action={
                      <Button variant="secondary" size="sm" icon={<ArrowLeft aria-hidden="true" />} onClick={closeDomain}>
                        {t('common.back')}
                      </Button>
                    }
                  />
                </div>
              ) : null}

              {activeDomain ? (
                <>
                  {snapshot?.refreshing ? (
                    <InfoBar tone="info" className="dns-notice">
                      {t('dnsPage.recordsRefreshing')}
                    </InfoBar>
                  ) : null}
                  {snapshot?.lastRefreshError ? (
                    <InfoBar tone="danger" className="dns-notice">
                      {t('dnsPage.recordsRefreshFailed', { message: snapshot.lastRefreshError })}
                    </InfoBar>
                  ) : null}

                  {recordsError ? (
                    <div className="dns-state fill-scroll">
                      <EmptyState
                        icon={<RefreshCw aria-hidden="true" />}
                        title={t('dnsPage.recordsLoadFailed')}
                        description={recordsError}
                        action={
                          <Button
                            variant="secondary"
                            size="sm"
                            icon={<RefreshCw aria-hidden="true" />}
                            onClick={() => setRecordsReloadKey((key) => key + 1)}
                          >
                            {t('common.retry')}
                          </Button>
                        }
                      />
                    </div>
                  ) : (
                    <div className="dns-table-region" aria-busy={recordsLoading || undefined}>
                      <Table wrapped stickyHeader wrapClassName="fill-scroll" className="dns-table">
                        <thead>
                          <tr>
                            <th scope="col" className="dns-col-type">
                              {t('common.type')}
                            </th>
                            <th scope="col">{t('dnsPage.recordName')}</th>
                            <th scope="col">{t('dnsPage.recordValue')}</th>
                            <th scope="col" className="dns-col-ttl">
                              {t('dnsPage.ttl')}
                            </th>
                            {canManage ? (
                              <th scope="col" className="dns-col-actions">
                                {t('common.actions')}
                              </th>
                            ) : null}
                          </tr>
                        </thead>
                        <tbody>
                          {recordsLoading && !snapshot ? (
                            <TableEmptyRow colSpan={canManage ? 5 : 4}>
                              <span className="row dns-loading">
                                <Spinner size="sm" /> {t('common.loading')}
                              </span>
                            </TableEmptyRow>
                          ) : null}
                          {snapshot && snapshot.items.length === 0 ? (
                            <TableEmptyRow colSpan={canManage ? 5 : 4}>
                              <EmptyState
                                compact
                                icon={<RefreshCw aria-hidden="true" />}
                                title={t('dnsPage.noRecords')}
                                description={t('dnsPage.noRecordsHint')}
                                action={
                                  canManage ? (
                                    <Button
                                      variant="primary"
                                      size="sm"
                                      icon={<Plus aria-hidden="true" />}
                                      onClick={() => setRecordDialog({ domain: activeDomain, record: null })}
                                    >
                                      {t('dnsPage.addRecord')}
                                    </Button>
                                  ) : undefined
                                }
                              />
                            </TableEmptyRow>
                          ) : null}
                          {snapshot?.items.map((record) => (
                            <tr key={record.id} data-record-id={record.id}>
                              <td>
                                <Badge tone="neutral">{record.type}</Badge>
                              </td>
                              <td>
                                <span className="dns-cell-name">{record.name}</span>
                              </td>
                              <td>
                                <span className="dns-cell-mono" title={record.value}>
                                  {record.value}
                                </span>
                              </td>
                              <td className="dns-cell-num">{record.ttl}</td>
                              {canManage ? (
                                <td className="dns-col-actions">
                                  <div className="dns-actions">
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      icon={<Pencil aria-hidden="true" />}
                                      onClick={() => setRecordDialog({ domain: activeDomain, record })}
                                    >
                                      {t('common.edit')}
                                    </Button>
                                    <Button
                                      variant="danger"
                                      size="sm"
                                      icon={<Trash2 aria-hidden="true" />}
                                      onClick={() => askDelete({ kind: 'record', record })}
                                    >
                                      {t('common.delete')}
                                    </Button>
                                  </div>
                                </td>
                              ) : null}
                            </tr>
                          ))}
                        </tbody>
                      </Table>
                    </div>
                  )}
                </>
              ) : null}
            </section>
          ) : null}
        </div>
      </PageBody>

      <DomainFormDialog
        open={Boolean(domainDialog)}
        mode={domainDialog?.mode ?? 'create'}
        domain={domainDialog?.domain ?? null}
        onOpenChange={(open) => {
          if (!open) setDomainDialog(null);
        }}
        onSaved={handleDomainSaved}
      />

      <RecordFormDialog
        open={Boolean(recordDialog)}
        domain={recordDialog?.domain ?? null}
        record={recordDialog?.record ?? null}
        onOpenChange={(open) => {
          if (!open) setRecordDialog(null);
        }}
        onSaved={handleRecordSaved}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) closeDelete();
        }}
        title={t(deleteTarget?.kind === 'record' ? 'dnsPage.deleteRecord' : 'dnsPage.deleteDomain')}
        description={t(
          deleteTarget?.kind === 'record' ? 'dnsPage.deleteRecordHint' : 'dnsPage.deleteDomainHint',
        )}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={deleting}
        onConfirm={confirmDelete}
      >
        {deleteTarget ? (
          <div className="page-confirm-body">
            <p className="page-confirm-target">
              {deleteTarget.kind === 'domain' ? deleteTarget.domain.name : deleteTarget.record.name}
            </p>
            {deleteError ? (
              <InfoBar tone="danger" title={t('dnsPage.deleteFailed')}>
                {deleteError}
              </InfoBar>
            ) : null}
          </div>
        ) : null}
      </ConfirmDialog>

      <SecretRevealDialog
        open={Boolean(secretTarget)}
        onOpenChange={(open) => {
          if (!open) closeSecret();
        }}
        title={
          secretTarget
            ? `${t('dnsPage.domainSecret')} · ${secretTarget.name}`
            : t('dnsPage.domainSecret')
        }
        loading={secretLoading}
        error={secretError}
        errorTitle={t('common.loadFailed')}
        items={secretItems}
        onRetry={secretTarget ? () => void openSecret(secretTarget) : undefined}
      />
    </Page>
  );
}
