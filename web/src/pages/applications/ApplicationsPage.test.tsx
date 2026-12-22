// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import { translate } from '@/i18n';
import { appRuntime, listAppFiles, mockApplications, mockApplicationSummaries, mockFacility, mockStorageShare } from '@/mocks/applications';
import { useSessionStore } from '@/stores/session';
import ApplicationsPage from './ApplicationsPage';

const mocks = vi.hoisted(() => ({
  applications: {
    list: vi.fn(),
    get: vi.fn(),
    templateCatalog: vi.fn(),
    listFiles: vi.fn(),
    downloadFile: vi.fn(),
    delete: vi.fn(),
    updateImage: vi.fn(),
    deploy: vi.fn(),
    stop: vi.fn(),
    runtime: vi.fn(),
    logs: vi.fn(),
    downloadPersistentData: vi.fn(),
    restorePersistentData: vi.fn(),
    beginEditSession: vi.fn(),
    patchEditSession: vi.fn(),
    previewEditSession: vi.fn(),
    commitEditSession: vi.fn(),
    discardEditSession: vi.fn(),
    getEditSessionFile: vi.fn(),
    putEditSessionFile: vi.fn(),
    uploadEditSessionFile: vi.fn(),
    uploadEditSessionArchive: vi.fn(),
    downloadEditSessionFile: vi.fn(),
    deleteEditSessionFile: vi.fn(),
    listContainerFiles: vi.fn(),
    previewContainerFile: vi.fn(),
    downloadContainerFile: vi.fn(),
  },
  servers: { list: vi.fn() },
  facility: { getConfig: vi.fn() },
  storage: { get: vi.fn() },
  saveBlobDownload: vi.fn(),
}));

vi.mock('@/api/applications', () => ({ applicationsApi: mocks.applications }));
vi.mock('@/api/servers', () => ({ serversApi: mocks.servers }));
vi.mock('@/api/facilityApps', () => ({ reverseProxyFacilityApi: mocks.facility, storageShareFacilityApi: mocks.storage }));
vi.mock('@/api/download', () => ({ saveBlobDownload: mocks.saveBlobDownload }));

const app = mockApplications.find((item) => item.id === 'app-storefront')!;

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function renderPage(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <ErrorDialogHost>
        <ToastProvider>
          <ApplicationsPage />
          <LocationProbe />
        </ToastProvider>
      </ErrorDialogHost>
    </MemoryRouter>,
  );
}

function mockListAndDetail() {
  mocks.applications.list.mockResolvedValue({ items: mockApplicationSummaries().slice(0, 3), total: 3 });
  mocks.applications.get.mockResolvedValue(app);
  mocks.applications.runtime.mockResolvedValue(appRuntime('app-storefront'));
  mocks.applications.listFiles.mockResolvedValue(listAppFiles('app-storefront') ?? []);
  mocks.applications.templateCatalog.mockRejectedValue(new Error('catalog unavailable'));
  mocks.applications.downloadFile.mockResolvedValue({ blob: new Blob(['x']), filename: 'x' });
  mocks.applications.delete.mockResolvedValue({});
  mocks.applications.stop.mockResolvedValue({ operationId: 'op-stop-1' });
  mocks.applications.deploy.mockResolvedValue({ operationId: 'op-deploy-1' });
  mocks.applications.updateImage.mockResolvedValue({ operationId: 'op-image-1' });
  mocks.applications.downloadPersistentData.mockResolvedValue({ blob: new Blob(['x']), filename: 'data.zip' });
  mocks.applications.restorePersistentData.mockResolvedValue({ operationId: 'op-restore-1' });
  mocks.applications.beginEditSession.mockResolvedValue({
    id: 'sess-1',
    applicationId: app.id,
    revision: 1,
    draft: {},
    files: [],
  });
  mocks.servers.list.mockResolvedValue([]);
  mocks.facility.getConfig.mockResolvedValue(mockFacility);
  mocks.storage.get.mockResolvedValue(mockStorageShare);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockListAndDetail();
  useSessionStore.setState({ permissions: ['applications.view', 'applications.edit', 'applications.deploy'] });
});

