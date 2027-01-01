// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import type { ServerDto } from '@/types/servers';
import ImagesTab from './ImagesTab';

const mocks = vi.hoisted(() => ({
  containers: {
    images: vi.fn(),
    deleteImage: vi.fn(),
    refreshImages: vi.fn(),
    pullImage: vi.fn(),
    upgradeSelectedImages: vi.fn(),
    upgradeAllImages: vi.fn(),
    deleteUnusedImages: vi.fn(),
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
        <ImagesTab server={server} />
      </ErrorDialogHost>
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.containers.images.mockResolvedValue({
    items: [{ id: 'img-1', reference: 'busybox:1.36', size: 1024 * 1024, inUse: false }],
    stale: false,
    refreshing: false,
  });
  mocks.containers.deleteImage.mockResolvedValue({ taskId: 'task-1' });
});

describe('ImagesTab – guarded image delete', () => {
  it('keeps the confirm button disabled until the impact checkbox is checked', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Delete' });
    expect(confirm).toBeDisabled();
    await user.click(confirm);
    expect(mocks.containers.deleteImage).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('checkbox', { name: 'I understand the impact.' }));
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(mocks.containers.deleteImage).toHaveBeenCalledWith('srv-1', 'img-1'));
  });
});