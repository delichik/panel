import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Anchor,
  Eye,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  RotateCw,
  Server,
  Trash2,
  Wifi,
} from '@/icons';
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
  Table,
  useErrorDialog,
  useToast,
  type MenuItem,
} from '@/components/ui';
import { Page, PageBody, PageHeader, PageToolbar } from '@/components/layout/Page';
import { useI18n } from '@/i18n';
import { credentialsApi } from '@/api/credentials';
import { serversApi } from '@/api/servers';
import { useSessionStore } from '@/stores/session';
import { formatDateTime } from '@/utils/datetime';
import { createLatestRequestGuard, isAbortError, normalizePage } from '@/utils/requestState';
import type { CredentialDto } from '@/types/credentials';
import type { ServerDto } from '@/types/servers';
import {
  connectionHost,
  credentialLabel,
  normalizeServerDetailTab,
  normalizeServerNetworkSubtab,
  normalizeServerResourceSubtab,
  normalizeServerSystemSubtab,
  proxyErrorKey,
  proxyListHintKey,
  proxyShortLabelKey,
  reportStabilityStatusKey,
  reportStabilityTone,
  serverProxyMode,
  serverRebootRequired,
  serverSummaryStatusKey,
  serverSummaryTone,
  shouldShowListReportStability,
  type ServerDetailTab,
} from './model';
import { ServerDetailDialog } from './ServerDetailDialog';
import { ServerFormDialog } from './ServerFormDialog';
import './servers.css';

const PAGE_SIZE = 20;
const SEARCH_DEBOUNCE_MS = 250;
const COLUMN_COUNT = 5;

