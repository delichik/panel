// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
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

function renderPage(entry = '/registries') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ErrorDialogHost>
        <ToastProvider>
          <RegistriesPage />
        </ToastProvider>
      </ErrorDialogHost>
    </MemoryRouter>,
  );
}

const registries = listMockImageRegistries();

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
});
