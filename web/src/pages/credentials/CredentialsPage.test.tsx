// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import { ApiError } from '@/api/client';
import { useSessionStore } from '@/stores/session';
import type { CredentialDto } from '@/types/credentials';
import CredentialsPage from './CredentialsPage';

const mocks = vi.hoisted(() => ({
  credentials: { listPage: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), secret: vi.fn() },
  servers: { list: vi.fn(), test: vi.fn() },
  registries: { list: vi.fn() },
}));

vi.mock('@/api/credentials', () => ({ credentialsApi: mocks.credentials }));
vi.mock('@/api/servers', () => ({ serversApi: mocks.servers }));
vi.mock('@/api/registries', () => ({ registriesApi: mocks.registries }));

const credA: CredentialDto = {
  id: 'cred-a',
  name: 'Alpha key',
  type: 'private_key',
  username: 'root',
  usages: ['ssh'],
  updatedAt: '2026-01-01T00:00:00Z',
};
const credB: CredentialDto = {
  id: 'cred-b',
  name: 'Beta token',
  type: 'password',
  username: 'ops',
  usages: ['image_registry'],
  updatedAt: '2026-01-01T00:00:00Z',
};

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function NavControls() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => navigate('/credentials?search=beta')}>Go beta</button>
      <button type="button" onClick={() => navigate(-1)}>Go back</button>
    </>
  );
}

function renderPage(initialEntry = '/credentials') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <ToastProvider>
        <ErrorDialogHost>
          <CredentialsPage />
          <LocationProbe />
          <NavControls />
        </ErrorDialogHost>
      </ToastProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useSessionStore.setState({ ready: true, permissions: ['credentials.manage', 'servers.view', 'secrets.read'] });
  mocks.credentials.listPage.mockResolvedValue({ items: [credA, credB], total: 2, page: 1, pageSize: 50 });
  mocks.credentials.get.mockResolvedValue({ ...credA, keySummary: { algorithm: 'ed25519', bits: 256, fingerprint: 'SHA256:abc', comment: 'root@laptop' } });
  mocks.servers.list.mockResolvedValue([]);
  mocks.registries.list.mockResolvedValue([]);
});

describe('CredentialsPage – URL state and form behaviour', () => {
  it('keeps the create button enabled and shows field and summary errors after submit', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Add credential' }));
    const dialog = await screen.findByRole('dialog');
    const create = within(dialog).getByRole('button', { name: 'Create' });
    expect(create).toBeEnabled();
    await user.click(create);
    await waitFor(() => expect(screen.getAllByText('Credential name is required.').length).toBeGreaterThan(0));
    expect(screen.getAllByText('Username is required.').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Password is required.').length).toBeGreaterThan(0);
    expect(within(dialog).getByText('Fix the highlighted fields before saving.')).toBeInTheDocument();
    expect(document.activeElement).toBe(document.getElementById('credential-form-name'));
    expect(mocks.credentials.create).not.toHaveBeenCalled();
  });

  it('asks before discarding an edited credential and keeps the draft when editing continues', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Add credential' }));
    const dialog = await screen.findByRole('dialog');
    const nameInput = document.getElementById('credential-form-name') as HTMLInputElement;
    await user.type(nameInput, 'Draft credential');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument();
    expect(document.querySelectorAll('dialog[open]')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(document.querySelectorAll('dialog[open]')).toHaveLength(1));
    expect(document.getElementById('credential-form-name')).toHaveValue('Draft credential');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await user.click(await screen.findByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(document.querySelectorAll('dialog[open]')).toHaveLength(0));
  });

  it('loads a deep-linked credential by id even when it is filtered out of the list', async () => {
    mocks.credentials.listPage.mockResolvedValue({ items: [credA], total: 1, page: 1, pageSize: 50 });
    mocks.credentials.get.mockResolvedValue({
      id: 'cred-remote',
      name: 'Remote key',
      type: 'private_key',
      username: 'deploy',
      usages: ['ssh'],
      keySummary: { algorithm: 'ed25519', bits: 256, fingerprint: 'SHA256:remote' },
    });
    renderPage('/credentials?credential=cred-remote&search=Ops');
    await waitFor(() => expect(mocks.credentials.listPage).toHaveBeenCalledWith({ page: 1, pageSize: 50, q: 'Ops' }));
    expect(await screen.findByText('SHA256:remote')).toBeInTheDocument();
    expect(screen.getByTestId('location').textContent).toContain('credential=cred-remote');
    expect(mocks.credentials.get).toHaveBeenCalledWith('cred-remote');
  });

  it('clears the credential query only when the detail request returns 404', async () => {
    mocks.credentials.get.mockRejectedValue(new ApiError('Not found', 404, 'not_found'));
    renderPage('/credentials?credential=cred-missing');
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/credentials'));
  });

  it('restores page and search from the URL on back/forward navigation', async () => {
    const user = userEvent.setup();
    mocks.credentials.listPage.mockResolvedValue({ items: [credA], total: 60, page: 2, pageSize: 50 });
    renderPage('/credentials?search=alpha&page=2');
    await waitFor(() => expect(mocks.credentials.listPage).toHaveBeenCalledWith({ page: 2, pageSize: 50, q: 'alpha' }));
    expect(screen.getByRole('searchbox')).toHaveValue('alpha');

    await user.click(screen.getByRole('button', { name: 'Go beta' }));
    await waitFor(() => expect(mocks.credentials.listPage).toHaveBeenCalledWith({ page: 1, pageSize: 50, q: 'beta' }));
    expect(screen.getByRole('searchbox')).toHaveValue('beta');

    await user.click(screen.getByRole('button', { name: 'Go back' }));
    await waitFor(() => expect(mocks.credentials.listPage).toHaveBeenLastCalledWith({ page: 2, pageSize: 50, q: 'alpha' }));
    expect(screen.getByRole('searchbox')).toHaveValue('alpha');
  });

  it('normalizes an illegal page query to the first page', async () => {
    renderPage('/credentials?page=abc');
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/credentials'));
    expect(mocks.credentials.listPage).toHaveBeenCalledWith({ page: 1, pageSize: 50, q: undefined });
  });

  it('keeps a single test entry and explains why an unreferenced credential cannot be tested', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Alpha key');
    for (const button of screen.getAllByRole('button', { name: 'Test' })) {
      expect(button).toBeDisabled();
    }
    expect(
      screen.getAllByTitle('This credential is not referenced by any server, so it cannot be tested.').length,
    ).toBeGreaterThan(0);
    await user.click(screen.getAllByRole('button', { name: 'More actions' })[0]!);
    expect(screen.queryByRole('menuitem', { name: 'Test' })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toBeInTheDocument();
  });
});
