import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Ban,
  CirclePlay,
  FilterX,
  KeyRound,
  LogOut,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Users,
} from '@/icons';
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
  Select,
  Spinner,
  StatusBadge,
  Table,
  TableEmptyRow,
  Tabs,
  useToast,
} from '@/components/ui';
import {
  permissionsApi,
  rolesApi,
  usersApi,
  type AccessRole,
  type AccessUser,
  type PermissionCatalog,
} from '@/api/access';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import { formatDateTime } from '@/utils/datetime';
import { createLatestRequestGuard, normalizePage } from '@/utils/requestState';
import { ResetPasswordDialog, RoleFormDialog, UserFormDialog } from './AccessDialogs';
import {
  USER_PAGE_SIZE,
  filterRoles,
  roleDescription,
  userRowCapabilities,
  userStatusLabelKey,
  type AccessSection,
  type UserStatusFilter,
} from './model';
import './access.css';

type UserDialogState = { user: AccessUser | null } | null;
type RoleDialogState = { role: AccessRole | null } | null;

type ConfirmTarget =
  | { kind: 'forceLogout'; user: AccessUser }
  | { kind: 'disableUser'; user: AccessUser }
  | { kind: 'deleteUser'; user: AccessUser }
  | { kind: 'deleteRole'; role: AccessRole }
  | null;

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Access management: panel users and (when allowed) their roles.
 *
 * The section lives in the URL (`/access/users`, `/access/roles`), exactly like
 * the previous implementation. Lists are fetched independently so one failing
 * endpoint never blanks the other; a failed refresh keeps the stale rows and
 * shows an inline retry instead of a global dialog. Users are server-filtered
 * and server-paginated (page/pageSize/q/status, total from the response), with
 * q/status/page mirrored into the URL query so links and back/forward restore
 * the exact view; roles are filtered locally because the roles endpoint
 * returns the full list. All mutations are confirmed according to their
 * impact, and errors are reported inline in dialogs or in the blocking error
 * dialog for row actions.
 */
