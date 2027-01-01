// @vitest-environment jsdom
import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import type { CredentialDto } from '@/types/credentials';
import type { ServerDto } from '@/types/servers';
import { ServerFormDialog } from './ServerFormDialog';

const mocks = vi.hoisted(() => ({
  servers: { list: vi.fn(), get: vi.fn(), probe: vi.fn(), create: vi.fn(), update: vi.fn() },
  credentials: { create: vi.fn() },
}));

vi.mock('@/api/servers', () => ({ serversApi: mocks.servers }));
vi.mock('@/api/credentials', () => ({ credentialsApi: mocks.credentials }));

const sshCredential: CredentialDto = { id: 'cred-ssh', name: 'Root key', username: 'root', type: 'private_key', usages: ['ssh'] };
const registryCredential: CredentialDto = { id: 'cred-reg', name: 'Registry only', username: 'reguser', type: 'password', usages: ['image_registry'] };

function Harness({ editing, credentials }: { editing: ServerDto | null; credentials: CredentialDto[] }) {
  const [open, setOpen] = useState(true);
  return (
    <MemoryRouter>
      <ToastProvider>
        <ErrorDialogHost>
          <ServerFormDialog
            open={open}
            onOpenChange={setOpen}
            editing={editing}
            pageServers={[]}
            credentials={credentials}
            onCredentialCreated={() => {}}
            onSaved={() => {}}
          />
        </ErrorDialogHost>
      </ToastProvider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.servers.list.mockResolvedValue([]);
});

describe('ServerFormDialog – credential usage and unsaved changes', () => {
  it('only offers SSH-usage credentials in the credential select', async () => {
    render(<Harness editing={null} credentials={[sshCredential, registryCredential]} />);
    const select = await screen.findByRole('combobox', { name: 'Credential' });
    expect(within(select).getByRole('option', { name: 'Root key / root' })).toBeInTheDocument();
    expect(within(select).queryByRole('option', { name: 'Registry only / reguser' })).not.toBeInTheDocument();
  });

  it('warns when the saved credential is not enabled for SSH', async () => {
    const editing = {
      id: 'srv-1',
      name: 'Node',
      host: '203.0.113.10',
      port: 22,
      credentialId: 'cred-reg',
      proxyMode: 'direct',
    } as ServerDto;
    render(<Harness editing={editing} credentials={[sshCredential, registryCredential]} />);
    expect(
      await screen.findByText('The selected credential is not enabled for server SSH. Choose another credential.'),
    ).toBeInTheDocument();
    const select = screen.getByRole('combobox', { name: 'Credential' });
    expect(within(select).getByRole('option', { name: 'Registry only / reguser' })).toBeInTheDocument();
  });

  it('asks before discarding an edited draft and keeps it when editing continues', async () => {
    const user = userEvent.setup();
    render(<Harness editing={null} credentials={[sshCredential]} />);
    const nameInput = (await waitFor(() => {
      const input = document.getElementById('server-name');
      expect(input).not.toBeNull();
      return input as HTMLInputElement;
    }));
    await user.type(nameInput, 'Draft node');
    const dialog = nameInput.closest('dialog') as HTMLDialogElement;

    fireEvent(dialog, new Event('cancel', { bubbles: false, cancelable: true }));
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument();
    expect(document.querySelectorAll('dialog[open]')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(document.querySelectorAll('dialog[open]')).toHaveLength(1));
    expect(document.getElementById('server-name')).toHaveValue('Draft node');

    fireEvent(dialog, new Event('cancel', { bubbles: false, cancelable: true }));
    await user.click(await screen.findByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(document.querySelectorAll('dialog[open]')).toHaveLength(0));
  });

  it('closes an untouched create form without a discard prompt after the default credential is auto-selected', async () => {
    const user = userEvent.setup();
    render(<Harness editing={null} credentials={[sshCredential]} />);
    await waitFor(() =>
      expect((screen.getByRole('combobox', { name: 'Credential' }) as HTMLSelectElement).value).toBe('cred-ssh'),
    );
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.querySelectorAll('dialog[open]')).toHaveLength(0));
  });
});
