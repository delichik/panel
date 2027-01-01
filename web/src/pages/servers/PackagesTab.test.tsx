// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import type { ServerDto } from '@/types/servers';
import PackagesTab from './PackagesTab';

const mocks = vi.hoisted(() => ({
  packages: {
    updates: vi.fn(),
    upgradeSelected: vi.fn(),
    upgradeAll: vi.fn(),
    refresh: vi.fn(),
  },
}));

vi.mock('@/api/packages', () => ({ packagesApi: mocks.packages }));

const server = {
  id: 'srv-1',
  name: 'Node',
  reachable: true,
  os: { supported: true },
  privilege: { mode: 'root', privileged: true },
} as unknown as ServerDto;

const updates = [
  { name: 'openssl', installedVersion: '1.0', candidateVersion: '1.1', source: 'main', security: false, securityKnown: true },
  { name: 'docker-ce', installedVersion: '2.0', candidateVersion: '2.1', source: 'main', security: false, securityKnown: true },
];

function renderTab() {
  return render(
    <ToastProvider>
      <PackagesTab server={server} />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.packages.updates.mockResolvedValue({
    serverId: 'srv-1',
    updates,
    refreshing: false,
  });
  mocks.packages.upgradeSelected.mockResolvedValue({ taskId: 'task-1' });
});

describe('PackagesTab – selection follows the current snapshot', () => {
  it('shows the batch bar only with a selection and never submits hidden rows', async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findByRole('checkbox', { name: 'Select openssl' });
    expect(screen.queryByRole('button', { name: 'Upgrade selected' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('packages-batch-bar')).not.toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: 'Select openssl' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select docker-ce' }));
    expect(screen.getByTestId('packages-batch-bar')).toBeInTheDocument();
    expect(screen.getByText('2 packages selected')).toBeInTheDocument();

    await user.type(screen.getByRole('searchbox'), 'docker');
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: 'Select openssl' })).not.toBeInTheDocument());
    const bar = screen.getByTestId('packages-batch-bar');
    expect(within(bar).getByText('1 packages selected')).toBeInTheDocument();

    await user.click(within(bar).getByRole('button', { name: 'Upgrade selected' }));
    await waitFor(() => expect(mocks.packages.upgradeSelected).toHaveBeenCalledWith('srv-1', ['docker-ce']));
  });
});