describe('ApplicationsPage', () => {
  it('lists applications and keeps list filters in the URL when opening a detail', async () => {
    const user = userEvent.setup();
    renderPage('/applications/apps');

    const rowButton = await screen.findByRole('button', { name: app.name });
    expect(rowButton).toBeTruthy();
    expect(mocks.applications.list).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 10 }),
      expect.anything(),
    );

    const search = screen.getByRole('searchbox', { name: translate('applicationsPage.searchPlaceholder') });
    await user.type(search, 'store');

    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toContain('search=store');
    });
    await waitFor(() => {
      expect(mocks.applications.list).toHaveBeenCalledWith(
        expect.objectContaining({ q: 'store' }),
        expect.anything(),
      );
    });

    await user.click(screen.getByRole('button', { name: app.name }));
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/applications/apps/app-storefront?search=store');
    });
    const detailDialog = await screen.findByRole('dialog', { name: new RegExp(app.name) });
    expect(await within(detailDialog).findByText('edge-sgp-01')).toBeTruthy();

    await user.click(within(detailDialog).getByRole('button', { name: translate('common.close') }));
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/applications/apps?search=store');
    });
  });

  it('requires confirmation before stopping an application and reports the accepted request', async () => {
    const user = userEvent.setup();
    renderPage('/applications/apps/app-storefront');

    const detailDialog = await screen.findByRole('dialog', { name: new RegExp(app.name) });
    expect(await within(detailDialog).findByText('edge-sgp-01')).toBeTruthy();
    await user.click(within(detailDialog).getByRole('button', { name: translate('applicationsPage.disable') }));

    const dialog = await screen.findByRole('dialog', { name: translate('applicationsPage.disable') });
    expect(mocks.applications.stop).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: translate('applicationsPage.disable') }));

    await waitFor(() => {
      expect(mocks.applications.stop).toHaveBeenCalledWith('app-storefront');
    });
  });

  it('hides edit, deploy and delete actions without the matching permissions', async () => {
    useSessionStore.setState({ permissions: ['applications.view'] });
    renderPage('/applications/apps/app-storefront');

    expect(await screen.findByText('edge-sgp-01')).toBeTruthy();
    expect(screen.queryByRole('button', { name: translate('v3.common.edit') })).toBeNull();
    expect(screen.queryByRole('button', { name: translate('applicationsPage.disable') })).toBeNull();
    expect(screen.queryByRole('button', { name: translate('applicationsPage.sync') })).toBeNull();
    expect(screen.queryByRole('button', { name: translate('v3.common.delete') })).toBeNull();
    // Read-only visitors can still inspect logs and records.
    expect(screen.getByRole('button', { name: translate('applicationsPage.logs') })).toBeTruthy();
    expect(screen.getByRole('button', { name: translate('appsUi.detail.records') })).toBeTruthy();
  });

  it('opens the create editor and accepts typing into the application name', async () => {
    const user = userEvent.setup();
    renderPage('/applications/apps/create');

    expect(await screen.findByRole('heading', { name: translate('applicationsPage.createApplication') })).toBeTruthy();
    const nameInput = await screen.findByLabelText(/Application name/);
    await user.type(nameInput, 'new-app');
    expect((nameInput as HTMLInputElement).value).toBe('new-app');
  });

  it('loads the existing application into the edit route', async () => {
    renderPage('/applications/apps/app-storefront/edit');

    expect(await screen.findByRole('heading', { name: translate('applicationsPage.applicationEditor') })).toBeTruthy();
    expect(await screen.findByDisplayValue('storefront')).toBeTruthy();
    expect(mocks.applications.get).toHaveBeenCalledWith('app-storefront');
  });

  it('returns to the application list when cancelling an edit started from the list menu', async () => {
    const user = userEvent.setup();
    renderPage('/applications/apps');

    const moreButton = await screen.findByRole('button', { name: `${translate('ui.moreActions')} storefront` });
    await user.click(moreButton);
    await user.click(await screen.findByRole('menuitem', { name: translate('v3.common.edit') }));

    expect(await screen.findByRole('heading', { name: translate('applicationsPage.applicationEditor') })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: translate('common.close') }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByRole('heading', { name: translate('applicationsPage.applications') })).toBeTruthy();
  });
});
