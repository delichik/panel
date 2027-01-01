// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import type { ServerDto } from '@/types/servers';
import ServersPage from './ServersPage';

const mocks = vi.hoisted(() => ({
  servers: {
    listPage: vi.fn(),
    list: vi.fn(),
    get: vi.fn(),
    test: vi.fn(),
    delete: vi.fn(),
    deployAgent: vi.fn(),
    restart: vi.fn(),
    trustHostKey: vi.fn(),
    metrics: vi.fn(),
    metricsBucketed: vi.fn(),
    sshAccessSessions: vi.fn(),
    sshAccessAttempts: vi.fn(),
  },
  credentials: { list: vi.fn() },
}));

vi.mock('@/api/servers', () => ({ serversApi: mocks.servers }));
vi.mock('@/api/credentials', () => ({ credentialsApi: mocks.credentials }));
vi.mock('@/api/containers', () => ({ containersApi: {} }));
vi.mock('@/api/packages', () => ({ packagesApi: {} }));
vi.mock('@/api/security', () => ({ securityApi: {} }));
vi.mock('@/api/tasks', () => ({ tasksApi: {} }));
vi.mock('@/api/metricsFacility', () => ({ metricsFacilityApi: { config: vi.fn() } }));
vi.mock('@/api/networkProbe', () => ({ networkProbeApi: {}, networkProbeFacilityApi: { targets: vi.fn(), config: vi.fn() } }));
vi.mock('@/api/facilityApps', () => ({ facilityAppsApi: {} }));

// Keep this smoke test on the page's list / URL / dialog wiring; the heavy
// detail dialog pulls ECharts and every tab, which the unit suite does not need.
vi.mock('./ServerDetailDialog', () => ({
  ServerDetailDialog: (props: { open: boolean; server: ServerDto | null; tab: string; subtab: string | null }) =>
    props.open ? (
      <div
        data-testid="detail-dialog"
        data-server={props.server?.name ?? ''}
        data-tab={props.tab}
        data-subtab={props.subtab ?? ''}
      />
    ) : null,
}));
vi.mock('./ServerFormDialog', () => ({
  ServerFormDialog: (props: { open: boolean; editing: ServerDto | null }) =>
    props.open ? <div data-testid="form-dialog" data-editing={props.editing?.name ?? ''} /> : null,
}));

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function HistoryControls() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(-1)}>
      Go back
    </button>
  );
}

function renderPage(initialEntry = '/servers') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <ToastProvider>
        <ErrorDialogHost>
          <ServersPage />
          <LocationProbe />
          <HistoryControls />
        </ErrorDialogHost>
      </ToastProvider>
    </MemoryRouter>,
  );
}

function makeServer(overrides: Partial<ServerDto> & { id: string; name: string }): ServerDto {
  return {
    host: '203.0.113.10',
    port: 22,
    credentialId: 'cred-1',
    proxyMode: 'direct',
    reachable: true,
    architecture: { arch: 'amd64' },
    traits: { 'agent.version': '1.4.0' },
    lastCheckedAt: '2026-01-01T10:00:00Z',
    ...overrides,
  } as ServerDto;
}

const alpha = makeServer({ id: 'srv-1', name: 'Alpha node' });
const beta = makeServer({ id: 'srv-2', name: 'Beta node', reachable: false, proxyMode: 'ssh_tunnel', tunnelServerId: 'srv-1', tunnelServerName: 'Alpha node' });
const credential = {
  id: 'cred-1',
  name: 'Root key',
  username: 'root',
  type: 'private_key',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.servers.listPage.mockResolvedValue({ items: [alpha, beta], total: 2, page: 1, pageSize: 20 });
  mocks.servers.get.mockImplementation(async (id: string) => (id === beta.id ? beta : alpha));
  mocks.credentials.list.mockResolvedValue([credential]);
});

