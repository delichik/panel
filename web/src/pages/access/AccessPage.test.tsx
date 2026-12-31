// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { ToastProvider } from '@/components/ui';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import { useSessionStore } from '@/stores/session';
import type { AccessRole, AccessUser, PermissionCatalog } from '@/api/access';
import AccessPage from './AccessPage';

const mocks = vi.hoisted(() => ({
  permissions: { catalog: vi.fn() },
  users: {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    resetPassword: vi.fn(),
    forceLogout: vi.fn(),
  },
  roles: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
}));

vi.mock('@/api/access', () => ({
  permissionsApi: mocks.permissions,
  usersApi: mocks.users,
  rolesApi: mocks.roles,
}));

const ALL_PERMISSIONS = ['access.users.manage', 'access.roles.manage'];

const catalog: PermissionCatalog = {
  groups: [
    { key: 'servers', labelKey: 'permissions.group.servers', order: 1 },
    { key: 'overview', labelKey: 'permissions.group.overview', order: 2 },
  ],
  permissions: [
    {
      key: 'servers.view',
      group: 'servers',
      labelKey: 'permissions.servers.view.label',
      descriptionKey: 'permissions.servers.view.label',
      risk: 'normal',
      mode: 'read',
      grantable: true,
      ui: [],
    },
    {
      key: 'servers.manage',
      group: 'servers',
      labelKey: 'permissions.servers.manage.label',
      descriptionKey: 'permissions.servers.manage.label',
      risk: 'normal',
      mode: 'write',
      requires: ['servers.view'],
      grantable: true,
      ui: [],
    },
    {
      key: 'overview.view',
      group: 'overview',
      labelKey: 'permissions.overview.view.label',
      descriptionKey: 'permissions.overview.view.label',
      risk: 'normal',
      mode: 'read',
      grantable: true,
      ui: [],
    },
  ],
};

let users: AccessUser[];
let roles: AccessRole[];

function makeFixtures() {
  users = [
    {
      id: 'u-admin',
      username: 'admin',
      displayName: 'Administrator',
      status: 'active',
      builtin: true,
      mustChangePassword: false,
      roles: [{ id: 'r-admins', name: 'Administrators' }],
      lastLoginAt: '2026-01-02T03:04:05Z',
      createdAt: '2025-12-01T00:00:00Z',
    },
    {
      id: 'u-self',
      username: 'ops',
      displayName: 'Ops',
      status: 'active',
      builtin: false,
      mustChangePassword: false,
      roles: [{ id: 'r-ops', name: 'Operators' }],
      createdAt: '2025-12-02T00:00:00Z',
    },
    {
      id: 'u-alice',
      username: 'alice',
      displayName: 'Alice Chen',
      status: 'disabled',
      builtin: false,
      mustChangePassword: true,
      roles: [],
      createdAt: '2025-12-03T00:00:00Z',
    },
    {
      id: 'u-bob',
      username: 'bob',
      displayName: 'Bob',
      status: 'active',
      builtin: false,
      mustChangePassword: false,
      roles: [{ id: 'r-ops', name: 'Operators' }],
      createdAt: '2025-12-04T00:00:00Z',
    },
  ];
  roles = [
    {
      id: 'r-admins',
      key: 'admin',
      name: 'Administrators',
      description: 'Full access',
      builtin: true,
      permissionKeys: [],
      userCount: 1,
      createdAt: '2025-11-01T00:00:00Z',
    },
    {
      id: 'r-ops',
      key: 'operator',
      name: 'Operators',
      description: 'Day-to-day operations',
      builtin: false,
      permissionKeys: ['servers.view'],
      userCount: 2,
      createdAt: '2025-11-02T00:00:00Z',
    },
  ];
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderPage(entry = '/access/users') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ToastProvider>
        <ErrorDialogHost>
          <Routes>
            <Route path="/access/:section?" element={<AccessPage />} />
          </Routes>
          <LocationProbe />
        </ErrorDialogHost>
      </ToastProvider>
    </MemoryRouter>,
  );
}

/**
 * Visible section only. Shared dialogs keep their children mounted while
 * closed (hidden), so page-level text must be queried inside the tabpanel.
 */
function scoped() {
  return within(screen.getByRole('tabpanel'));
}

function rowFor(text: string): HTMLTableRowElement {
  const node = scoped().getByText(text);
  const row = node.closest('tr');
  if (!row) throw new Error(`No table row found for ${text}`);
  return row;
}

async function findRow(text: string): Promise<HTMLTableRowElement> {
  const node = await scoped().findByText(text);
  const row = node.closest('tr');
  if (!row) throw new Error(`No table row found for ${text}`);
  return row;
}

async function openUserMenu(user: ReturnType<typeof userEvent.setup>, username: string) {
  await user.click(screen.getByRole('button', { name: `More actions for ${username}` }));
}

