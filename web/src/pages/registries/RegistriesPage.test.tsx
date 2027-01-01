// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import { translate } from '@/i18n';
import { listMockImageRegistries } from '@/mocks/registries';
import { useSessionStore } from '@/stores/session';
import RegistriesPage from './RegistriesPage';

const mocks = vi.hoisted(() => ({
  registries: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    test: vi.fn(),
  },
  credentials: { list: vi.fn() },
}));

vi.mock('@/api/registries', () => ({ registriesApi: mocks.registries }));
vi.mock('@/api/credentials', () => ({ credentialsApi: mocks.credentials }));

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function renderPage(entry = '/registries') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ErrorDialogHost>
        <ToastProvider>
          <RegistriesPage />
          <LocationProbe />
        </ToastProvider>
      </ErrorDialogHost>
    </MemoryRouter>,
  );
}

const registries = listMockImageRegistries();

/** Native `<dialog>` fires a cancelable `cancel` event when Esc is pressed. */
function pressEscape(dialog: Element) {
  const event = new Event('cancel', { bubbles: false, cancelable: true });
  fireEvent(dialog, event);
  return event;
}

beforeEach(() => {
  vi.clearAllMocks();
  useSessionStore.setState({ permissions: ['registries.view', 'registries.manage'] });
  mocks.registries.list.mockResolvedValue(registries);
  mocks.credentials.list.mockResolvedValue([]);
});