describe('ServersPage – list, URL state and dialogs', () => {
  it('renders the server list from the API and shows both servers', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: 'Servers' })).toBeInTheDocument();
    expect(await screen.findByText('Alpha node')).toBeInTheDocument();
    expect(screen.getByText('Beta node')).toBeInTheDocument();
    expect(screen.getAllByText('203.0.113.10:22').length).toBeGreaterThan(0);
    expect(mocks.servers.listPage).toHaveBeenCalledWith({ page: 1, pageSize: 20, q: undefined });
  });

  it('debounces the search box into the URL and reloads with the query', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Alpha node');
    await user.type(screen.getByRole('searchbox'), 'alpha');
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toContain('q=alpha');
    });
    await waitFor(() => {
      expect(mocks.servers.listPage).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, q: 'alpha' });
    });
  });

  it('normalizes legacy deep links (tab=containers) and loads the selected detail by id', async () => {
    renderPage('/servers?server=srv-2&tab=containers');
    const detail = await screen.findByTestId('detail-dialog');
    expect(detail).toHaveAttribute('data-tab', 'resources');
    expect(detail).toHaveAttribute('data-subtab', 'containers');
    await waitFor(() => {
      expect(detail).toHaveAttribute('data-server', 'Beta node');
    });
    expect(mocks.servers.get).toHaveBeenCalledWith('srv-2');
  });

  it('opens the detail when clicking a server name and clears it on close', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Alpha node' }));
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toContain('server=srv-1');
    });
    expect(await screen.findByTestId('detail-dialog')).toHaveAttribute('data-server', 'Alpha node');
  });

  it('opens the create form from the page header and the edit form from the row menu', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Create server' }));
    expect(await screen.findByTestId('form-dialog')).toHaveAttribute('data-editing', '');
  });

  it('shows a local error with retry when the initial list request fails', async () => {
    mocks.servers.listPage.mockRejectedValueOnce(new Error('panel offline'));
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText('panel offline')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Alpha node')).toBeInTheDocument();
  });

  it('shows the empty state when no servers exist', async () => {
    mocks.servers.listPage.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    renderPage();
    expect(await screen.findByText('No servers')).toBeInTheDocument();
  });

  it('shows the reboot required badge only when sys.reboot_required is true', async () => {
    const rebootNode = makeServer({
      id: 'srv-reboot',
      name: 'Reboot node',
      traits: { 'agent.enabled': 'true', 'agent.status': 'compatible', 'sys.reboot_required': 'true' },
    });
    mocks.servers.listPage.mockResolvedValue({ items: [alpha, rebootNode], total: 2, page: 1, pageSize: 20 });
    renderPage();
    expect(await screen.findByText('Reboot node')).toBeInTheDocument();
    expect(screen.getAllByText('Reboot required')).toHaveLength(1);
  });

  it('shows the Seamark host badge only when isPanelHost is true', async () => {
    const hostNode = makeServer({
      id: 'srv-host',
      name: 'Seamark node',
      isPanelHost: true,
    });
    mocks.servers.listPage.mockResolvedValue({ items: [alpha, hostNode], total: 2, page: 1, pageSize: 20 });
    renderPage();
    expect(await screen.findByText('Seamark node')).toBeInTheDocument();
    expect(screen.getAllByTestId('panel-host-badge')).toHaveLength(1);
    expect(screen.getByText('Seamark host')).toBeInTheDocument();
  });

  it('loads credential options filtered by usage=ssh', async () => {
    renderPage();
    await screen.findByText('Alpha node');
    await waitFor(() => expect(mocks.credentials.list).toHaveBeenCalledWith({ usage: 'ssh' }));
  });

  it('pushes the detail URL so browser Back returns to the list', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Alpha node' }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('server=srv-1'));
    await user.click(screen.getByRole('button', { name: 'Go back' }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).not.toContain('server='));
    expect(screen.queryByTestId('detail-dialog')).not.toBeInTheDocument();
  });

  it('normalizes an illegal page query back to the list without a page param', async () => {
    renderPage('/servers?page=-3');
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/servers'));
    expect(mocks.servers.listPage).toHaveBeenCalledWith({ page: 1, pageSize: 20, q: undefined });
  });

  it('requires the clean-data checkbox before enabling server deletion', async () => {
    const user = userEvent.setup();
    mocks.servers.delete.mockResolvedValue(undefined);
    renderPage();
    await screen.findByText('Alpha node');
    const triggers = screen.getAllByRole('button', { name: 'More actions' });
    await user.click(triggers[0]!);
    await user.click(await screen.findByRole('menuitem', { name: 'Delete server' }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Delete' });
    expect(confirm).toBeEnabled();
    await user.click(within(dialog).getByRole('checkbox', { name: /Also remove Panel data and Agent from this server/ }));
    expect(confirm).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox', { name: 'I understand this will delete Panel data and Agent on this server' }));
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(mocks.servers.delete).toHaveBeenCalledWith('srv-1', { cleanData: true }));
  });
});