beforeEach(() => {
  vi.clearAllMocks();
  makeFixtures();
  useSessionStore.setState({
    permissions: [...ALL_PERMISSIONS],
    user: { id: 'u-self', username: 'ops', displayName: 'Ops', isBuiltinAdmin: false },
  });
  // Mirrors the server contract: page/pageSize/q/status are applied before
  // pagination, and total is the filtered total (UI-SHELL-036).
  mocks.users.list.mockImplementation(
    async (query: { page?: number; pageSize?: number; q?: string; status?: string } = {}) => {
      const page = query.page ?? 1;
      const pageSize = query.pageSize ?? 50;
      const q = (query.q ?? '').toLowerCase();
      const filtered = users.filter(
        (user) =>
          (!query.status || user.status === query.status) &&
          (!q || user.username.toLowerCase().includes(q) || user.displayName.toLowerCase().includes(q)),
      );
      const start = (page - 1) * pageSize;
      return {
        items: filtered.slice(start, start + pageSize),
        total: filtered.length,
        page,
        pageSize,
      };
    },
  );
  mocks.roles.list.mockImplementation(async () => ({ items: roles }));
  mocks.permissions.catalog.mockImplementation(async () => catalog);
  mocks.users.create.mockImplementation(async (input: { username: string; displayName?: string }) => {
    const created: AccessUser = {
      id: `u-${input.username}`,
      username: input.username,
      displayName: input.displayName ?? input.username,
      status: 'active',
      builtin: false,
      mustChangePassword: true,
      roles: [],
      createdAt: '2026-01-01T00:00:00Z',
    };
    users.push(created);
    return created;
  });
  mocks.users.update.mockImplementation(async () => users[0]);
  mocks.users.remove.mockResolvedValue(undefined);
  mocks.users.resetPassword.mockResolvedValue(undefined);
  mocks.users.forceLogout.mockResolvedValue(undefined);
  mocks.roles.create.mockImplementation(async (input: { name: string; description?: string; permissionKeys: string[] }) => {
    const created: AccessRole = {
      id: `r-${input.name}`,
      name: input.name,
      description: input.description ?? '',
      builtin: false,
      permissionKeys: input.permissionKeys,
      userCount: 0,
      createdAt: '2026-01-01T00:00:00Z',
    };
    roles.push(created);
    return created;
  });
  mocks.roles.update.mockImplementation(async () => roles[0]);
  mocks.roles.remove.mockResolvedValue(undefined);
});

/* ── Routing and section availability ──────────────────────────────────── */

