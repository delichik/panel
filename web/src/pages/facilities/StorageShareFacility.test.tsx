// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import { translate } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import { StorageShareFacility } from './StorageShareFacility';

const mocks = vi.hoisted(() => ({
  storage: { get: vi.fn(), status: vi.fn(), save: vi.fn() },
  servers: { list: vi.fn() },
}));

vi.mock('@/api/facilityApps', () => ({ storageShareFacilityApi: mocks.storage }));
vi.mock('@/api/servers', () => ({ serversApi: mocks.servers }));
vi.mock('@/api/download', () => ({ saveBlobDownload: vi.fn() }));

const savedConfig = {
  enabled: false,
  servers: [],
  references: [],
  version: 1,
  updatedAt: '2026-12-30T00:00:00.000Z',
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/applications/facility-apps/storage-share/config']}>
      <ErrorDialogHost>
        <ToastProvider>
          <Routes>
            <Route
              path="/applications/facility-apps/storage-share/config"
              element={<StorageShareFacility configure />}
            />
            <Route
              path="/applications/facility-apps/storage-share"
              element={<div data-testid="storage-overview" />}
            />
          </Routes>
        </ToastProvider>
      </ErrorDialogHost>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useSessionStore.setState({ permissions: ['facilities.manage'] });
  mocks.storage.get.mockResolvedValue({ ...savedConfig });
  mocks.storage.status.mockResolvedValue({ servers: [], partitions: [] });
  mocks.storage.save.mockImplementation(async (input: { servers: Array<{ serverId: string; root: string }>; version: number }) => ({
    ...savedConfig,
    servers: input.servers,
    version: input.version + 1,
  }));
  mocks.servers.list.mockResolvedValue([{ id: 'srv-1', name: 'edge-sgp-01', host: '10.0.0.1', reachable: true }]);
});

describe('StorageShareFacility configuration (FAC F-07)', () => {
  it('disables save while clean or invalid, keeps the draft across refresh, and returns to details after saving', async () => {
    const user = userEvent.setup();
    renderPage();

    const save = await screen.findByRole('button', { name: translate('applicationsPage.storageShareSave') });
    // Initial clean + empty configuration: nothing to save.
    expect(save).toBeDisabled();

    await user.click(screen.getByRole('button', { name: translate('applicationsPage.storageShareAddServer') }));
    expect(save).toBeDisabled();
    expect(await screen.findByText(translate('facilitiesPage.storage.validation.serverRequired'))).toBeInTheDocument();

    const server = screen.getByLabelText(/^Storage server/);
    await user.selectOptions(server, 'srv-1');
    const root = screen.getByLabelText(/^Root directory/);
    await user.type(root, '/srv/share');
    expect(save).toBeEnabled();

    // A header refresh keeps the unsaved draft.
    await user.click(screen.getByRole('button', { name: translate('facilitiesPage.common.refresh') }));
    await waitFor(() => expect(mocks.storage.get).toHaveBeenCalledTimes(2));
    expect(root).toHaveValue('/srv/share');
    expect(save).toBeEnabled();

    await user.click(save);
    await waitFor(() => expect(mocks.storage.save).toHaveBeenCalledWith({
      servers: [{ serverId: 'srv-1', root: '/srv/share' }],
      version: 1,
    }));
    // UI-STO-004: saving clears dirty and navigates back to the storage-share detail.
    expect(await screen.findByTestId('storage-overview')).toBeInTheDocument();
  });

  it('asks before leaving a dirty draft via the tabs (UI-STO-005)', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByRole('button', { name: translate('applicationsPage.storageShareAddServer') });
    await user.click(screen.getByRole('button', { name: translate('applicationsPage.storageShareAddServer') }));
    await user.click(screen.getByRole('tab', { name: translate('facilitiesPage.tabs.overview') }));
    expect(await screen.findByRole('dialog', { name: translate('facilitiesPage.unsaved.title') })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: translate('facilitiesPage.unsaved.keepEditing') }));
    expect(screen.queryByTestId('storage-overview')).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: translate('facilitiesPage.tabs.overview') }));
    await user.click(await screen.findByRole('button', { name: translate('facilitiesPage.unsaved.discard') }));
    expect(await screen.findByTestId('storage-overview')).toBeInTheDocument();
  });
});
