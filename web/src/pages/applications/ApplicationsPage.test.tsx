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
    await user.click(within(detailDialog).getByRole('button', { name: `${translate('ui.moreActions')} ${app.name}` }));
    await user.click(await screen.findByRole('menuitem', { name: translate('applicationsPage.disable') }));

    const dialog = await screen.findByRole('dialog', { name: translate('applicationsPage.disable') });
    expect(mocks.applications.stop).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: translate('applicationsPage.disable') }));

    await waitFor(() => {
      expect(mocks.applications.stop).toHaveBeenCalledWith('app-storefront');
    });
  });

  it('keeps sync as the only primary action and folds lifecycle actions into the more menu', async () => {
    const user = userEvent.setup();
    renderPage('/applications/apps/app-storefront');

    const detailDialog = await screen.findByRole('dialog', { name: new RegExp(app.name) });
    await within(detailDialog).findByText('edge-sgp-01');

    const sync = within(detailDialog).getByRole('button', { name: translate('applicationsPage.sync') });
    expect(sync.className).toContain('ui-btn--primary');
    for (const name of [
      translate('v3.common.refresh'),
      translate('applicationsPage.logs'),
      translate('appsUi.detail.records'),
      translate('v3.common.edit'),
    ]) {
      const button = within(detailDialog).getByRole('button', { name });
      expect(button.className).toContain('ui-btn--secondary');
    }
    expect(within(detailDialog).queryByRole('button', { name: translate('applicationsPage.disable') })).toBeNull();
    expect(within(detailDialog).queryByRole('button', { name: translate('applicationsPage.updateImage') })).toBeNull();
    expect(within(detailDialog).queryByRole('button', { name: translate('v3.common.delete') })).toBeNull();

    await user.click(within(detailDialog).getByRole('button', { name: `${translate('ui.moreActions')} ${app.name}` }));
    expect(await screen.findByRole('menuitem', { name: translate('applicationsPage.disable') })).toBeEnabled();
    expect(screen.getByRole('menuitem', { name: translate('applicationsPage.updateImage') })).toBeEnabled();
    const deleteItem = screen.getByRole('menuitem', { name: translate('v3.common.delete') });
    expect(deleteItem.className).toContain('ui-menu__item--danger');
  });

  it('runs update image from the more menu and keeps the trigger busy until it settles', async () => {
    const user = userEvent.setup();
    let resolveUpdate: (value: unknown) => void = () => {};
    mocks.applications.updateImage.mockImplementationOnce(() => new Promise((resolve) => { resolveUpdate = resolve; }));
    renderPage('/applications/apps/app-storefront');

    const detailDialog = await screen.findByRole('dialog', { name: new RegExp(app.name) });
    const triggerName = `${translate('ui.moreActions')} ${app.name}`;
    await user.click(await within(detailDialog).findByRole('button', { name: triggerName }));
    await user.click(await screen.findByRole('menuitem', { name: translate('applicationsPage.updateImage') }));

    await waitFor(() => {
      expect(mocks.applications.updateImage).toHaveBeenCalledWith('app-storefront');
    });
    await waitFor(() => {
      expect(within(detailDialog).getByRole('button', { name: triggerName })).toBeDisabled();
    });
    resolveUpdate({ operationId: 'op-image-1' });
    await waitFor(() => {
      expect(within(detailDialog).getByRole('button', { name: triggerName })).toBeEnabled();
    });
  });

  it('opens the delete confirmation from the detail more menu', async () => {
    const user = userEvent.setup();
    renderPage('/applications/apps/app-storefront');

    const detailDialog = await screen.findByRole('dialog', { name: new RegExp(app.name) });
    await user.click(await within(detailDialog).findByRole('button', { name: `${translate('ui.moreActions')} ${app.name}` }));
    await user.click(await screen.findByRole('menuitem', { name: translate('v3.common.delete') }));

    expect(await screen.findByRole('dialog', { name: translate('appsUi.delete.persistentTitle') })).toBeTruthy();
    expect(mocks.applications.delete).not.toHaveBeenCalled();
  });

  it('disables disable and update image items for an already disabled application', async () => {
    const user = userEvent.setup();
    const disabledApp = mockApplications.find((item) => item.id === 'app-disabled')!;
    mocks.applications.get.mockResolvedValue(disabledApp);
    mocks.applications.runtime.mockResolvedValue(appRuntime('app-disabled'));
    renderPage('/applications/apps/app-disabled');

    const detailDialog = await screen.findByRole('dialog', { name: new RegExp(disabledApp.name) });
    await user.click(await within(detailDialog).findByRole('button', { name: `${translate('ui.moreActions')} ${disabledApp.name}` }));
    expect(await screen.findByRole('menuitem', { name: translate('applicationsPage.disable') })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: translate('applicationsPage.updateImage') })).toBeDisabled();
  });

  it('hides edit, deploy and delete actions without the matching permissions', async () => {
    useSessionStore.setState({ permissions: ['applications.view'] });
    renderPage('/applications/apps/app-storefront');

    expect(await screen.findByText('edge-sgp-01')).toBeTruthy();
    const detailDialog = await screen.findByRole('dialog', { name: new RegExp(app.name) });
    expect(within(detailDialog).queryByRole('button', { name: translate('v3.common.edit') })).toBeNull();
    expect(within(detailDialog).queryByRole('button', { name: translate('applicationsPage.disable') })).toBeNull();
    expect(within(detailDialog).queryByRole('button', { name: translate('applicationsPage.sync') })).toBeNull();
    expect(within(detailDialog).queryByRole('button', { name: translate('v3.common.delete') })).toBeNull();
    expect(within(detailDialog).queryByRole('button', { name: `${translate('ui.moreActions')} ${app.name}` })).toBeNull();
    // Read-only visitors can still inspect logs and records.
    expect(within(detailDialog).getByRole('button', { name: translate('applicationsPage.logs') })).toBeTruthy();
    expect(within(detailDialog).getByRole('button', { name: translate('appsUi.detail.records') })).toBeTruthy();
  });

  it('exposes only deploy lifecycle items in the more menu with deploy permission', async () => {
    const user = userEvent.setup();
    useSessionStore.setState({ permissions: ['applications.view', 'applications.deploy'] });
    renderPage('/applications/apps/app-storefront');

    const detailDialog = await screen.findByRole('dialog', { name: new RegExp(app.name) });
    await user.click(await within(detailDialog).findByRole('button', { name: `${translate('ui.moreActions')} ${app.name}` }));
    expect(await screen.findByRole('menuitem', { name: translate('applicationsPage.disable') })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: translate('applicationsPage.updateImage') })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: translate('v3.common.delete') })).toBeNull();
    expect(within(detailDialog).queryByRole('button', { name: translate('v3.common.edit') })).toBeNull();
  });

  it('exposes only delete in the more menu with edit permission', async () => {
    const user = userEvent.setup();
    useSessionStore.setState({ permissions: ['applications.view', 'applications.edit'] });
    renderPage('/applications/apps/app-storefront');

    const detailDialog = await screen.findByRole('dialog', { name: new RegExp(app.name) });
    await user.click(await within(detailDialog).findByRole('button', { name: `${translate('ui.moreActions')} ${app.name}` }));
    const deleteItem = await screen.findByRole('menuitem', { name: translate('v3.common.delete') });
    expect(deleteItem.className).toContain('ui-menu__item--danger');
    expect(screen.queryByRole('menuitem', { name: translate('applicationsPage.disable') })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: translate('applicationsPage.updateImage') })).toBeNull();
    expect(within(detailDialog).getByRole('button', { name: translate('v3.common.edit') })).toBeTruthy();
    expect(within(detailDialog).queryByRole('button', { name: translate('applicationsPage.sync') })).toBeNull();
  });

  it('localizes runtime statuses and keeps the raw runtime error behind a disclosure', async () => {
    renderPage('/applications/apps/app-storefront');

    const detailDialog = await screen.findByRole('dialog', { name: new RegExp(app.name) });
    expect(await within(detailDialog).findByText(translate('appsUi.status.partiallyDeployed'))).toBeTruthy();
    expect(within(detailDialog).queryByText('partially_deployed')).toBeNull();
    expect(within(detailDialog).getByText(translate('appsUi.error.healthCheckTimedOut'))).toBeTruthy();
    expect(within(detailDialog).getByText('health check timed out')).toBeTruthy();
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

  it('keeps edit and sync inline on each application row', async () => {
    const user = userEvent.setup();
    renderPage('/applications/apps');

    const row = (await screen.findByRole('button', { name: app.name })).closest('tr')!;
    expect(within(row).getByRole('button', { name: translate('v3.common.details') })).toBeTruthy();
    expect(within(row).getByRole('button', { name: translate('v3.common.edit') })).toBeTruthy();
    expect(within(row).getByRole('button', { name: translate('applicationsPage.sync') })).toBeTruthy();

    await user.click(within(row).getByRole('button', { name: `${translate('ui.moreActions')} ${app.name}` }));
    expect(await screen.findByRole('menuitem', { name: translate('applicationsPage.disable') })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: translate('applicationsPage.updateImage') })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: translate('applicationsPage.logs') })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: translate('v3.common.delete') })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: translate('v3.common.edit') })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: translate('applicationsPage.sync') })).toBeNull();
  });

  it('returns to the app list with the edited application selected when cancelling', async () => {
    const user = userEvent.setup();
    renderPage('/applications/apps?search=store');

    const row = (await screen.findByRole('button', { name: app.name })).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: translate('v3.common.edit') }));
    expect(await screen.findByRole('heading', { name: translate('applicationsPage.applicationEditor') })).toBeTruthy();

    const cancel = screen.getByRole('button', { name: translate('common.cancel') });
    expect(cancel.closest('.ui-dialog__footer')).not.toBeNull();
    await user.click(cancel);

    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/applications/apps?search=store&application=app-storefront');
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('heading', { name: translate('applicationsPage.applications') })).toBeTruthy();
  });

  it('returns to the app list with the application selected when cancelling a deep-linked edit', async () => {
    const user = userEvent.setup();
    renderPage('/applications/apps/app-storefront/edit?search=store');

    await screen.findByRole('heading', { name: translate('applicationsPage.applicationEditor') });
    await user.click(screen.getByRole('button', { name: translate('common.cancel') }));

    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/applications/apps?search=store&application=app-storefront');
    });
  });

  it('selects the saved application in the list after a successful edit save', async () => {
    const user = userEvent.setup();
    mocks.applications.patchEditSession.mockResolvedValue({ id: 'sess-1', applicationId: app.id, revision: 2, draft: {}, files: [] });
    mocks.applications.previewEditSession.mockResolvedValue({ sessionId: 'sess-1', revision: 2, diagnostics: [] });
    mocks.applications.commitEditSession.mockResolvedValue({ application: app, applyRequested: false });
    renderPage('/applications/apps/app-storefront/edit');

    await screen.findByRole('heading', { name: translate('applicationsPage.applicationEditor') });
    const save = screen.getByRole('button', { name: translate('applicationsPage.commit') });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);

    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/applications/apps?application=app-storefront');
    });
  });

  it('selects the newly created application in the list after saving', async () => {
    const user = userEvent.setup();
    const created = { ...app, id: 'app-new', name: 'new-app' };
    mocks.applications.beginEditSession.mockResolvedValue({ id: 'sess-new', applicationId: '', revision: 1, draft: {}, files: [] });
    mocks.applications.patchEditSession.mockResolvedValue({ id: 'sess-new', revision: 2, draft: {}, files: [] });
    mocks.applications.previewEditSession.mockResolvedValue({ sessionId: 'sess-new', revision: 2, diagnostics: [] });
    mocks.applications.commitEditSession.mockResolvedValue({ application: created, applyRequested: false });
    renderPage('/applications/apps/create');

    const nameInput = await screen.findByLabelText(/Application name/);
    await user.type(nameInput, 'new-app');
    await user.type(document.getElementById('apps-editor-image')!, 'ghcr.io/example/app:1.0');
    const save = screen.getByRole('button', { name: translate('applicationsPage.commit') });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);

    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/applications/apps?application=app-new');
    });
  });

  it('shows local validation inline and focuses the first invalid field without opening a dialog', async () => {
    const user = userEvent.setup();
    renderPage('/applications/apps/create');

    await screen.findByLabelText(/Application name/);
    await user.click(screen.getByRole('button', { name: translate('applicationsPage.commit') }));

    expect(await screen.findByText(translate('applicationsPage.validationName'))).toBeTruthy();
    expect(screen.getByText(translate('applicationsPage.validationImage'))).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: translate('applicationsPage.validationFoundDialog') })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById('apps-editor-name')));
  });

  it('places the editor cancel and save actions in the dialog footer', async () => {
    renderPage('/applications/apps/create');

    await screen.findByLabelText(/Application name/);
    expect(screen.getByRole('button', { name: translate('common.cancel') }).closest('.ui-dialog__footer')).not.toBeNull();
    expect(screen.getByRole('button', { name: translate('applicationsPage.commit') }).closest('.ui-dialog__footer')).not.toBeNull();
    expect(screen.getByText(translate('appsUi.editor.unchanged'))).toBeTruthy();
  });

  it('keeps a new workdir empty, uses example placeholders, and groups CPU with memory', async () => {
    renderPage('/applications/apps/create');

    const workdir = await screen.findByLabelText(new RegExp(translate('applicationsPage.workdir')));
    expect((workdir as HTMLInputElement).value).toBe('');
    expect(workdir.getAttribute('placeholder')).toBe(translate('appsUi.editor.workdirPlaceholder'));
    expect(workdir.closest('.apps-form-grid__full')).not.toBeNull();
    const image = document.getElementById('apps-editor-image')!;
    expect(image.getAttribute('placeholder')).toBe(translate('appsUi.editor.imagePlaceholder'));
    const cpu = document.getElementById('apps-editor-cpu')!;
    const memory = document.getElementById('apps-editor-memory')!;
    expect(cpu.compareDocumentPosition(memory) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the overview card only on the runtime tab', async () => {
    const user = userEvent.setup();
    renderPage('/applications/apps/app-storefront?tab=files');

    const detailDialog = await screen.findByRole('dialog', { name: new RegExp(app.name) });
    expect(await within(detailDialog).findByRole('tab', { name: new RegExp(translate('applicationsPage.runtime')) })).toBeTruthy();
    expect(within(detailDialog).queryByText(translate('appsUi.detail.overview'))).toBeNull();

    await user.click(within(detailDialog).getByRole('tab', { name: new RegExp(translate('applicationsPage.runtime')) }));
    expect(await within(detailDialog).findByText(translate('appsUi.detail.overview'))).toBeTruthy();
  });

  it('states the real restore target and does not tie restore file selection to the data node selector', async () => {
    const user = userEvent.setup();
    renderPage('/applications/apps/app-storefront?tab=data');

    const detailDialog = await screen.findByRole('dialog', { name: new RegExp(app.name) });
    await within(detailDialog).findByText(translate('applicationsPage.persistentDataNode'));
    expect(within(detailDialog).getByText(translate('appsUi.data.restoreHint'))).toBeTruthy();
    expect(await within(detailDialog).findByText(translate('appsUi.data.restoreTargetRuntimeUnknown'))).toBeTruthy();
    const choose = within(detailDialog).getByRole('button', { name: translate('appsUi.data.chooseFile') });
    expect(choose).toBeEnabled();
    const input = document.getElementById('apps-restore-file') as HTMLInputElement;
    expect(input.disabled).toBe(false);
    expect(input.className).toContain('sr-only');
    const clickSpy = vi.spyOn(input, 'click').mockImplementation(() => {});
    await user.click(choose);
    expect(clickSpy).toHaveBeenCalled();
    clickSpy.mockRestore();
  });

  it('folds secondary detail actions into More on narrow screens', async () => {
    const user = userEvent.setup();
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;
    try {
      renderPage('/applications/apps/app-storefront');
      const detailDialog = await screen.findByRole('dialog', { name: new RegExp(app.name) });
      await within(detailDialog).findByText('edge-sgp-01');

      expect(within(detailDialog).queryByRole('button', { name: translate('v3.common.refresh') })).toBeNull();
      expect(within(detailDialog).getByRole('button', { name: translate('applicationsPage.sync') })).toBeTruthy();
      await user.click(within(detailDialog).getByRole('button', { name: `${translate('ui.moreActions')} ${app.name}` }));
      expect(await screen.findByRole('menuitem', { name: translate('v3.common.refresh') })).toBeTruthy();
      expect(screen.getByRole('menuitem', { name: translate('applicationsPage.logs') })).toBeTruthy();
      expect(screen.getByRole('menuitem', { name: translate('appsUi.detail.records') })).toBeTruthy();
      expect(screen.getByRole('menuitem', { name: translate('v3.common.edit') })).toBeTruthy();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('names the primary runtime node when the runtime data makes it unambiguous', async () => {
    mocks.applications.runtime.mockResolvedValue(appRuntime('app-worker'));
    renderPage('/applications/apps/app-storefront?tab=data');

    const detailDialog = await screen.findByRole('dialog', { name: new RegExp(app.name) });
    expect(await within(detailDialog).findByText(translate('appsUi.data.restoreTargetRuntime', { node: 'worker-nrt-queue-a' }))).toBeTruthy();
  });
});