export default function AccessPage() {
  const { t, locale } = useI18n();
  const toast = useToast();
  const params = useParams<{ section?: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();

  const canRoles = useSessionStore((state) => state.permissions.includes('access.roles.manage'));
  const selfId = useSessionStore((state) => state.user?.id);

  const rawSection = params.section;
  const section: AccessSection = rawSection === 'roles' && canRoles ? 'roles' : 'users';

  // Normalise the URL: `/access`, unknown sections and `/access/roles` without
  // permission all resolve to the users section. Existing query state is
  // kept on the redirect so deep links such as `/access?q=ali&page=2` survive.
  useEffect(() => {
    if (rawSection !== section) {
      void navigate(`/access/${section}${location.search}`, { replace: true });
    }
  }, [rawSection, section, navigate, location.search]);

  /* ── URL query state (users section) ──────────────────────────────────── */

  const updateUserQuery = useCallback(
    (mutate: (next: URLSearchParams) => void) => {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          mutate(next);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const userQ = section === 'users' ? (searchParams.get('q') ?? '') : '';
  const rawUserPage = section === 'users' ? searchParams.get('page') : null;
  const rawUserStatus = section === 'users' ? searchParams.get('status') : null;
  const userStatus: UserStatusFilter =
    rawUserStatus === 'active' || rawUserStatus === 'disabled' ? rawUserStatus : 'all';
  const page = section === 'users' ? normalizePage(searchParams.get('page')) : 1;

  const tabs = useMemo(
    () => [
      { value: 'users', label: t('access.users.tab'), icon: <Users aria-hidden="true" /> },
      ...(canRoles
        ? [{ value: 'roles', label: t('access.roles.tab'), icon: <ShieldCheck aria-hidden="true" /> }]
        : []),
    ],
    [canRoles, t],
  );

  /* ── Data ─────────────────────────────────────────────────────────────── */

  const usersGuard = useRef(createLatestRequestGuard()).current;
  const rolesGuard = useRef(createLatestRequestGuard()).current;
  const catalogGuard = useRef(createLatestRequestGuard()).current;

  const [users, setUsers] = useState<AccessUser[]>([]);
  const [usersTotal, setUsersTotal] = useState(0);
  const [usersLoading, setUsersLoading] = useState(true);
  const [usersRefreshing, setUsersRefreshing] = useState(false);
  const [usersError, setUsersError] = useState('');
  // Local text state for the search box; the URL `q` is the applied query.
  const [userSearchInput, setUserSearchInput] = useState(userQ);
  const [roles, setRoles] = useState<AccessRole[]>([]);
  const [rolesLoading, setRolesLoading] = useState(canRoles);
  const [rolesError, setRolesError] = useState('');
  const [catalog, setCatalog] = useState<PermissionCatalog | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState('');

  const [roleSearch, setRoleSearch] = useState('');

  const [userDialog, setUserDialog] = useState<UserDialogState>(null);
  const [resetTarget, setResetTarget] = useState<AccessUser | null>(null);
  const [roleDialog, setRoleDialog] = useState<RoleDialogState>(null);
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget>(null);

  const fetchUsers = useCallback(
    async (search: string, status: UserStatusFilter, targetPage: number, options?: { silent?: boolean }) => {
      const requestId = usersGuard.begin();
      if (options?.silent) setUsersRefreshing(true);
      else setUsersLoading(true);
      setUsersError('');
      try {
        const result = await usersApi.list({
          page: targetPage,
          pageSize: USER_PAGE_SIZE,
          q: search.trim() || undefined,
          status: status === 'all' ? undefined : status,
        });
        if (!usersGuard.isCurrent(requestId)) return;
        setUsers(Array.isArray(result.items) ? result.items : []);
        setUsersTotal(Number.isFinite(result.total) ? result.total : 0);
      } catch (error) {
        if (!usersGuard.isCurrent(requestId)) return;
        setUsersError(errorMessage(error, t('access.loadFailed')));
      } finally {
        if (usersGuard.isCurrent(requestId)) {
          setUsersLoading(false);
          setUsersRefreshing(false);
        }
      }
    },
    [t, usersGuard],
  );

  const fetchRoles = useCallback(async () => {
    const requestId = rolesGuard.begin();
    setRolesLoading(true);
    setRolesError('');
    try {
      const result = await rolesApi.list();
      if (!rolesGuard.isCurrent(requestId)) return;
      setRoles(result.items ?? []);
    } catch (error) {
      if (!rolesGuard.isCurrent(requestId)) return;
      setRolesError(errorMessage(error, t('access.loadFailed')));
    } finally {
      if (rolesGuard.isCurrent(requestId)) setRolesLoading(false);
    }
  }, [t, rolesGuard]);

  const fetchCatalog = useCallback(async () => {
    const requestId = catalogGuard.begin();
    setCatalogLoading(true);
    setCatalogError('');
    try {
      const result = await permissionsApi.catalog();
      if (!catalogGuard.isCurrent(requestId)) return;
      setCatalog(result);
    } catch (error) {
      if (!catalogGuard.isCurrent(requestId)) return;
      setCatalogError(errorMessage(error, t('accessPage.catalogLoadFailed')));
    } finally {
      if (catalogGuard.isCurrent(requestId)) setCatalogLoading(false);
    }
  }, [t, catalogGuard]);

  // Catalog powers the role editor; it is fetched alongside the lists so the
  // dialog opens with data (or an inline retry when the request failed).
  useEffect(() => {
    void fetchCatalog();
  }, [fetchCatalog]);

  useEffect(() => {
    if (canRoles) {
      void fetchRoles();
    } else {
      rolesGuard.invalidate();
      setRoles([]);
      setRolesError('');
      setRolesLoading(false);
    }
  }, [canRoles, fetchRoles, rolesGuard]);

  // URL is the single source of truth for the users list: page/q/status changes
  // (including back/forward and edited URLs) trigger a fresh server request.
  // Real-time search/status edits are mirrored into the URL after the search
  // box's debounce in `handleUserSearchChange`/`handleUserStatusChange`; only
  // a nonexistent page is corrected once the server total is known.
  useEffect(() => {
    if (section !== 'users') {
      usersGuard.invalidate();
      setUsersLoading(false);
      setUsersRefreshing(false);
      return;
    }
    void fetchUsers(userQ, userStatus, page);
  }, [section, userQ, userStatus, page, fetchUsers, usersGuard]);

  // Search box: keep typing responsive, then mirror to the URL after 200 ms
  // and reset to page 1 (UI-SHELL-035). External URL changes (back/forward,
  // manual edits) flow back into the input.
  useEffect(() => {
    setUserSearchInput(userQ);
  }, [userQ]);

  useEffect(() => {
    if (section !== 'users') return;
    const trimmed = userSearchInput.trim();
    if (trimmed === userQ) return;
    const timer = window.setTimeout(() => {
      updateUserQuery((next) => {
        if (trimmed) next.set('q', trimmed);
        else next.delete('q');
        next.delete('page');
      });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [section, userSearchInput, userQ, updateUserQuery]);

  // Invalid pages in the URL are normalised to a positive integer (and
  // removed when it collapses to page 1).
  useEffect(() => {
    if (section !== 'users' || rawUserPage === null) return;
    if (rawUserPage === String(page)) return;
    updateUserQuery((next) => {
      if (page <= 1) next.delete('page');
      else next.set('page', String(page));
    });
  }, [section, rawUserPage, page, updateUserQuery]);

  // When a stale/too-large page is requested (e.g. last row deleted, or a
  // hand-edited URL), clamp to the last real page and let the URL redirect
  // trigger the corrected request. Guarded by refs so it runs at most once
  // per response and never loops when the server total is genuinely 0.
  const lastClampKey = useRef('');
  useEffect(() => {
    if (section !== 'users' || usersLoading || usersRefreshing || usersError) return;
    const pageCount = Math.max(1, Math.ceil(usersTotal / USER_PAGE_SIZE));
    if (page > pageCount) {
      const key = `${usersTotal}:${page}`;
      if (lastClampKey.current === key) return;
      lastClampKey.current = key;
      updateUserQuery((next) => {
        if (pageCount <= 1) next.delete('page');
        else next.set('page', String(pageCount));
      });
    }
  }, [section, usersLoading, usersRefreshing, usersError, usersTotal, page, updateUserQuery]);

  const visibleRoles = useMemo(
    () => filterRoles(roles, roleSearch, (role) => roleDescription(role, t)),
    // `t` follows the locale; `locale` keeps the memo in sync when it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [roles, roleSearch, locale],
  );
  const hasUserFilters = userQ.trim() !== '' || userStatus !== 'all';
  const hasRoleSearch = roleSearch.trim() !== '';
  const refreshing = usersLoading || usersRefreshing || (canRoles && rolesLoading) || catalogLoading;

  async function refreshLists() {
    await Promise.all([
      fetchUsers(userQ, userStatus, page, { silent: true }),
      canRoles ? fetchRoles() : Promise.resolve(),
    ]);
  }

  async function refreshUsers() {
    await fetchUsers(userQ, userStatus, page, { silent: true });
  }

  function handleRefresh() {
    void fetchUsers(userQ, userStatus, page, { silent: true });
    if (canRoles) void fetchRoles();
    void fetchCatalog();
  }

  function switchSection(value: string) {
    if (value === section) return;
    // Keep the query string: unknown params are preserved and returning to
    // the users tab restores its q/status/page state.
    void navigate(`/access/${value}${location.search}`);
  }

  function handleUserStatusChange(value: UserStatusFilter) {
    updateUserQuery((next) => {
      if (value === 'all') next.delete('status');
      else next.set('status', value);
      next.delete('page');
    });
  }

  function handleUserPageChange(nextPage: number) {
    updateUserQuery((next) => {
      if (nextPage <= 1) next.delete('page');
      else next.set('page', String(nextPage));
    });
  }

  function clearUserFilters() {
    updateUserQuery((next) => {
      next.delete('q');
      next.delete('status');
      next.delete('page');
    });
  }

  /* ── Mutations for row actions ────────────────────────────────────────── */

  async function handleToggleStatus(user: AccessUser) {
    const nextStatus = user.status === 'active' ? 'disabled' : 'active';
    try {
      await usersApi.update(user.id, { status: nextStatus });
      toast.success(t(nextStatus === 'active' ? 'accessPage.userEnabled' : 'accessPage.userDisabled'));
      await refreshUsers();
    } catch (error) {
      toast.error(errorMessage(error, t('accessPage.userStatusFailed')));
    }
  }

  function requestDeleteRole(role: AccessRole) {
    setConfirmTarget({ kind: 'deleteRole', role });
  }

  async function handleConfirm() {
    const target = confirmTarget;
    if (!target) return;
    try {
      switch (target.kind) {
        case 'forceLogout':
          await usersApi.forceLogout(target.user.id);
          toast.success(t('access.users.forcedLogout'));
          setConfirmTarget(null);
          break;
        case 'disableUser':
          await usersApi.update(target.user.id, { status: 'disabled' });
          toast.success(t('accessPage.userDisabled'));
          setConfirmTarget(null);
          await refreshUsers();
          break;
        case 'deleteUser':
          await usersApi.remove(target.user.id);
          toast.success(t('access.users.deleted'));
          setConfirmTarget(null);
          await refreshLists();
          break;
        case 'deleteRole':
          await rolesApi.remove(target.role.id);
          toast.success(t('access.roles.deleted'));
          setConfirmTarget(null);
          await refreshLists();
          break;
      }
    } catch (error) {
      let fallback = t('common.operationFailed');
      if (target.kind === 'forceLogout') fallback = t('access.users.forceLogoutFailed');
      else if (target.kind === 'disableUser') fallback = t('accessPage.userStatusFailed');
      else if (target.kind === 'deleteUser') fallback = t('access.users.deleteFailed');
      else if (target.kind === 'deleteRole') fallback = t('access.roles.deleteFailed');
      setConfirmTarget(null);
      toast.error(errorMessage(error, fallback));
    }
  }

  /* ── Confirm dialog copy ──────────────────────────────────────────────── */

  let confirmTitle = '';
  let confirmDescription = '';
  let confirmLabel = '';
  let confirmChildren: ReactNode = null;
  if (confirmTarget) {
    switch (confirmTarget.kind) {
      case 'forceLogout':
        confirmTitle = t('access.users.forceLogoutTitle');
        confirmDescription = t('access.users.forceLogoutConfirm', { name: confirmTarget.user.username });
        confirmLabel = t('access.users.forceLogout');
        break;
      case 'disableUser':
        confirmTitle = t('accessPage.disableUserTitle');
        confirmDescription = t('accessPage.disableUserConfirm', { name: confirmTarget.user.username });
        confirmLabel = t('access.users.disable');
        break;
      case 'deleteUser':
        confirmTitle = t('access.users.deleteTitle');
        confirmDescription = t('access.users.deleteConfirm', { name: confirmTarget.user.username });
        confirmLabel = t('common.delete');
        break;
      case 'deleteRole':
        confirmTitle = t('access.roles.deleteTitle');
        confirmDescription = t('access.roles.deleteConfirm', { name: confirmTarget.role.name });
        confirmLabel = t('common.delete');
        if (confirmTarget.role.userCount > 0) {
          confirmChildren = (
            <InfoBar tone="warning">
              {t('accessPage.roleInUseImpact', { count: confirmTarget.role.userCount })}
            </InfoBar>
          );
        }
        break;
    }
  }

  /* ── Users panel ──────────────────────────────────────────────────────── */

  function renderUsersPanel() {
    const showInitialState = users.length === 0;
    return (
      <div className="access-panel">
        <PageToolbar className="access-toolbar">
          <div className="access-search">
            <SearchInput
              value={userSearchInput}
              onChange={setUserSearchInput}
              placeholder={t('access.users.searchPlaceholder')}
              ariaLabel={t('accessPage.searchUsers')}
            />
          </div>
          <Select
            className="access-status-filter"
            value={userStatus}
            onChange={(event) => handleUserStatusChange(event.target.value as UserStatusFilter)}
            aria-label={t('accessPage.statusFilter')}
            options={[
              { value: 'all', label: t('access.users.allStatuses') },
              { value: 'active', label: t('access.users.statusActive') },
              { value: 'disabled', label: t('access.users.statusDisabled') },
            ]}
          />
          <span className="access-count" aria-live="polite">
            {showInitialState && usersLoading ? null : t('accessPage.usersCount', { count: usersTotal })}
          </span>
        </PageToolbar>

        {usersError && users.length > 0 ? (
          <InfoBar tone="danger" title={t('common.loadFailed')} className="access-notice">
            <div className="access-notice-body">
              <p>{usersError}</p>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<RefreshCw aria-hidden="true" />}
                loading={usersLoading || usersRefreshing}
                onClick={() => void refreshUsers()}
              >
                {t('common.retry')}
              </Button>
            </div>
          </InfoBar>
        ) : null}

        <div className="access-table-region" aria-busy={usersLoading || undefined}>
          <Table wrapped stickyHeader wrapClassName="fill-scroll" className="access-table">
            <thead>
              <tr>
                <th scope="col">{t('accessPage.userColumn')}</th>
                <th scope="col" className="access-col-roles">
                  {t('access.users.roles')}
                </th>
                <th scope="col">{t('common.status')}</th>
                <th scope="col" className="access-col-last-login">
                  {t('access.users.lastLogin')}
                </th>
                <th scope="col" className="access-col-actions">
                  {t('common.actions')}
                </th>
              </tr>
            </thead>
            <tbody>
              {usersLoading && users.length === 0 ? (
                <TableEmptyRow colSpan={5}>
                  <div className="access-loading" role="status">
                    <Spinner size="sm" decorative />
                    <span>{t('common.loading')}</span>
                  </div>
                </TableEmptyRow>
              ) : usersError && users.length === 0 ? (
                <TableEmptyRow colSpan={5}>
                  <EmptyState
                    compact
                    icon={<RefreshCw aria-hidden="true" />}
                    title={t('common.loadFailed')}
                    description={usersError}
                    action={
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        icon={<RefreshCw aria-hidden="true" />}
                        loading={usersLoading || usersRefreshing}
                        onClick={() => void refreshUsers()}
                      >
                        {t('common.retry')}
                      </Button>
                    }
                  />
                </TableEmptyRow>
              ) : users.length === 0 ? (
                <TableEmptyRow colSpan={5}>
                  <EmptyState
                    compact
                    icon={<Users aria-hidden="true" />}
                    title={hasUserFilters ? t('common.filterEmpty') : t('access.users.empty')}
                    description={
                      hasUserFilters ? t('common.filterEmptyHint') : t('accessPage.usersEmptyHint')
                    }
                    action={
                      hasUserFilters ? (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          icon={<FilterX aria-hidden="true" />}
                          onClick={clearUserFilters}
                        >
                          {t('accessPage.clearFilters')}
                        </Button>
                      ) : undefined
                    }
                  />
                </TableEmptyRow>
              ) : (
                users.map((user) => {
                  const capabilities = userRowCapabilities(user, selfId);
                  const isSelf = Boolean(selfId) && user.id === selfId;
                  const lastSeen = user.lastLoginAt ? formatDateTime(user.lastLoginAt, '') : '';
                  const showDisplayName =
                    Boolean(user.displayName) && user.displayName !== user.username;
                  return (
                    <tr key={user.id} className="access-row access-row--user">
                      <td className="access-col-user">
                        <div className="access-user">
                          <span className="access-user__name">
                            <span className="access-user__username">{user.username}</span>
                            {user.builtin ? (
                              <Badge tone="neutral">{t('access.users.builtin')}</Badge>
                            ) : null}
                            {isSelf ? <Badge tone="info">{t('accessPage.you')}</Badge> : null}
                            {user.mustChangePassword ? (
                              <Badge tone="warning">{t('accessPage.mustChangePassword')}</Badge>
                            ) : null}
                          </span>
                          {showDisplayName ? (
                            <span className="access-user__display">{user.displayName}</span>
                          ) : null}
                        </div>
                      </td>
                      <td className="access-col-roles">
                        {user.roles.length > 0 ? (
                          <div className="access-role-tags">
                            {user.roles.map((role) => (
                              <Badge key={role.id} tone="neutral">
                                {role.name}
                              </Badge>
                            ))}
                          </div>
                        ) : (
                          <span className="access-muted">—</span>
                        )}
                      </td>
                      <td className="access-col-status access-nowrap">
                        <StatusBadge status={user.status} label={t(userStatusLabelKey(user.status))} />
                      </td>
                      <td className="access-col-last-login access-nowrap">
                        <span className="access-cell-label">{t('access.users.lastLogin')}</span>
                        {lastSeen ? (
                          <span className="access-time">{lastSeen}</span>
                        ) : (
                          <span className="access-muted">{t('common.never')}</span>
                        )}
                      </td>
                      <td className="access-col-actions">
                        {!capabilities.edit ? (
                          <span className="access-muted access-actions-placeholder">—</span>
                        ) : (
                          <div className="access-actions">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              icon={<Pencil aria-hidden="true" />}
                              onClick={() => setUserDialog({ user })}
                            >
                              {t('common.edit')}
                            </Button>
                            <Menu
                              align="end"
                              ariaLabel={t('accessPage.moreActionsFor', { name: user.username })}
                              trigger={
                                <IconButton
                                  label={t('accessPage.moreActionsFor', { name: user.username })}
                                  icon={<MoreHorizontal aria-hidden="true" />}
                                  variant="ghost"
                                  size="sm"
                                />
                              }
                              items={[
                                ...(capabilities.resetPassword
                                  ? [
                                      {
                                        label: t('access.users.resetPassword'),
                                        icon: <KeyRound aria-hidden="true" />,
                                        onSelect: () => setResetTarget(user),
                                      },
                                    ]
                                  : []),
                                ...(capabilities.forceLogout
                                  ? [
                                      {
                                        label: t('access.users.forceLogout'),
                                        icon: <LogOut aria-hidden="true" />,
                                        separatorBefore: true,
                                        onSelect: () => setConfirmTarget({ kind: 'forceLogout', user }),
                                      },
                                    ]
                                  : []),
                                ...(capabilities.toggleStatus
                                  ? [
                                      {
                                        label:
                                          user.status === 'active'
                                            ? t('access.users.disable')
                                            : t('access.users.enable'),
                                        icon:
                                          user.status === 'active' ? (
                                            <Ban aria-hidden="true" />
                                          ) : (
                                            <CirclePlay aria-hidden="true" />
                                          ),
                                        onSelect: () => {
                                          if (user.status === 'active') {
                                            setConfirmTarget({ kind: 'disableUser', user });
                                          } else {
                                            void handleToggleStatus(user);
                                          }
                                        },
                                      },
                                    ]
                                  : []),
                                ...(capabilities.delete
                                  ? [
                                      {
                                        label: t('common.delete'),
                                        icon: <Trash2 aria-hidden="true" />,
                                        danger: true,
                                        separatorBefore: true,
                                        onSelect: () => setConfirmTarget({ kind: 'deleteUser', user }),
                                      },
                                    ]
                                  : []),
                              ]}
                            />
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </Table>
          {usersTotal > 0 ? (
            <Pagination
              className="access-pagination"
              page={page}
              pageSize={USER_PAGE_SIZE}
              total={usersTotal}
              onPageChange={handleUserPageChange}
              disabled={usersLoading || usersRefreshing}
            />
          ) : null}
        </div>
      </div>
    );
  }

  /* ── Roles panel ──────────────────────────────────────────────────────── */

  function renderRolesPanel() {
    return (
      <div className="access-panel">
        <PageToolbar className="access-toolbar">
          <div className="access-search">
            <SearchInput
              value={roleSearch}
              onChange={setRoleSearch}
              placeholder={t('accessPage.roleSearchPlaceholder')}
              ariaLabel={t('accessPage.searchRoles')}
            />
          </div>
          <span className="access-count" aria-live="polite">
            {rolesLoading && roles.length === 0 ? null : t('accessPage.rolesCount', { count: visibleRoles.length })}
          </span>
        </PageToolbar>

        {rolesError && roles.length > 0 ? (
          <InfoBar tone="danger" title={t('common.loadFailed')} className="access-notice">
            <div className="access-notice-body">
              <p>{rolesError}</p>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<RefreshCw aria-hidden="true" />}
                loading={rolesLoading}
                onClick={() => void fetchRoles()}
              >
                {t('common.retry')}
              </Button>
            </div>
          </InfoBar>
        ) : null}

        <div className="access-table-region" aria-busy={rolesLoading || undefined}>
          <Table wrapped stickyHeader wrapClassName="fill-scroll" className="access-table">
            <thead>
              <tr>
                <th scope="col">{t('access.roles.name')}</th>
                <th scope="col" className="access-col-permissions">
                  {t('access.roles.permissions')}
                </th>
                <th scope="col" className="access-col-role-users">
                  {t('access.roles.users')}
                </th>
                <th scope="col" className="access-col-actions">
                  {t('common.actions')}
                </th>
              </tr>
            </thead>
            <tbody>
              {rolesLoading && roles.length === 0 ? (
                <TableEmptyRow colSpan={4}>
                  <div className="access-loading" role="status">
                    <Spinner size="sm" decorative />
                    <span>{t('common.loading')}</span>
                  </div>
                </TableEmptyRow>
              ) : rolesError && roles.length === 0 ? (
                <TableEmptyRow colSpan={4}>
                  <EmptyState
                    compact
                    icon={<RefreshCw aria-hidden="true" />}
                    title={t('common.loadFailed')}
                    description={rolesError}
                    action={
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        icon={<RefreshCw aria-hidden="true" />}
                        loading={rolesLoading}
                        onClick={() => void fetchRoles()}
                      >
                        {t('common.retry')}
                      </Button>
                    }
                  />
                </TableEmptyRow>
              ) : visibleRoles.length === 0 ? (
                <TableEmptyRow colSpan={4}>
                  <EmptyState
                    compact
                    icon={hasRoleSearch ? <FilterX aria-hidden="true" /> : <ShieldCheck aria-hidden="true" />}
                    title={hasRoleSearch ? t('common.filterEmpty') : t('access.roles.empty')}
                    description={hasRoleSearch ? t('common.filterEmptyHint') : t('accessPage.rolesEmptyHint')}
                    action={
                      hasRoleSearch ? (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          icon={<FilterX aria-hidden="true" />}
                          onClick={() => setRoleSearch('')}
                        >
                          {t('common.clearSearch')}
                        </Button>
                      ) : undefined
                    }
                  />
                </TableEmptyRow>
              ) : (
                visibleRoles.map((role) => (
                  <tr key={role.id} className="access-row access-row--role">
                    <td className="access-col-role-name">
                      <div className="access-role">
                        <span className="access-role__name">
                          <span className="access-role__title">{role.name}</span>
                          {role.builtin ? (
                            <Badge tone="neutral">{t('access.roles.builtin')}</Badge>
                          ) : null}
                        </span>
                        {roleDescription(role, t) ? (
                          <span className="access-role__description">{roleDescription(role, t)}</span>
                        ) : null}
                      </div>
                    </td>
                    <td className="access-col-permissions access-nowrap">
                      <span className="access-cell-label">{t('access.roles.permissions')}</span>
                      {role.builtin ? (
                        <span className="access-muted">{t('access.roles.allPermissions')}</span>
                      ) : (
                        <span className="access-num">{role.permissionKeys.length}</span>
                      )}
                    </td>
                    <td className="access-col-role-users access-nowrap">
                      <span className="access-cell-label">{t('access.roles.users')}</span>
                      <span className="access-num">{role.userCount}</span>
                    </td>
                    <td className="access-col-actions">
                      {role.builtin ? (
                        <span className="access-muted access-actions-placeholder">—</span>
                      ) : (
                        <div className="access-actions">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            icon={<Pencil aria-hidden="true" />}
                            onClick={() => setRoleDialog({ role })}
                          >
                            {t('common.edit')}
                          </Button>
                          <IconButton
                            label={t('accessPage.deleteRoleAria', { name: role.name })}
                            icon={<Trash2 aria-hidden="true" />}
                            variant="ghost"
                            size="sm"
                            onClick={() => requestDeleteRole(role)}
                          />
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </Table>
        </div>
      </div>
    );
  }

  /* ── Render ───────────────────────────────────────────────────────────── */

  return (
    <Page className="access-page">
      <PageHeader
        title={t('routes.access.title')}
        description={t('access.description')}
        actions={
          <>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={<RefreshCw aria-hidden="true" />}
              loading={refreshing}
              onClick={handleRefresh}
            >
              {t('common.refresh')}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              icon={<Plus aria-hidden="true" />}
              onClick={() =>
                section === 'users' ? setUserDialog({ user: null }) : setRoleDialog({ role: null })
              }
            >
              {t(section === 'users' ? 'access.users.create' : 'access.roles.create')}
            </Button>
          </>
        }
      />

      <PageBody fill>
        <div className="access-viewport">
          <Tabs
            tabs={tabs}
            value={section}
            onChange={switchSection}
            ariaLabel={t('accessPage.sectionTabs')}
            idPrefix="access-section"
            className="access-tabs"
          />
          <section
            id="access-section-panel"
            role="tabpanel"
            aria-labelledby={`access-section-${section}`}
            className="access-section"
          >
            {section === 'users' ? renderUsersPanel() : renderRolesPanel()}
          </section>
        </div>
      </PageBody>

      <UserFormDialog
        open={userDialog !== null}
        user={userDialog?.user ?? null}
        roles={roles}
        rolesLoading={rolesLoading}
        rolesError={rolesError}
        onRetryRoles={() => void fetchRoles()}
        onOpenChange={(next) => {
          if (!next) setUserDialog(null);
        }}
        onSaved={() => {
          setUserDialog(null);
          void refreshLists();
        }}
      />

      <ResetPasswordDialog
        open={resetTarget !== null}
        user={resetTarget}
        onOpenChange={(next) => {
          if (!next) setResetTarget(null);
        }}
        onReset={() => void refreshUsers()}
      />

      <RoleFormDialog
        open={roleDialog !== null}
        role={roleDialog?.role ?? null}
        catalog={catalog}
        catalogLoading={catalogLoading}
        catalogError={catalogError}
        onRetryCatalog={() => void fetchCatalog()}
        onOpenChange={(next) => {
          if (!next) setRoleDialog(null);
        }}
        onSaved={() => {
          setRoleDialog(null);
          void refreshLists();
        }}
      />

      <ConfirmDialog
        open={confirmTarget !== null}
        tone="danger"
        title={confirmTitle}
        description={confirmDescription}
        confirmLabel={confirmLabel}
        cancelLabel={t('common.cancel')}
        onOpenChange={(next) => {
          if (!next) setConfirmTarget(null);
        }}
        onConfirm={() => handleConfirm()}
      >
        {confirmChildren}
      </ConfirmDialog>
    </Page>
  );
}