describe('RegistriesPage', () => {
  it('lists registries from the API', async () => {
    renderPage();

    expect(await screen.findByText(registries[0].name)).toBeTruthy();
    for (const registry of registries) {
      expect(screen.getByText(registry.name)).toBeTruthy();
    }
    expect(mocks.credentials.list).toHaveBeenCalledWith({ usage: 'image_registry' });
  });

  it('filters the list from the URL query and keeps the query when clearing', async () => {
    const user = userEvent.setup();
    const target = registries.find((item) => item.prefix) ?? registries[0];
    renderPage(`/registries?q=${encodeURIComponent(target.prefix)}`);

    expect(await screen.findByText(target.name)).toBeTruthy();
    expect(screen.queryByText(registries.find((item) => item.id !== target.id)?.name ?? '')).toBeNull();

    const clear = screen.getByRole('button', { name: new RegExp(translate('registriesPage.clearSearch'), 'i') });
    await user.click(clear);
    await waitFor(() => {
      expect(screen.getByText(registries[0].name)).toBeTruthy();
    });
  });

  it('hides management actions without permission and shows a permission state', async () => {
    useSessionStore.setState({ permissions: ['registries.view'] });
    renderPage();
    expect(await screen.findByText(registries[0].name)).toBeTruthy();
    expect(screen.queryByRole('button', { name: translate('registriesPage.add') })).toBeNull();
    expect(screen.getByText(translate('registriesPage.readOnlyTitle'))).toBeTruthy();

    useSessionStore.setState({ permissions: [] });
    renderPage();
    expect((await screen.findAllByText(translate('registriesPage.permissionDeniedTitle'))).length).toBeGreaterThan(0);
  });

  it('opens the create drawer and blocks an empty submit with inline validation', async () => {
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText(registries[0].name)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: translate('registriesPage.add') }));
    expect(await screen.findByText(translate('registriesPage.createTitle'))).toBeTruthy();

    await user.click(screen.getByRole('button', { name: translate('common.save') }));
    await waitFor(() => {
      expect(document.querySelectorAll('[aria-invalid="true"]').length).toBeGreaterThan(0);
    });
    expect(mocks.registries.create).not.toHaveBeenCalled();
  });

  it('creates a registry from valid input', async () => {
    const user = userEvent.setup();
    const created = { ...registries[0], id: 'reg-new', name: 'team-mirror', prefix: 'team-mirror', isDefault: false };
    mocks.registries.create.mockResolvedValue(created);
    renderPage();
    expect(await screen.findByText(registries[0].name)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: translate('registriesPage.add') }));
    const nameInput = (await waitFor(() => {
      const element = document.getElementById('registry-name');
      if (!element) throw new Error('registry name input not mounted');
      return element;
    })) as HTMLInputElement;
    await user.type(nameInput, 'team-mirror');
    const prefixInput = document.getElementById('registry-prefix') as HTMLInputElement;
    await user.type(prefixInput, 'mirror.example.com/team');
    await user.click(screen.getByRole('button', { name: translate('common.save') }));

    await waitFor(() => {
      expect(mocks.registries.create).toHaveBeenCalledTimes(1);
    });
    const payload = mocks.registries.create.mock.calls[0][0];
    expect(payload.name).toBe('team-mirror');
    expect(payload.prefix).toBe('mirror.example.com/team');
  });

  it('opens a read-only detail drawer from the name and writes ?selected= to the URL', async () => {
    const user = userEvent.setup();
    const target = registries.find((item) => !item.isDefault) ?? registries[0];
    renderPage('/registries');

    await user.click(await screen.findByRole('button', { name: target.name }));
    const drawer = await screen.findByRole('dialog', { name: target.name });
    expect(within(drawer).getByText(target.prefix)).toBeTruthy();
    expect(screen.getByTestId('location').textContent).toBe(`/registries?selected=${target.id}`);
    expect(within(drawer).getByRole('button', { name: translate('common.edit') })).toBeTruthy();
  });

  it('restores the detail drawer from ?selected= and clears it when Esc closes the drawer', async () => {
    const target = registries[0];
    renderPage(`/registries?selected=${encodeURIComponent(target.id)}`);

    const drawer = await screen.findByRole('dialog', { name: target.name });
    expect(within(drawer).getByText(target.prefix)).toBeTruthy();

    pressEscape(drawer);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: target.name })).toBeNull());
    expect(screen.getByTestId('location').textContent).toBe('/registries');
  });

  it('lets an edit start from the detail drawer', async () => {
    const user = userEvent.setup();
    const target = registries.find((item) => !item.isDefault) ?? registries[0];
    renderPage(`/registries?selected=${encodeURIComponent(target.id)}`);

    const drawer = await screen.findByRole('dialog', { name: target.name });
    await user.click(within(drawer).getByRole('button', { name: translate('common.edit') }));
    expect(await screen.findByText(translate('registriesPage.editTitle'))).toBeTruthy();
    expect((document.getElementById('registry-name') as HTMLInputElement).value).toBe(target.name);
  });

  it('lets a read-only viewer open the detail drawer without edit actions', async () => {
    const user = userEvent.setup();
    useSessionStore.setState({ permissions: ['registries.view'] });
    const target = registries[0];
    renderPage('/registries');

    await user.click(await screen.findByRole('button', { name: target.name }));
    const drawer = await screen.findByRole('dialog', { name: target.name });
    expect(within(drawer).getByText(target.prefix)).toBeTruthy();
    expect(within(drawer).queryByRole('button', { name: translate('common.edit') })).toBeNull();
  });

  it('keeps the dirty form and draft when Esc dismisses the form or the discard confirm', async () => {
    const user = userEvent.setup();
    const target = registries.find((item) => !item.isDefault) ?? registries[0];
    renderPage('/registries');

    const row = (await screen.findByRole('button', { name: target.name })).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: translate('common.edit') }));
    const nameInput = document.getElementById('registry-name') as HTMLInputElement;
    await user.clear(nameInput);
    await user.type(nameInput, 'GHCR Changed');

    const formDialog = document.querySelector('dialog.reg-form-dialog') as HTMLElement;
    expect(formDialog).toHaveAttribute('open');
    pressEscape(formDialog);

    const confirm = document.querySelector('dialog.ui-confirm-dialog') as HTMLElement;
    await waitFor(() => expect(confirm).toHaveAttribute('open'));
    expect(formDialog).toHaveAttribute('open');
    expect((document.getElementById('registry-name') as HTMLInputElement).value).toBe('GHCR Changed');

    pressEscape(confirm);
    await waitFor(() => expect(confirm).not.toHaveAttribute('open'));
    expect(formDialog).toHaveAttribute('open');
    expect((document.getElementById('registry-name') as HTMLInputElement).value).toBe('GHCR Changed');
  });

  it('reports a failed save only through the global error dialog', async () => {
    const user = userEvent.setup();
    const target = registries.find((item) => !item.isDefault) ?? registries[0];
    mocks.registries.update.mockRejectedValueOnce({ status: 500, message: 'Server exploded' });
    renderPage('/registries');

    const row = (await screen.findByRole('button', { name: target.name })).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: translate('common.edit') }));
    await user.click(await screen.findByRole('button', { name: translate('common.save') }));

    const errorDialog = await screen.findByRole('dialog', { name: translate('registriesPage.saveErrorTitle') });
    expect(within(errorDialog).getByText('Server exploded')).toBeTruthy();
    expect(document.querySelector('dialog.reg-form-dialog .ui-infobar')).toBeNull();
  });

  it('uses one error channel for delete failures and keeps the server reason', async () => {
    const user = userEvent.setup();
    const target = registries.find((item) => !item.isDefault) ?? registries[0];
    mocks.registries.remove.mockRejectedValueOnce({ status: 409, message: 'Referenced by application checkout' });
    renderPage('/registries');

    const row = (await screen.findByRole('button', { name: target.name })).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: `${translate('ui.moreActions')} ${target.name}` }));
    await user.click(await screen.findByRole('menuitem', { name: translate('common.delete') }));
    const confirm = await screen.findByRole('dialog', { name: translate('registriesPage.deleteTitle') });
    await user.click(within(confirm).getByRole('button', { name: translate('common.delete') }));

    const errorDialog = await screen.findByRole('dialog', { name: translate('common.deleteFailed') });
    expect(within(errorDialog).getByText('Referenced by application checkout')).toBeTruthy();
    expect(confirm.querySelector('.ui-infobar')).toBeNull();
  });

  it('maps the default-registry conflict to the built-in delete hint', async () => {
    const user = userEvent.setup();
    const target = registries.find((item) => !item.isDefault) ?? registries[0];
    mocks.registries.remove.mockRejectedValueOnce({
      status: 409,
      code: 'image_registry_default_immutable',
      message: 'Default Docker Hub registry cannot be deleted',
    });
    renderPage('/registries');

    const row = (await screen.findByRole('button', { name: target.name })).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: `${translate('ui.moreActions')} ${target.name}` }));
    await user.click(await screen.findByRole('menuitem', { name: translate('common.delete') }));
    const confirm = await screen.findByRole('dialog', { name: translate('registriesPage.deleteTitle') });
    await user.click(within(confirm).getByRole('button', { name: translate('common.delete') }));

    const errorDialog = await screen.findByRole('dialog', { name: translate('common.deleteFailed') });
    expect(within(errorDialog).getByText(translate('registriesPage.deleteDefaultHint'))).toBeTruthy();
  });
});