describe('AccessPage routing', () => {
  it('loads the users section at /access, normalises unknown sections and shows the page header', async () => {
    renderPage('/access');

    expect(await screen.findByRole('heading', { level: 1, name: 'Users & roles' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/access/users'));
    expect(await screen.findByText('admin')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Users' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Roles' })).toBeInTheDocument();
  });

  it('falls back to the users section for unknown sections', async () => {
    renderPage('/access/does-not-exist');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/access/users'));
    expect(await screen.findByText('admin')).toBeInTheDocument();
  });

  it('hides the roles tab and redirects /access/roles to users without access.roles.manage', async () => {
    useSessionStore.setState({ permissions: ['access.users.manage'] });
    renderPage('/access/roles');

    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/access/users'));
    expect(await screen.findByText('admin')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Roles' })).not.toBeInTheDocument();
    expect(mocks.roles.list).not.toHaveBeenCalled();
  });

  it('opens the roles section from the URL when permitted and switches tabs through the URL', async () => {
    const user = userEvent.setup();
    renderPage('/access/roles');

    expect(await scoped().findByText('Administrators')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Roles' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('location')).toHaveTextContent('/access/roles');

    await user.click(screen.getByRole('tab', { name: 'Users' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/access/users'));
    expect(await screen.findByRole('columnheader', { name: 'Last sign-in' })).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Roles' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/access/roles'));
  });
});

/* ── Users list ─────────────────────────────────────────────────────────── */

describe('AccessPage users list', () => {
  it('renders identity, role, status and last sign-in columns with guarded row actions', async () => {
    renderPage('/access/users');
    const adminRow = await findRow('admin');

    expect(mocks.users.list).toHaveBeenCalledWith({ page: 1, pageSize: 20, q: undefined, status: undefined });
    expect(screen.getByRole('columnheader', { name: 'User' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Roles' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Status' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Last sign-in' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Actions' })).toBeInTheDocument();

    // Built-in administrator: informational only, no row actions.
    expect(within(adminRow).getByText('admin')).toBeInTheDocument();
    expect(within(adminRow).getByText('Administrator')).toBeInTheDocument();
    expect(within(adminRow).getByText('Built-in')).toBeInTheDocument();
    expect(within(adminRow).getByText('Administrators')).toBeInTheDocument();
    expect(within(adminRow).getByText('Active')).toBeInTheDocument();
    expect(within(adminRow).queryByText('Never')).not.toBeInTheDocument();
    expect(within(adminRow).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(within(adminRow).queryByRole('button', { name: /More actions/ })).not.toBeInTheDocument();

    // Disabled user never signed in, no roles, must change password.
    const aliceRow = await findRow('alice');
    expect(within(aliceRow).getByText('Alice Chen')).toBeInTheDocument();
    expect(within(aliceRow).getByText('Disabled')).toBeInTheDocument();
    expect(within(aliceRow).getByText('Must change password')).toBeInTheDocument();
    expect(within(aliceRow).getByText('Never')).toBeInTheDocument();
    expect(within(aliceRow).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(within(aliceRow).getByRole('button', { name: 'More actions for alice' })).toBeInTheDocument();

    // Current user is marked, so self-service limits are visible.
    const selfRow = await findRow('ops');
    expect(within(selfRow).getByText('You')).toBeInTheDocument();
    expect(within(selfRow).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(within(selfRow).getByRole('button', { name: 'More actions for ops' })).toBeInTheDocument();
  });

  it('limits self-service row actions and only lists applicable menu items', async () => {
    const user = userEvent.setup();
    renderPage('/access/users');
    await screen.findByText('admin');

    await openUserMenu(user, 'ops');
    expect(await screen.findByRole('menuitem', { name: 'Reset password' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Force sign out' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Disable' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'Reset password' })).not.toBeInTheDocument());

    // Disabled other user: reset, force sign out, enable and delete — never disable.
    await openUserMenu(user, 'alice');
    for (const name of ['Reset password', 'Force sign out', 'Enable', 'Delete']) {
      expect(await screen.findByRole('menuitem', { name })).toBeInTheDocument();
    }
    expect(screen.queryByRole('menuitem', { name: 'Disable' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'Reset password' })).not.toBeInTheDocument());

    // Active other user: disable instead of enable.
    await openUserMenu(user, 'bob');
    expect(await screen.findByRole('menuitem', { name: 'Disable' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Enable' })).not.toBeInTheDocument();
  });

  it('debounces search and status changes, then clears filters from the empty state', async () => {
    const user = userEvent.setup();
    renderPage('/access/users');
    await screen.findByText('admin');
    mocks.users.list.mockClear();

    const search = screen.getByRole('searchbox', { name: 'Search users' });
    await user.type(search, 'ali');
    await waitFor(() =>
      expect(mocks.users.list).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, q: 'ali', status: undefined }),
    );

    const statusFilter = screen.getByRole('combobox', { name: 'Filter by status' });
    await user.selectOptions(statusFilter, 'disabled');
    await waitFor(() =>
      expect(mocks.users.list).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, q: 'ali', status: 'disabled' }),
    );

    // The next server answer is empty while filters are active.
    await user.clear(search);
    await user.type(search, 'zzz');
    expect(await screen.findByText('No matching results')).toBeInTheDocument();
    expect(screen.getByText('Try a different search or clear filters.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() =>
      expect(mocks.users.list).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, q: undefined, status: undefined }),
    );
    expect(await screen.findByText('admin')).toBeInTheDocument();
    expect(search).toHaveValue('');
    expect(statusFilter).toHaveValue('all');
  });

  it('shows a retry state when the initial users load fails and recovers on retry', async () => {
    const user = userEvent.setup();
    mocks.users.list.mockRejectedValueOnce(new Error('user service down'));
    renderPage('/access/users');

    expect(await screen.findByText('user service down')).toBeInTheDocument();
    expect(screen.getByText('Unable to load data.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('admin')).toBeInTheDocument();
    expect(screen.queryByText('user service down')).not.toBeInTheDocument();
  });

  it('keeps the loaded rows and shows a retry notice when a refresh fails', async () => {
    const user = userEvent.setup();
    renderPage('/access/users');
    await screen.findByText('admin');

    mocks.users.list.mockRejectedValueOnce(new Error('refresh broke'));
    await user.click(screen.getByRole('button', { name: 'Refresh' }));

    expect(await screen.findByText('refresh broke')).toBeInTheDocument();
    expect(screen.getByText('Unable to load data.')).toBeInTheDocument();
    // Stale rows stay visible instead of blanking the table.
    expect(screen.getByText('admin')).toBeInTheDocument();
    expect(screen.queryByText('No users yet.')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText('refresh broke')).not.toBeInTheDocument());
    expect(screen.getByText('admin')).toBeInTheDocument();
  });

  it('shows the empty state with the people-empty guidance when there are no users', async () => {
    mocks.users.list.mockResolvedValueOnce({ items: [], total: 0, page: 1, pageSize: 20 });
    renderPage('/access/users');
    expect(await screen.findByText('No users yet.')).toBeInTheDocument();
    expect(screen.getByText('Create a user and assign at least one role.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
  });
});

/* ── Server pagination and URL state (UI-SHELL-035/036) ─────────────────── */

function seedExtraUsers(count: number) {
  for (let index = 0; index < count; index += 1) {
    users.push({
      id: `u-extra-${index}`,
      username: `extra${String(index).padStart(2, '0')}`,
      displayName: `Extra User ${index}`,
      status: index % 4 === 3 ? 'disabled' : 'active',
      builtin: false,
      mustChangePassword: false,
      roles: [{ id: 'r-ops', name: 'Operators' }],
      createdAt: `2026-01-${String((index % 27) + 1).padStart(2, '0')}T00:00:00Z`,
    });
  }
}

describe('AccessPage server pagination', () => {
  it('requests one server page at a time, pins the footer and moves between pages through the URL', async () => {
    seedExtraUsers(23); // 27 users total → 2 pages of 20
    const user = userEvent.setup();
    renderPage('/access/users');

    expect(await scoped().findByText('admin')).toBeInTheDocument();
    expect(mocks.users.list).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, q: undefined, status: undefined });
    expect(scoped().getByText('Users: 27')).toBeInTheDocument();
    const nav = scoped().getByRole('navigation', { name: 'Pagination' });
    expect(within(nav).getByText('1–20 of 27')).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: 'Previous page' })).toBeDisabled();
    // Second page is not fetched until requested (no client-side slicing).
    expect(scoped().queryByText('extra22')).not.toBeInTheDocument();

    await user.click(within(nav).getByRole('button', { name: 'Next page' }));
    await waitFor(() =>
      expect(mocks.users.list).toHaveBeenLastCalledWith({ page: 2, pageSize: 20, q: undefined, status: undefined }),
    );
    expect(screen.getByTestId('location')).toHaveTextContent('/access/users?page=2');
    expect(await scoped().findByText('extra22')).toBeInTheDocument();
    // Page 1 rows are gone: only the 7 rows of page 2 are rendered.
    expect(scoped().queryByText('admin')).not.toBeInTheDocument();
    expect(within(scoped().getByRole('navigation', { name: 'Pagination' })).getByText('21–27 of 27')).toBeInTheDocument();

    await user.click(within(scoped().getByRole('navigation', { name: 'Pagination' })).getByRole('button', { name: 'Previous page' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/access/users'));
    expect(await scoped().findByText('admin')).toBeInTheDocument();
    expect(mocks.users.list).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, q: undefined, status: undefined });
  });

  it('restores q, status and page from a deep link and sends them to the server', async () => {
    seedExtraUsers(23);
    renderPage('/access/users?q=extra&status=active&page=2');

    await waitFor(() =>
      expect(mocks.users.list).toHaveBeenCalledWith({ page: 2, pageSize: 20, q: 'extra', status: 'active' }),
    );
    expect(screen.getByRole('searchbox', { name: 'Search users' })).toHaveValue('extra');
    expect(screen.getByRole('combobox', { name: 'Filter by status' })).toHaveValue('active');
    // 23 extras of which 18 are active; with the 4 fixture users only 4+18
    // users exist, so page 2 has no rows and must be clamped back to page 1.
    await waitFor(() => expect(scoped().getByText('Users: 18')).toBeInTheDocument());
    // URL page beyond the filtered last page is corrected to page 1.
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/access/users?q=extra&status=active'));
    await waitFor(() =>
      expect(mocks.users.list).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, q: 'extra', status: 'active' }),
    );
    expect(await scoped().findByText('Users: 18')).toBeInTheDocument();
  });

  it('resets the page to 1 when the search or status filter changes, removing empty params', async () => {
    seedExtraUsers(23);
    const user = userEvent.setup();
    renderPage('/access/users?page=2');

    expect(await scoped().findByText('extra22')).toBeInTheDocument();
    const search = screen.getByRole('searchbox', { name: 'Search users' });
    await user.type(search, 'extra0');
    await waitFor(() =>
      expect(mocks.users.list).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, q: 'extra0', status: undefined }),
    );
    expect(screen.getByTestId('location')).toHaveTextContent('/access/users?q=extra0');
    // extra00–extra09 match (10 users), so page 2 no longer exists.
    expect(await scoped().findByText('Users: 10')).toBeInTheDocument();
    // 10 results fit one page: the footer remains as a stable page indicator
    // with both navigation buttons disabled.
    const singlePage = scoped().getByRole('navigation', { name: 'Pagination' });
    expect(within(singlePage).getByText('Page 1 of 1')).toBeInTheDocument();
    expect(within(singlePage).getByRole('button', { name: 'Previous page' })).toBeDisabled();
    expect(within(singlePage).getByRole('button', { name: 'Next page' })).toBeDisabled();

    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter by status' }), 'disabled');
    await waitFor(() =>
      expect(mocks.users.list).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, q: 'extra0', status: 'disabled' }),
    );
    expect(screen.getByTestId('location')).toHaveTextContent('/access/users?q=extra0&status=disabled');

    // No user matches both constraints: clearing the search keeps the status
    // filter, then a nonsense query shows the filter-empty state.
    await user.clear(search);
    await user.type(search, 'zzz-no-match');
    await waitFor(() =>
      expect(mocks.users.list).toHaveBeenLastCalledWith({
        page: 1,
        pageSize: 20,
        q: 'zzz-no-match',
        status: 'disabled',
      }),
    );
    expect(await scoped().findByText('No matching results')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/access/users?q=zzz-no-match&status=disabled',
    );

    await user.click(await scoped().findByRole('button', { name: 'Clear filters' }));
    await waitFor(() =>
      expect(mocks.users.list).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, q: undefined, status: undefined }),
    );
    expect(screen.getByTestId('location')).toHaveTextContent('/access/users');
    expect(search).toHaveValue('');
    expect(screen.getByRole('combobox', { name: 'Filter by status' })).toHaveValue('all');
    expect(await scoped().findByText('Users: 27')).toBeInTheDocument();
  });

  it('normalises an invalid page in the URL to page 1 and clamps an out-of-range page', async () => {
    seedExtraUsers(23);
    const { unmount } = renderPage('/access/users?page=abc');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/access/users'));
    await waitFor(() =>
      expect(mocks.users.list).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, q: undefined, status: undefined }),
    );
    expect(await scoped().findByText('admin')).toBeInTheDocument();
    unmount();

    renderPage('/access/users?page=99');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/access/users?page=2'));
    await waitFor(() =>
      expect(mocks.users.list).toHaveBeenLastCalledWith({ page: 2, pageSize: 20, q: undefined, status: undefined }),
    );
    expect(await scoped().findByText('extra22')).toBeInTheDocument();
  });
});

