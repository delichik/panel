// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import type { ServerDto } from '@/types/servers';
import VolumesTab from './VolumesTab';

const mocks = vi.hoisted(() => ({
  containers: {
    volumes: vi.fn(),
    refreshVolumes: vi.fn(),
    deleteVolume: vi.fn(),
    deleteUnusedVolumes: vi.fn(),
  },
}));

vi.mock('@/api/containers', () => ({ containersApi: mocks.containers }));

const server = {
  id: 'srv-1',
  name: 'Node',
  host: '203.0.113.10',
  port: 22,
  credentialId: 'cred-1',
  proxyMode: 'direct',
  reachable: true,
  traits: { 'agent.status': 'compatible', 'agent.url': 'http://127.0.0.1:9000' },
} as unknown as ServerDto;

function renderTab() {
  return render(
    <ToastProvider>
      <ErrorDialogHost>
        <VolumesTab server={server} />
      </ErrorDialogHost>
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.containers.volumes.mockResolvedValue({
    items: [{ name: 'cache-vol', driver: 'local', mountpoint: '/var/lib/docker/volumes/cache', inUse: false, containerCount: 0 }],
    observedAt: '2026-01-01T00:00:00Z',
    stale: false,
    refreshing: false,
  });
  mocks.containers.refreshVolumes.mockResolvedValue({ taskId: 'task-refresh' });
  mocks.containers.deleteVolume.mockResolvedValue({ taskId: 'task-delete' });
});

describe('VolumesTab – guarded volume delete', () => {
  it('keeps the confirm button disabled until the impact checkbox is checked', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Delete' });
    expect(confirm).toBeDisabled();
    await user.click(confirm);
    expect(mocks.containers.deleteVolume).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('checkbox', { name: 'I understand the impact.' }));
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(mocks.containers.deleteVolume).toHaveBeenCalledWith('srv-1', 'cache-vol'));
  });
});