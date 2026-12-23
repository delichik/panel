// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import type { ServerDto } from '@/types/servers';
import AgentTab from './AgentTab';

const mocks = vi.hoisted(() => ({
  servers: {
    deployAgent: vi.fn(),
    restart: vi.fn(),
    trustHostKey: vi.fn(),
  },
  tasks: {
    get: vi.fn(),
    logs: vi.fn(),
  },
}));

vi.mock('@/api/servers', () => ({ serversApi: mocks.servers }));
vi.mock('@/api/tasks', () => ({ tasksApi: mocks.tasks }));

function makeServer(overrides: Partial<ServerDto> = {}): ServerDto {
  return {
    id: 'srv-host',
    name: 'Host Alpha',
    host: '203.0.113.10',
    port: 22,
    credentialId: 'cred-1',
    proxyMode: 'direct',
    tunnelServerId: '',
    tunnelServerName: '',
    socks5Address: '',
    socks5Username: '',
    proxyInvalid: false,
    proxyError: '',
    reachable: true,
    privilege: { mode: 'root', privileged: true },
    traits: { 'agent.enabled': 'true', 'agent.status': 'compatible' },
    ...overrides,
  };
}

function renderTab(server: ServerDto) {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <AgentTab server={server} canManage onReload={async () => {}} />
      </ToastProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.servers.restart.mockResolvedValue({ taskId: 'task-123' });
});

describe('AgentTab – restart confirmation', () => {
  it('interpolates server name and shows a non-blocking warning for the Seamark host', async () => {
    const user = userEvent.setup();
    renderTab(makeServer({ isPanelHost: true }));

    await user.click(screen.getByRole('button', { name: 'Restart host' }));
    expect(await screen.findByText('Restart Host Alpha?')).toBeInTheDocument();
    expect(screen.queryByText(/\{name\}/)).not.toBeInTheDocument();
    expect(screen.getByTestId('restart-panel-host-warning')).toBeInTheDocument();

    const confirmButtons = screen.getAllByRole('button', { name: 'Restart host' });
    const confirmButton = confirmButtons[confirmButtons.length - 1];
    expect(confirmButton).not.toBeDisabled();

    await user.click(confirmButton);
    await waitFor(() => {
      expect(mocks.servers.restart).toHaveBeenCalledWith('srv-host');
    });
  });

  it('hides the Seamark host warning for other servers', async () => {
    const user = userEvent.setup();
    renderTab(makeServer({ id: 'srv-other', name: 'Worker One', isPanelHost: false }));

    await user.click(screen.getByRole('button', { name: 'Restart host' }));
    expect(await screen.findByText('Restart Worker One?')).toBeInTheDocument();
    expect(screen.queryByTestId('restart-panel-host-warning')).not.toBeInTheDocument();
  });
});