function errorText(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function normalizeQ(value: string | null) {
  return value ?? '';
}

export function ServersPage() {
  const { t } = useI18n();
  const toast = useToast();
  const notifyError = useErrorDialog();
  const [searchParams, setSearchParams] = useSearchParams();

  const permissions = useSessionStore((state) => state.permissions);
  const sessionReady = useSessionStore((state) => state.ready);
  const canManage = !sessionReady || permissions.includes('servers.manage');

  // ── URL state ──────────────────────────────────────────────────────────────
  const q = normalizeQ(searchParams.get('q'));
  const rawPage = searchParams.get('page');
  const page = normalizePage(rawPage);
  const rawServer = searchParams.get('server') ?? searchParams.get('serverId') ?? '';
  const rawTab = searchParams.get('tab');
  const rawSubtab = searchParams.get('subtab');
  const tab = normalizeServerDetailTab(rawTab);
  const subtab =
    tab === 'system'
      ? normalizeServerSystemSubtab(rawSubtab, rawTab)
      : tab === 'resources'
        ? normalizeServerResourceSubtab(rawSubtab, rawTab)
        : tab === 'network-security'
          ? normalizeServerNetworkSubtab(rawSubtab, rawTab)
          : null;

  const updateQuery = useCallback(
    (mutate: (params: URLSearchParams) => void, options?: { replace?: boolean }) => {
      // Default to replace (tabs/paging/filters); explicit opens push so Back
      // returns to the list instead of leaving /servers.
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          mutate(next);
          return next;
        },
        { replace: options?.replace ?? true },
      );
    },
    [setSearchParams],
  );

  // UI-SHELL-035: normalize illegal page queries back to a positive integer (1).
  useEffect(() => {
    if (rawPage === null || rawPage === String(page)) return;
    updateQuery((params) => {
      if (page <= 1) params.delete('page');
      else params.set('page', String(page));
    });
  }, [page, rawPage, updateQuery]);

  // ── List ───────────────────────────────────────────────────────────────────
  const [items, setItems] = useState<ServerDto[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(true);
  const [listRefreshing, setListRefreshing] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const listGuard = useRef<ReturnType<typeof createLatestRequestGuard> | null>(null);
  if (!listGuard.current) listGuard.current = createLatestRequestGuard();

  const reloadList = useCallback(
    async (options?: { silent?: boolean }) => {
      const guard = listGuard.current!;
      const requestId = guard.begin();
      if (options?.silent) setListRefreshing(true);
      else setListLoading(true);
      try {
        const result = await serversApi.listPage({
          page,
          pageSize: PAGE_SIZE,
          q: q.trim() || undefined,
        });
        if (!guard.isCurrent(requestId)) return;
        setItems(Array.isArray(result.items) ? result.items : []);
        setTotal(Number.isFinite(result.total) ? result.total : 0);
        setListError(null);
      } catch (err) {
        if (!guard.isCurrent(requestId) || isAbortError(err)) return;
        setListError(errorText(err, t('serversPage.loadFailed')));
      } finally {
        if (guard.isCurrent(requestId)) {
          setListLoading(false);
          setListRefreshing(false);
        }
      }
    },
    [page, q, t],
  );

  useEffect(() => {
    void reloadList();
  }, [reloadList]);

  // ── Search input (debounced into the URL) ─────────────────────────────────
  const [searchInput, setSearchInput] = useState(q);
  const lastPushedQ = useRef(q);
  useEffect(() => {
    if (q !== lastPushedQ.current) {
      lastPushedQ.current = q;
      setSearchInput(q);
    }
  }, [q]);
  useEffect(() => {
    if (searchInput === q) return undefined;
    const timer = window.setTimeout(() => {
      lastPushedQ.current = searchInput;
      updateQuery((params) => {
        if (searchInput.trim()) params.set('q', searchInput);
        else params.delete('q');
        params.delete('page');
      });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput, q, updateQuery]);

  const handlePageChange = useCallback(
    (next: number) => {
      updateQuery((params) => {
        if (next <= 1) params.delete('page');
        else params.set('page', String(next));
      });
    },
    [updateQuery],
  );

  // ── Credentials (shared by the form, detail summary and quick-create) ─────
  const [credentials, setCredentials] = useState<CredentialDto[]>([]);
  const [credentialsLoading, setCredentialsLoading] = useState(false);
  const [credentialsError, setCredentialsError] = useState<string | null>(null);
  const credentialGuard = useRef<ReturnType<typeof createLatestRequestGuard> | null>(null);
  if (!credentialGuard.current) credentialGuard.current = createLatestRequestGuard();
  const credentialsRequested = useRef(false);

  const loadCredentials = useCallback(async () => {
    const guard = credentialGuard.current!;
    const requestId = guard.begin();
    setCredentialsLoading(true);
    try {
      const list = await credentialsApi.list({ usage: 'ssh' });
      if (!guard.isCurrent(requestId)) return;
      setCredentials(Array.isArray(list) ? list : []);
      setCredentialsError(null);
    } catch (err) {
      if (!guard.isCurrent(requestId) || isAbortError(err)) return;
      setCredentialsError(errorText(err, t('serversPage.credentialsLoadFailed')));
    } finally {
      if (guard.isCurrent(requestId)) setCredentialsLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (credentialsRequested.current) return;
    credentialsRequested.current = true;
    void loadCredentials();
  }, [loadCredentials]);

  const handleCredentialCreated = useCallback((credential: CredentialDto) => {
    setCredentials((previous) =>
      previous.some((item) => item.id === credential.id)
        ? previous.map((item) => (item.id === credential.id ? credential : item))
        : [...previous, credential],
    );
    setCredentialsError(null);
  }, []);

  // ── Detail ─────────────────────────────────────────────────────────────────
  const [detail, setDetail] = useState<ServerDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const detailGuard = useRef<ReturnType<typeof createLatestRequestGuard> | null>(null);
  if (!detailGuard.current) detailGuard.current = createLatestRequestGuard();

  const loadDetail = useCallback(
    async (id: string, options?: { silent?: boolean }) => {
      if (!id) return;
      const guard = detailGuard.current!;
      const requestId = guard.begin();
      if (!options?.silent) setDetailLoading(true);
      try {
        const data = await serversApi.get(id);
        if (!guard.isCurrent(requestId)) return;
        if (!data || data.id !== id) return;
        setDetail(data);
        setDetailError(null);
      } catch (err) {
        if (!guard.isCurrent(requestId) || isAbortError(err)) return;
        setDetailError(errorText(err, t('serversPage.detailLoadFailed')));
      } finally {
        if (guard.isCurrent(requestId)) setDetailLoading(false);
      }
    },
    [t],
  );

  // List rows are only a fallback: reset when the selected id changes.
  const detailServerRef = useRef<string | null>(null);
  useEffect(() => {
    if (detailServerRef.current === rawServer) return;
    detailServerRef.current = rawServer;
    const guard = detailGuard.current!;
    guard.invalidate();
    setDetail(null);
    setDetailError(null);
    setDetailLoading(false);
    if (rawServer) {
      setDetailLoading(true);
      void loadDetail(rawServer);
    }
  }, [rawServer, loadDetail]);

  const selectedServer = useMemo<ServerDto | null>(() => {
    if (!rawServer) return null;
    if (detail && detail.id === rawServer) return detail;
    return items.find((item) => item.id === rawServer) ?? null;
  }, [detail, rawServer, items]);

  const reloadDetail = useCallback(async () => {
    if (!rawServer) return;
    await loadDetail(rawServer, { silent: true });
    void reloadList({ silent: true });
  }, [rawServer, loadDetail, reloadList]);

  const openDetail = useCallback(
    (id: string) => {
      updateQuery((params) => {
        params.set('server', id);
        params.delete('serverId');
        params.delete('tab');
        params.delete('subtab');
      }, { replace: false });
    },
    [updateQuery],
  );

  const closeDetail = useCallback(() => {
    updateQuery((params) => {
      params.delete('server');
      params.delete('serverId');
      params.delete('tab');
      params.delete('subtab');
    });
  }, [updateQuery]);

  const handleTabChange = useCallback(
    (next: ServerDetailTab) => {
      updateQuery((params) => {
        params.delete('serverId');
        if (next === 'overview') params.delete('tab');
        else params.set('tab', next);
        params.delete('subtab');
      });
    },
    [updateQuery],
  );

  const handleSubtabChange = useCallback(
    (next: string) => {
      updateQuery((params) => {
        params.delete('serverId');
        if (tab !== 'overview') params.set('tab', tab);
        params.set('subtab', next);
      });
    },
    [tab, updateQuery],
  );

  // ── Task refresh signal (so AgentTab / task cards reload after an operation) ─
  const [refreshToken, setRefreshToken] = useState(0);

  // ── Row / dialog actions ────────────────────────────────────────────────────
  const [testingId, setTestingId] = useState<string | null>(null);

  const handleTest = useCallback(
    async (server: ServerDto): Promise<boolean> => {
      setTestingId(server.id);
      try {
        const result = await serversApi.test(server.id);
        toast.success(t('serversPage.testSucceeded', { name: server.name }), result?.name || server.name);
        if (result && result.id === rawServer) setDetail(result);
        if (rawServer === server.id) void loadDetail(server.id, { silent: true });
        void reloadList({ silent: true });
        return true;
      } catch (err) {
        notifyError(t('serversPage.testFailed'), err);
        if (rawServer === server.id) void loadDetail(server.id, { silent: true });
        void reloadList({ silent: true });
        return false;
      } finally {
        setTestingId(null);
      }
    },
    [loadDetail, notifyError, rawServer, reloadList, t, toast],
  );

  const handleDeployAgent = useCallback(
    async (server: ServerDto): Promise<boolean> => {
      try {
        const result = await serversApi.deployAgent(server.id);
        toast.success(
          result?.taskId
            ? t('serversPage.agentTaskAccepted', { taskId: result.taskId })
            : t('common.success'),
          server.name,
        );
        setRefreshToken((value) => value + 1);
        void reloadDetail();
        return true;
      } catch (err) {
        notifyError(t('common.operationFailed'), err);
        return false;
      }
    },
    [notifyError, reloadDetail, t, toast],
  );

  const handleRestart = useCallback(
    async (server: ServerDto): Promise<boolean> => {
      try {
        const result = await serversApi.restart(server.id);
        toast.success(
          result?.taskId
            ? t('serversPage.restartAccepted', { taskId: result.taskId })
            : t('common.success'),
          server.name,
        );
        setRefreshToken((value) => value + 1);
        void reloadDetail();
        return true;
      } catch (err) {
        notifyError(t('common.operationFailed'), err);
        return false;
      }
    },
    [notifyError, reloadDetail, t, toast],
  );

  // ── Create / edit ──────────────────────────────────────────────────────────
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ServerDto | null>(null);
  const [editPreparingId, setEditPreparingId] = useState<string | null>(null);

  const openCreate = useCallback(() => {
    if (!canManage) return;
    setEditing(null);
    setFormOpen(true);
  }, [canManage]);

  const openEdit = useCallback(
    async (server: ServerDto) => {
      if (!canManage) return;
      if (detail && detail.id === server.id) {
        setEditing(detail);
        setFormOpen(true);
        return;
      }
      setEditPreparingId(server.id);
      try {
        const full = await serversApi.get(server.id);
        setEditing(full);
        setFormOpen(true);
      } catch (err) {
        notifyError(t('serversPage.detailLoadFailed'), err);
      } finally {
        setEditPreparingId(null);
      }
    },
    [canManage, detail, notifyError, t],
  );

  const handleFormOpenChange = useCallback((open: boolean) => {
    setFormOpen(open);
    if (!open) setEditing(null);
  }, []);

  const handleSaved = useCallback(
    (saved: ServerDto, mode: 'create' | 'edit') => {
      setFormOpen(false);
      setEditing(null);
      if (mode === 'create') {
        if (saved.initialTaskId) toast.success(t('serversPage.createdInitializing'), saved.name);
        else toast.success(t('serversPage.created'), saved.name);
        if (rawServer === saved.id) {
          setDetail(saved);
          void loadDetail(saved.id);
        } else {
          updateQuery((params) => {
            params.set('server', saved.id);
            params.delete('serverId');
            params.delete('tab');
            params.delete('subtab');
          }, { replace: false });
        }
        setRefreshToken((value) => value + 1);
        void reloadList({ silent: true });
        return;
      }
      toast.success(t('serversPage.updated'), saved.name);
      if (rawServer === saved.id) {
        setDetail(saved);
        void loadDetail(saved.id, { silent: true });
      } else {
        updateQuery((params) => {
          params.set('server', saved.id);
          params.delete('serverId');
          params.delete('tab');
          params.delete('subtab');
        }, { replace: false });
      }
      void reloadList({ silent: true });
    },
    [loadDetail, rawServer, reloadList, t, toast, updateQuery],
  );

  const handleTaskSettled = useCallback(() => {
    if (rawServer) void loadDetail(rawServer, { silent: true });
    void reloadList({ silent: true });
  }, [loadDetail, rawServer, reloadList]);

  // ── Delete ─────────────────────────────────────────────────────────────────
  const [deleteTarget, setDeleteTarget] = useState<ServerDto | null>(null);
  const [deleteCleanData, setDeleteCleanData] = useState(false);
  const [deleteCleanConfirmed, setDeleteCleanConfirmed] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const deleteTargetRef = useRef<ServerDto | null>(null);

  const openDelete = useCallback((server: ServerDto) => {
    deleteTargetRef.current = server;
    setDeleteTarget(server);
    setDeleteCleanData(false);
    setDeleteCleanConfirmed(false);
  }, []);

  const handleDeleteOpenChange = useCallback(
    (open: boolean) => {
      if (deleteBusy) return;
      if (!open) {
        setDeleteTarget(null);
        deleteTargetRef.current = null;
      }
    },
    [deleteBusy],
  );

  const handleDeleteToggleClean = useCallback((checked: boolean) => {
    setDeleteCleanData(checked);
    setDeleteCleanConfirmed(false);
  }, []);

  const handleDeleteToggleConfirmed = useCallback((checked: boolean) => {
    setDeleteCleanConfirmed(checked);
  }, []);

  const handleDeleteConfirm = useCallback(async () => {
    const target = deleteTargetRef.current;
    if (!target) return;
    if (deleteCleanData && !deleteCleanConfirmed) {
      return;
    }
    setDeleteBusy(true);
    try {
      if (deleteCleanData) {
        const result = await serversApi.delete(target.id, { cleanData: true });
        const taskId = (result as { taskId?: string } | undefined)?.taskId ?? '';
        toast.success(t('serversPage.cleanupDeleteAccepted', { name: target.name, taskId }));
      } else {
        await serversApi.delete(target.id);
        toast.success(t('serversPage.deleted', { name: target.name }));
      }
      const wasSelected = rawServer === target.id || detail?.id === target.id;
      deleteTargetRef.current = null;
      setDeleteTarget(null);
      setDeleteCleanData(false);
      setDeleteCleanConfirmed(false);
      if (wasSelected) {
        setDetail(null);
        closeDetail();
      }
      void reloadList({ silent: true });
    } catch (err) {
      notifyError(t('serversPage.deleteFailed'), err);
    } finally {
      setDeleteBusy(false);
    }
  }, [closeDetail, deleteCleanConfirmed, deleteCleanData, detail, notifyError, rawServer, reloadList, t, toast]);

  // ── Derived render data ────────────────────────────────────────────────────
  const searching = q.trim().length > 0;
  const showInitialSkeleton = listLoading && items.length === 0;
  const showInitialError = !listLoading && Boolean(listError) && items.length === 0;
  const showEmpty = !listLoading && !listError && items.length === 0;
  const showTable = !showInitialError && !showEmpty && !showInitialSkeleton;
  const showStaleError = Boolean(listError) && items.length > 0;

  const credentialDisplay =
    selectedServer && credentials.length > 0
      ? credentialLabel(selectedServer.credentialId, credentials)
      : undefined;

  return (
    <>
      <Page className="srv-page">
        <PageHeader
          title={t('routes.servers.title')}
          description={t('routes.servers.description')}
          actions={
            <Button
              variant="primary"
              size="sm"
              icon={<Plus size={15} aria-hidden />}
              disabled={!canManage}
              onClick={openCreate}
            >
              {t('serversPage.createServer')}
            </Button>
          }
        />
        <PageBody fill className="srv-page__body">
          <PageToolbar className="srv-toolbar">
            <div className="srv-toolbar__search">
              <SearchInput
                value={searchInput}
                onChange={(value) => setSearchInput(value)}
                placeholder={t('serversPage.searchPlaceholder')}
                ariaLabel={t('common.search')}
              />
            </div>
            <div className="srv-toolbar__meta">
              <Button
                variant="secondary"
                size="sm"
                icon={<RefreshCw size={14} aria-hidden />}
                loading={listLoading || listRefreshing}
                onClick={() => {
                  void reloadList({ silent: items.length > 0 });
                }}
              >
                {t('common.refresh')}
              </Button>
            </div>
          </PageToolbar>

          <div className="srv-table-region" aria-busy={listLoading || listRefreshing}>
            {showStaleError ? (
              <InfoBar tone="warning" title={t('serversPage.loadFailed')}>
                <span>{listError}</span>{' '}
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => {
                    void reloadList({ silent: true });
                  }}
                >
                  {t('common.retry')}
                </Button>
              </InfoBar>
            ) : null}

            {showInitialError ? (
              <div className="srv-list-state" role="alert">
                <InfoBar tone="danger" title={t('serversPage.loadFailed')}>
                  {listError}
                </InfoBar>
                <div className="row">
                  <Button
                    variant="secondary"
                    icon={<RefreshCw size={14} aria-hidden />}
                    loading={listLoading}
                    onClick={() => {
                      void reloadList();
                    }}
                  >
                    {t('common.retry')}
                  </Button>
                </div>
              </div>
            ) : null}

            {showInitialSkeleton ? (
              <Table wrapped stickyHeader density="md" wrapClassName="fill-scroll" className="srv-list-table" aria-busy="true">
                <thead>
                  <tr>
                    <th scope="col">{t('serversPage.name')}</th>
                    <th scope="col">{t('serversPage.columns.address')}</th>
                    <th scope="col">{t('common.status')}</th>
                    <th scope="col" className="srv-col-checked">
                      {t('serversPage.lastChecked')}
                    </th>
                    <th scope="col" className="srv-col-actions">
                      {t('common.actions')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {[0, 1, 2, 3, 4].map((row) => (
                    <tr key={row}>
                      <td className="srv-col-name">
                        <Skeleton width="60%" height={14} />
                      </td>
                      <td className="srv-col-address">
                        <Skeleton width="70%" height={14} />
                      </td>
                      <td className="srv-col-status">
                        <Skeleton width={96} height={22} radius={999} />
                      </td>
                      <td className="srv-col-checked">
                        <Skeleton width="55%" height={14} />
                      </td>
                      <td className="srv-col-actions">
                        <Skeleton width={120} height={28} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : null}

            {showEmpty ? (
              <div className="srv-list-state srv-list-state--empty">
                <EmptyState
                  icon={<Server size={22} aria-hidden />}
                  title={searching ? t('serversPage.noMatchesTitle') : t('serversPage.noServers')}
                  description={searching ? t('serversPage.noMatchesHint') : t('serversPage.noServersHint')}
                  action={
                    searching ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          lastPushedQ.current = '';
                          setSearchInput('');
                        }}
                      >
                        {t('serversPage.clearSearch')}
                      </Button>
                    ) : canManage ? (
                      <Button variant="primary" size="sm" icon={<Plus size={14} aria-hidden />} onClick={openCreate}>
                        {t('serversPage.createServer')}
                      </Button>
                    ) : undefined
                  }
                />
              </div>
            ) : null}

            {showTable ? (
              <Table wrapped stickyHeader density="md" wrapClassName="fill-scroll" className="srv-list-table">
                <thead>
                  <tr>
                    <th scope="col">{t('serversPage.name')}</th>
                    <th scope="col">{t('serversPage.columns.address')}</th>
                    <th scope="col">{t('common.status')}</th>
                    <th scope="col" className="srv-col-checked">
                      {t('serversPage.lastChecked')}
                    </th>
                    <th scope="col" className="srv-col-actions">
                      {t('common.actions')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((server) => {
                    const proxyMode = serverProxyMode(server);
                    const stabilityVisible = shouldShowListReportStability(server);
                    const proxyTagKey = proxyShortLabelKey(server);
                    const proxyHint = server.proxyInvalid
                      ? t(proxyErrorKey(server) ?? 'serversPage.proxy.error.unknown')
                      : t(proxyListHintKey(server));
                    const rowMenu: MenuItem[] = [
                      {
                        label: t('common.edit'),
                        icon: <Pencil size={14} aria-hidden />,
                        disabled: !canManage || testingId !== null,
                        onSelect: () => {
                          void openEdit(server);
                        },
                      },
                      {
                        label: t('serversPage.deleteServer'),
                        icon: <Trash2 size={14} aria-hidden />,
                        danger: true,
                        disabled: !canManage || testingId !== null,
                        onSelect: () => openDelete(server),
                      },
                    ];
                    return (
                      <tr key={server.id} data-server-id={server.id}>
                        <td className="srv-col-name">
                          <div className="srv-name-row">
                            <button
                              type="button"
                              className="srv-name-link"
                              onClick={() => openDetail(server.id)}
                            >
                              {server.name}
                            </button>
                            {server.isPanelHost ? (
                              <Badge
                                tone="info"
                                icon={<Anchor size={12} aria-hidden />}
                                title={t('serversPage.panelHostHint')}
                                data-testid="panel-host-badge"
                              >
                                {t('serversPage.panelHost')}
                              </Badge>
                            ) : null}
                          </div>
                          {server.os?.prettyName ? (
                            <span className="srv-cell-sub">{server.os.prettyName}</span>
                          ) : null}
                        </td>
                        <td className="srv-col-address">
                          <span className="u-mono">
                            {connectionHost(server) || server.host || '—'}:{server.port}
                          </span>
                          {server.ipv4 && server.ipv6 ? (
                            <span className="srv-cell-sub u-mono">{server.ipv6}</span>
                          ) : null}
                        </td>
                        <td className="srv-col-status">
                          <div className="srv-list-status">
                            <Badge tone={serverSummaryTone(server)}>{t(serverSummaryStatusKey(server))}</Badge>
                            {serverRebootRequired(server) ? (
                              <Badge tone="warning" icon={<RotateCw size={12} aria-hidden />}>
                                {t('serversPage.rebootRequired')}
                              </Badge>
                            ) : null}
                            {stabilityVisible ? (
                              <Badge tone={reportStabilityTone(server)}>
                                {t(reportStabilityStatusKey(server))}
                              </Badge>
                            ) : null}
                            {proxyMode !== 'direct' && proxyTagKey ? (
                              <span title={proxyHint}>
                                <Badge tone={server.proxyInvalid ? 'warning' : 'neutral'}>
                                  {t(proxyTagKey)}
                                </Badge>
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <td className="srv-col-checked">
                          <span className="srv-cell-muted srv-col-checked-value">
                            <span className="srv-col-checked-label">
                              {t('serversPage.lastChecked')}{' '}
                            </span>
                            {formatDateTime(server.lastCheckedAt, t('common.never'))}
                          </span>
                        </td>
                        <td className="srv-col-actions">
                          <div className="srv-table-actions">
                            <Button
                              variant="secondary"
                              size="sm"
                              icon={<Eye size={14} aria-hidden />}
                              onClick={() => openDetail(server.id)}
                            >
                              {t('common.details')}
                            </Button>
                            <Button
                              className="srv-row-test"
                              variant="ghost"
                              size="sm"
                              icon={<Wifi size={14} aria-hidden />}
                              loading={testingId === server.id}
                              disabled={testingId !== null && testingId !== server.id}
                              onClick={() => {
                                void handleTest(server);
                              }}
                            >
                              {t('serversPage.test')}
                            </Button>
                            <Menu
                              trigger={
                                <IconButton
                                  label={t('serversPage.moreActions')}
                                  icon={<MoreHorizontal size={16} aria-hidden />}
                                  variant="ghost"
                                  size="sm"
                                  disabled={!canManage || testingId !== null}
                                />
                              }
                              items={rowMenu}
                              align="end"
                              ariaLabel={t('serversPage.moreActions')}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            ) : null}

            {total > 0 ? (
              <Pagination
                page={page}
                pageSize={PAGE_SIZE}
                total={total}
                onPageChange={handlePageChange}
                disabled={listLoading || listRefreshing}
                className="srv-pagination"
              />
            ) : null}
          </div>
        </PageBody>
      </Page>

      <ServerFormDialog
        open={formOpen}
        onOpenChange={handleFormOpenChange}
        editing={editing}
        pageServers={items}
        credentials={credentials}
        credentialsLoading={credentialsLoading}
        credentialsError={credentialsError}
        onRetryCredentials={() => {
          void loadCredentials();
        }}
        onCredentialCreated={handleCredentialCreated}
        onSaved={handleSaved}
      />

      <ServerDetailDialog
        open={Boolean(rawServer)}
        serverId={rawServer || null}
        server={selectedServer}
        loading={detailLoading}
        error={detailError}
        onRetry={() => {
          if (rawServer) void loadDetail(rawServer);
        }}
        onClose={closeDetail}
        tab={tab}
        onTabChange={handleTabChange}
        subtab={subtab}
        onSubtabChange={handleSubtabChange}
        canManage={canManage}
        onReload={reloadDetail}
        onEdit={(server) => {
          void openEdit(server);
        }}
        onDelete={openDelete}
        onTest={handleTest}
        onDeployAgent={handleDeployAgent}
        onRestart={handleRestart}
        onTaskSettled={handleTaskSettled}
        refreshToken={refreshToken}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={handleDeleteOpenChange}
        title={t('serversPage.deleteServer')}
        description={deleteTarget ? t('serversPage.deleteServerDescription', { name: deleteTarget.name }) : undefined}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={deleteBusy}
        confirmDisabled={deleteCleanData && !deleteCleanConfirmed}
        onConfirm={handleDeleteConfirm}
      >
        <p className="srv-confirm-impact">
          {deleteCleanData
            ? t('serversPage.deleteServerCleanDataImpact', { name: deleteTarget?.name ?? '' })
            : t('serversPage.deleteServerImpact', { name: deleteTarget?.name ?? '' })}
        </p>
        <Checkbox
          checked={deleteCleanData}
          onChange={(event) => handleDeleteToggleClean(event.target.checked)}
          label={t('serversPage.deleteServerCleanDataOption')}
          description={t('serversPage.deleteServerCleanDataOptionHint')}
        />
        {deleteCleanData ? (
          <div className="srv-confirm-check">
            <Checkbox
              checked={deleteCleanConfirmed}
              onChange={(event) => handleDeleteToggleConfirmed(event.target.checked)}
              label={t('serversPage.confirmCleanDataCheckbox')}
              disabled={deleteBusy}
            />
          </div>
        ) : null}
      </ConfirmDialog>
    </>
  );
}

export default ServersPage;