/* ── Create / edit user ─────────────────────────────────────────────────── */

describe('AccessPage user dialogs', () => {
  it('validates the create form, focuses the first error and creates the user', async () => {
    const user = userEvent.setup();
    renderPage('/access/users');
    await screen.findByText('admin');

    await user.click(screen.getByRole('button', { name: 'New user' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Create user' })).toBeInTheDocument();

    const createButton = within(dialog).getByRole('button', { name: 'Create' });
    await user.click(createButton);
    expect(within(dialog).getByText('Enter a username.')).toBeInTheDocument();
    expect(within(dialog).getByText('Enter an initial password.')).toBeInTheDocument();
    const username = within(dialog).getByLabelText(/^Username/);
    expect(username).toHaveFocus();

    await user.type(username, 'bad name');
    await user.type(within(dialog).getByLabelText(/^Initial password/), 'short');
    await user.click(createButton);
    expect(
      within(dialog).getByText('Use only letters, digits, dots, underscores, or hyphens.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('New password must be at least 8 characters.')).toBeInTheDocument();
    expect(username).toHaveFocus();
    expect(mocks.users.create).not.toHaveBeenCalled();

    await user.clear(username);
    await user.type(username, 'ops.admin-1_x');
    const password = within(dialog).getByLabelText(/^Initial password/);
    await user.clear(password);
    await user.type(password, 'S3curePass!');
    await user.click(within(dialog).getByRole('checkbox', { name: /^Operators/ }));
    await user.click(createButton);

    await waitFor(() => expect(mocks.users.create).toHaveBeenCalledTimes(1));
    expect(mocks.users.create).toHaveBeenCalledWith({
      username: 'ops.admin-1_x',
      displayName: '',
      password: 'S3curePass!',
      roleIds: ['r-ops'],
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('ops.admin-1_x')).toBeInTheDocument();
    expect(
      await screen.findByText('User created. They must change the password at first sign-in.'),
    ).toBeInTheDocument();
  });

  it('keeps the create dialog open with an inline error when the server rejects the user', async () => {
    const user = userEvent.setup();
    renderPage('/access/users');
    await screen.findByText('admin');

    await user.click(screen.getByRole('button', { name: 'New user' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^Username/), 'taken');
    await user.type(within(dialog).getByLabelText(/^Initial password/), 'S3curePass!');
    mocks.users.create.mockRejectedValueOnce(new Error('username already exists'));
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));

    expect(await within(dialog).findByText('username already exists')).toBeInTheDocument();
    expect(within(dialog).getByText('Unable to create the user.')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Reopening starts from a clean form: the previous server error is gone.
    await user.click(screen.getByRole('button', { name: 'New user' }));
    const reopened = await screen.findByRole('dialog');
    await waitFor(() => expect(within(reopened).queryByText('username already exists')).not.toBeInTheDocument());
    expect(within(reopened).getByLabelText(/^Username/)).toHaveValue('');
  });

  it('edits a user keeping the username locked and saves role assignments', async () => {
    const user = userEvent.setup();
    renderPage('/access/users');
    await screen.findByText('alice');

    await user.click(within(rowFor('alice')).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Edit user' })).toBeInTheDocument();

    const username = within(dialog).getByLabelText(/^Username/);
    expect(username).toBeDisabled();
    expect(username).toHaveValue('alice');
    expect(within(dialog).queryByLabelText(/^Initial password/)).not.toBeInTheDocument();

    const displayName = within(dialog).getByLabelText(/^Display name/);
    expect(displayName).toHaveValue('Alice Chen');

    await user.clear(displayName);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText('Display name is required.')).toBeInTheDocument();
    expect(displayName).toHaveFocus();

    await user.type(displayName, 'Alice Wong');
    await user.click(await within(dialog).findByRole('checkbox', { name: /^Operators/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(mocks.users.update).toHaveBeenCalledWith('u-alice', {
        displayName: 'Alice Wong',
        roleIds: ['r-ops'],
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('User updated.')).toBeInTheDocument();
  });

  it('offers a retry inside the user dialog when the role list failed to load', async () => {
    const user = userEvent.setup();
    mocks.roles.list.mockRejectedValueOnce(new Error('roles unavailable'));
    renderPage('/access/users');
    await screen.findByText('admin');

    await user.click(screen.getByRole('button', { name: 'New user' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('roles unavailable')).toBeInTheDocument();
    expect(within(dialog).getByText('Unable to load data.')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Retry' }));
    expect(await within(dialog).findByRole('checkbox', { name: /^Operators/ })).toBeInTheDocument();
    expect(within(dialog).queryByText('roles unavailable')).not.toBeInTheDocument();
  });
});

/* ── Reset password, force sign-out, status and deletion ────────────────── */

describe('AccessPage user row actions', () => {
  it('resets a user password after validation', async () => {
    const user = userEvent.setup();
    renderPage('/access/users');
    await screen.findByText('alice');

    await openUserMenu(user, 'alice');
    await user.click(await screen.findByRole('menuitem', { name: 'Reset password' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Reset user password' })).toBeInTheDocument();

    const newPassword = within(dialog).getByLabelText(/^New password/);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText('Enter a new password.')).toBeInTheDocument();
    expect(newPassword).toHaveFocus();

    await user.type(newPassword, 'short');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText('New password must be at least 8 characters.')).toBeInTheDocument();
    expect(mocks.users.resetPassword).not.toHaveBeenCalled();

    await user.clear(newPassword);
    await user.type(newPassword, 'N3wPassw0rd!');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mocks.users.resetPassword).toHaveBeenCalledWith('u-alice', 'N3wPassw0rd!'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(
      await screen.findByText(
        'Password reset. Existing sessions were revoked and the user must change it at next sign-in.',
      ),
    ).toBeInTheDocument();
  });

  it('forces sign-out only after confirmation', async () => {
    const user = userEvent.setup();
    renderPage('/access/users');
    await screen.findByText('alice');

    await openUserMenu(user, 'alice');
    await user.click(await screen.findByRole('menuitem', { name: 'Force sign out' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Force sign out' })).toBeInTheDocument();
    expect(
      within(dialog).getByText('Revoke all active sessions and access credentials for “alice”?'),
    ).toBeInTheDocument();
    expect(mocks.users.forceLogout).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Force sign out' }));
    await waitFor(() => expect(mocks.users.forceLogout).toHaveBeenCalledWith('u-alice'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('All sessions and credentials for the user were revoked.')).toBeInTheDocument();
  });

  it('confirms before disabling an active user', async () => {
    const user = userEvent.setup();
    renderPage('/access/users');
    await screen.findByText('bob');

    await openUserMenu(user, 'bob');
    await user.click(await screen.findByRole('menuitem', { name: 'Disable' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Disable user' })).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        'Disable “bob”? The user is signed out immediately and cannot sign in again until the account is re-enabled.',
      ),
    ).toBeInTheDocument();
    expect(mocks.users.update).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Disable' }));
    await waitFor(() => expect(mocks.users.update).toHaveBeenCalledWith('u-bob', { status: 'disabled' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('User disabled.')).toBeInTheDocument();
  });

  it('enables a disabled user directly without a confirmation', async () => {
    const user = userEvent.setup();
    renderPage('/access/users');
    await screen.findByText('alice');

    await openUserMenu(user, 'alice');
    await user.click(await screen.findByRole('menuitem', { name: 'Enable' }));

    await waitFor(() => expect(mocks.users.update).toHaveBeenCalledWith('u-alice', { status: 'active' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByText('User enabled.')).toBeInTheDocument();
  });

  it('deletes a user after confirmation and refreshes the list', async () => {
    const user = userEvent.setup();
    renderPage('/access/users');
    await screen.findByText('bob');
    mocks.users.remove.mockImplementationOnce(async () => {
      users = users.filter((item) => item.id !== 'u-bob');
    });

    await openUserMenu(user, 'bob');
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Delete user' })).toBeInTheDocument();
    expect(
      within(dialog).getByText('Delete “bob”? Their sessions and credentials are revoked immediately.'),
    ).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mocks.users.remove).toHaveBeenCalledWith('u-bob'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('User deleted.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('bob')).not.toBeInTheDocument());
  });

  it('reports a rejected row action in the blocking error dialog and keeps the user', async () => {
    const user = userEvent.setup();
    renderPage('/access/users');
    await screen.findByText('bob');
    mocks.users.remove.mockRejectedValueOnce(new Error('cannot remove the last administrator'));

    await openUserMenu(user, 'bob');
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    const confirm = await screen.findByRole('dialog');
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));

    expect(await screen.findByText('cannot remove the last administrator')).toBeInTheDocument();
    expect(screen.getByText('bob')).toBeInTheDocument();
    // The confirmation closed and only the blocking error dialog remains open.
    expect(screen.getAllByRole('dialog')).toHaveLength(1);

    // Dismiss the blocking dialog so the shared error store does not leak into the next test.
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

/* ── Roles ──────────────────────────────────────────────────────────────── */

describe('AccessPage roles', () => {
  it('renders builtin and custom roles with permission and user counts', async () => {
    renderPage('/access/roles');
    const adminRow = await findRow('Administrators');

    expect(screen.getByText('Roles: 2')).toBeInTheDocument();
    expect(within(adminRow).getByText('Full access')).toBeInTheDocument();
    expect(within(adminRow).getByText('Built-in')).toBeInTheDocument();
    expect(within(adminRow).getByText('All')).toBeInTheDocument();
    expect(within(adminRow).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(within(adminRow).queryByRole('button', { name: 'Delete role Administrators' })).not.toBeInTheDocument();

    const opsRow = await findRow('Operators');
    expect(within(opsRow).getByText('Day-to-day operations across servers and applications.')).toBeInTheDocument();
    expect(within(opsRow).getByText('1')).toBeInTheDocument();
    expect(within(opsRow).getByText('2')).toBeInTheDocument();
    expect(within(opsRow).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(within(opsRow).getByRole('button', { name: 'Delete role Operators' })).toBeInTheDocument();
  });

  it('filters roles locally and shows a filter-empty state', async () => {
    const user = userEvent.setup();
    renderPage('/access/roles');
    await scoped().findByText('Administrators');
    mocks.roles.list.mockClear();

    const search = screen.getByRole('searchbox', { name: 'Search roles' });
    await user.type(search, 'oper');
    expect(await scoped().findByText('Operators')).toBeInTheDocument();
    expect(scoped().queryByText('Administrators')).not.toBeInTheDocument();
    expect(screen.getByText('Roles: 1')).toBeInTheDocument();
    expect(mocks.roles.list).not.toHaveBeenCalled();

    await user.clear(search);
    await user.type(search, 'zzz');
    expect(await screen.findByText('No matching results')).toBeInTheDocument();
    expect(screen.getByText('Try a different search or clear filters.')).toBeInTheDocument();
  });

  it('shows a retry state when the roles load fails and recovers on retry', async () => {
    const user = userEvent.setup();
    mocks.roles.list.mockRejectedValueOnce(new Error('roles unavailable'));
    renderPage('/access/roles');

    expect(await scoped().findByText('roles unavailable')).toBeInTheDocument();
    expect(scoped().getByText('Unable to load data.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await scoped().findByText('Administrators')).toBeInTheDocument();
    expect(scoped().queryByText('roles unavailable')).not.toBeInTheDocument();
  });

  it('creates a role with dependency-aware permission toggles and validates required fields', async () => {
    const user = userEvent.setup();
    renderPage('/access/roles');
    await scoped().findByText('Administrators');

    await user.click(screen.getByRole('button', { name: 'New role' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Create role' })).toBeInTheDocument();
    expect(
      within(dialog).getByText('New roles take effect after they are assigned to a user.'),
    ).toBeInTheDocument();

    const createButton = within(dialog).getByRole('button', { name: 'Create' });
    await user.click(createButton);
    expect(within(dialog).getByText('Enter a role name.')).toBeInTheDocument();
    expect(within(dialog).getByText('Select at least one permission.')).toBeInTheDocument();
    const nameInput = within(dialog).getByLabelText(/^Name/);
    expect(nameInput).toHaveFocus();

    await user.type(nameInput, 'Auditors');
    await user.click(createButton);
    expect(within(dialog).queryByText('Enter a role name.')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Select at least one permission.');
    const viewServers = within(dialog).getByRole('checkbox', { name: 'View servers' });
    expect(viewServers).toHaveFocus();

    const manageServers = within(dialog).getByRole('checkbox', { name: 'Manage servers' });
    await user.click(manageServers);
    expect(viewServers).toBeChecked();
    expect(manageServers).toBeChecked();

    // Unchecking the dependency drops everything that requires it.
    await user.click(viewServers);
    expect(viewServers).not.toBeChecked();
    expect(manageServers).not.toBeChecked();

    // Re-checking the dependent pulls the dependency back in.
    await user.click(manageServers);
    expect(viewServers).toBeChecked();
    expect(manageServers).toBeChecked();
    await user.click(within(dialog).getByRole('checkbox', { name: 'View overview' }));

    await user.click(createButton);
    await waitFor(() => expect(mocks.roles.create).toHaveBeenCalledTimes(1));
    const payload = mocks.roles.create.mock.calls[0][0] as {
      name: string;
      description: string;
      permissionKeys: string[];
    };
    expect(payload.name).toBe('Auditors');
    expect(payload.description).toBe('');
    expect([...payload.permissionKeys].sort()).toEqual(['overview.view', 'servers.manage', 'servers.view']);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('Role saved.')).toBeInTheDocument();
    expect(await scoped().findByText('Auditors')).toBeInTheDocument();
  });

  it('edits a role and shows how many users are affected', async () => {
    const user = userEvent.setup();
    renderPage('/access/roles');
    await scoped().findByText('Operators');

    await user.click(within(rowFor('Operators')).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Edit role' })).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        'Assigned to 2 users. Permission changes take effect immediately for everyone with this role.',
      ),
    ).toBeInTheDocument();

    const nameInput = within(dialog).getByLabelText(/^Name/);
    expect(nameInput).toHaveValue('Operators');
    expect(within(dialog).getByRole('checkbox', { name: 'View servers' })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'Manage servers' })).not.toBeChecked();

    await user.clear(nameInput);
    await user.type(nameInput, 'Operators Plus');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Manage servers' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mocks.roles.update).toHaveBeenCalledTimes(1));
    const [roleId, payload] = mocks.roles.update.mock.calls[0] as [
      string,
      { name: string; description: string; permissionKeys: string[] },
    ];
    expect(roleId).toBe('r-ops');
    expect(payload.name).toBe('Operators Plus');
    expect(payload.description).toBe('Day-to-day operations');
    expect([...payload.permissionKeys].sort()).toEqual(['servers.manage', 'servers.view']);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('Role saved.')).toBeInTheDocument();
  });

  it('warns before deleting a role in use and surfaces the server rejection', async () => {
    const user = userEvent.setup();
    renderPage('/access/roles');
    await scoped().findByText('Operators');
    mocks.roles.remove.mockRejectedValueOnce(new Error('role is still assigned to users'));

    await user.click(screen.getByRole('button', { name: 'Delete role Operators' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Delete role' })).toBeInTheDocument();
    expect(
      within(dialog).getByText('Delete “Operators”? Roles that are still assigned cannot be deleted.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/This role is still assigned to 2 users/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mocks.roles.remove).toHaveBeenCalledWith('r-ops'));
    expect(await screen.findByText('role is still assigned to users')).toBeInTheDocument();
    expect(scoped().getByText('Operators')).toBeInTheDocument();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);

    // Dismiss the blocking error dialog so the shared error store does not leak into the next test.
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('deletes an unused role after confirmation', async () => {
    roles.push({
      id: 'r-auditors',
      name: 'Auditors',
      description: 'Read-only auditors',
      builtin: false,
      permissionKeys: ['overview.view'],
      userCount: 0,
      createdAt: '2025-11-03T00:00:00Z',
    });
    mocks.roles.remove.mockImplementationOnce(async () => {
      roles = roles.filter((role) => role.id !== 'r-auditors');
    });
    const user = userEvent.setup();
    renderPage('/access/roles');
    await scoped().findByText('Auditors');

    await user.click(screen.getByRole('button', { name: 'Delete role Auditors' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Delete role' })).toBeInTheDocument();
    expect(within(dialog).queryByText(/still assigned to/)).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mocks.roles.remove).toHaveBeenCalledWith('r-auditors'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('Role deleted.')).toBeInTheDocument();
    await waitFor(() => expect(scoped().queryByText('Auditors')).not.toBeInTheDocument());
  });

  it('offers a retry inside the role dialog when the permission catalog failed to load', async () => {
    const user = userEvent.setup();
    mocks.permissions.catalog.mockRejectedValueOnce(new Error('catalog offline'));
    renderPage('/access/roles');
    await scoped().findByText('Administrators');

    await user.click(screen.getByRole('button', { name: 'New role' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('catalog offline')).toBeInTheDocument();
    expect(within(dialog).getByText('Unable to load data.')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Retry' }));
    expect(await within(dialog).findByRole('checkbox', { name: 'View servers' })).toBeInTheDocument();
    expect(within(dialog).queryByText('catalog offline')).not.toBeInTheDocument();
  });
});
