// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { useSessionStore } from '@/stores/session';
import type { DnsDomainDto, DnsDomainInput, DnsRecordDto, DnsRecordInput } from '@/types/dns';
import DnsPage from './DnsPage';

const mocks = vi.hoisted(() => ({
  dns: {
    listDomainPage: vi.fn(),
    listDomains: vi.fn(),
    listRecords: vi.fn(),
    refreshRecords: vi.fn(),
    createDomain: vi.fn(),
    updateDomain: vi.fn(),
    deleteDomain: vi.fn(),
    domainSecret: vi.fn(),
    createRecord: vi.fn(),
    updateRecord: vi.fn(),
    deleteRecord: vi.fn(),
  },
}));

vi.mock('@/api/dns', () => ({ dnsApi: mocks.dns }));

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function renderPage(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <ToastProvider>
        <DnsPage />
        <LocationProbe />
      </ToastProvider>
    </MemoryRouter>,
  );
}

const NOW = '2026-12-17T01:00:00.000Z';

function makeDomain(overrides: Partial<DnsDomainDto> = {}): DnsDomainDto {
  return {
    id: 'd1',
    name: 'example.com',
    provider: 'cloudflare',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeRecord(overrides: Partial<DnsRecordDto> = {}): DnsRecordDto {
  return {
    id: 'r1',
    type: 'A',
    name: 'www',
    value: '203.0.113.10',
    ttl: 300,
    ...overrides,
  };
}

function domainPage(items: DnsDomainDto[]) {
  return { items, total: items.length, page: 1, pageSize: 50 };
}

beforeEach(() => {
  vi.clearAllMocks();
  useSessionStore.setState({ permissions: ['dns.manage'] });
});

describe('DnsPage – domain list and records', () => {
  it('lists zones, manages records, creates/updates/deletes a record, and restores the list from the URL', async () => {
    const user = userEvent.setup();
    let records: DnsRecordDto[] = [makeRecord()];
    let domains: DnsDomainDto[] = [makeDomain()];

    mocks.dns.listDomainPage.mockImplementation(async () => domainPage(domains));
    mocks.dns.listDomains.mockImplementation(async () => domains);
    mocks.dns.listRecords.mockImplementation(async () => ({
      items: records,
      observedAt: NOW,
      stale: false,
      refreshing: false,
    }));
    mocks.dns.createRecord.mockImplementation(async (domainId: string, input: DnsRecordInput) => {
      expect(domainId).toBe('d1');
      const created = makeRecord({ id: 'r2', type: input.type, name: input.name, value: input.value, ttl: input.ttl });
      records = [...records, created];
      return created;
    });
    mocks.dns.updateRecord.mockImplementation(
      async (domainId: string, recordId: string, input: DnsRecordInput) => {
        expect(domainId).toBe('d1');
        const updated = makeRecord({ id: recordId, type: input.type, name: input.name, value: input.value, ttl: input.ttl });
        records = records.map((item) => (item.id === recordId ? updated : item));
        return updated;
      },
    );
    mocks.dns.deleteRecord.mockImplementation(async (_domainId: string, recordId: string) => {
      records = records.filter((item) => item.id !== recordId);
    });

    renderPage('/dns');

    expect(await screen.findByRole('heading', { level: 1, name: 'DNS Domains' })).toBeInTheDocument();
    expect(await screen.findByText('example.com')).toBeInTheDocument();

    const row = screen.getByText('example.com').closest('tr')!;
    await user.click(within(row).getByRole('button', { name: 'Manage records' }));

    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('?domain=d1'));
    const recordsDialog = await screen.findByRole('dialog', { name: /example\.com/ });
    expect(within(recordsDialog).getByRole('heading', { level: 2, name: /example\.com/ })).toBeInTheDocument();
    expect(await within(recordsDialog).findByText('www')).toBeInTheDocument();
    expect(mocks.dns.listRecords).toHaveBeenCalledWith('d1', expect.anything());

    /* Create a record: errors stay hidden until interacted with or blurred. */
    await user.click(within(recordsDialog).getByRole('button', { name: 'Add record' }));
    const createDialog = await screen.findByRole('dialog', { name: 'Add record' });
    const createButton = within(createDialog).getByRole('button', { name: 'Create' });
    expect(createButton).toBeDisabled();
    expect(within(createDialog).queryByText('Record content is required.')).not.toBeInTheDocument();

    const nameInput = within(createDialog).getByLabelText(/^Name\b/);
    expect(nameInput).toHaveValue('@');
    const createContentInput = within(createDialog).getByLabelText(/^Content\b/);
    await user.click(createContentInput);
    await user.tab();
    expect(within(createDialog).getByText('Record content is required.')).toBeInTheDocument();
    await user.type(createContentInput, '198.51.100.7');
    expect(createButton).toBeEnabled();
    await user.click(createButton);

    await waitFor(() => expect(mocks.dns.createRecord).toHaveBeenCalledTimes(1));
    expect(mocks.dns.createRecord.mock.calls[0][1]).toEqual({
      type: 'A',
      name: '@',
      value: '198.51.100.7',
      ttl: 300,
      proxied: false,
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add record' })).not.toBeInTheDocument());
    expect(await within(recordsDialog).findByText('198.51.100.7')).toBeInTheDocument();

    /* Edit the record: inline validation recovers once content is supplied again. */
    const firstRow = within(recordsDialog).getByText('www').closest('tr')!;
    await user.click(within(firstRow).getByRole('button', { name: 'Edit' }));
    const editDialog = await screen.findByRole('dialog', { name: 'Edit record' });
    const contentInput = within(editDialog).getByLabelText(/^Content\b/);
    await user.clear(contentInput);
    expect(within(editDialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(within(editDialog).getByText('Record content is required.')).toBeInTheDocument();
    await user.type(contentInput, '203.0.113.20');
    await user.click(within(editDialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mocks.dns.updateRecord).toHaveBeenCalledTimes(1));
    expect(mocks.dns.updateRecord.mock.calls[0]).toEqual([
      'd1',
      'r1',
      { type: 'A', name: 'www', value: '203.0.113.20', ttl: 300, proxied: false },
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit record' })).not.toBeInTheDocument());
    expect(await within(recordsDialog).findByText('203.0.113.20')).toBeInTheDocument();

    /* Delete asks for confirmation, then removes the record and reloads the snapshot. */
    const updatedRow = within(recordsDialog).getByText('203.0.113.20').closest('tr')!;
    await user.click(within(updatedRow).getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('dialog', { name: 'Delete record' });
    expect(within(confirm).getByText('Delete record')).toBeInTheDocument();
    expect(mocks.dns.deleteRecord).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(mocks.dns.deleteRecord).toHaveBeenCalledWith('d1', 'r1'));
    await waitFor(() => expect(within(recordsDialog).queryByText('203.0.113.20')).not.toBeInTheDocument());
    expect(screen.queryByRole('dialog', { name: 'Delete record' })).not.toBeInTheDocument();

    /* Close clears ?domain and dismisses the records card dialog. */
    await user.click(within(recordsDialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.getByTestId('location')).not.toHaveTextContent('domain='));
    expect(screen.queryByRole('dialog', { name: /example\.com/ })).not.toBeInTheDocument();
  });

  it('validates the domain form, creates a zone with a token, edits without rotating it, and reveals the stored token', async () => {
    const user = userEvent.setup();
    let domains: DnsDomainDto[] = [makeDomain()];

    mocks.dns.listDomainPage.mockImplementation(async () => domainPage(domains));
    mocks.dns.createDomain.mockImplementation(async (input: DnsDomainInput) => {
      const created = makeDomain({ id: 'd2', name: input.name });
      domains = [...domains, created];
      return created;
    });
    mocks.dns.updateDomain.mockImplementation(async (id: string, input: DnsDomainInput) => {
      const updated = makeDomain({ id, name: input.name });
      domains = domains.map((item) => (item.id === id ? updated : item));
      return updated;
    });
    mocks.dns.domainSecret.mockResolvedValue({
      domainId: 'd1',
      name: 'example.com',
      provider: 'cloudflare',
      apiToken: 'cf-secret-token',
    });

    renderPage('/dns');
    await screen.findByText('example.com');

    await user.click(screen.getByRole('button', { name: 'Add domain' }));
    const dialog = await screen.findByRole('dialog');
    const createButton = within(dialog).getByRole('button', { name: 'Create' });
    expect(createButton).toBeDisabled();
    expect(within(dialog).queryByText('Domain name is required.')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('API token is required.')).not.toBeInTheDocument();

    const nameInput = within(dialog).getByLabelText(/^Domain name\b/);
    await user.click(nameInput);
    await user.tab();
    expect(within(dialog).getByText('Domain name is required.')).toBeInTheDocument();
    await user.type(nameInput, 'not a domain');
    expect(within(dialog).getByText('Enter a valid domain name such as example.com.')).toBeInTheDocument();
    expect(createButton).toBeDisabled();

    const tokenInput = within(dialog).getByLabelText(/^API token\b/);
    await user.click(tokenInput);
    await user.tab();
    expect(within(dialog).getByText('API token is required.')).toBeInTheDocument();

    await user.clear(nameInput);
    await user.type(nameInput, 'panel.example.org');
    await user.type(within(dialog).getByLabelText(/^API token\b/), 'cf-token-123');
    expect(createButton).toBeEnabled();
    await user.click(createButton);

    await waitFor(() => expect(mocks.dns.createDomain).toHaveBeenCalledTimes(1));
    expect(mocks.dns.createDomain.mock.calls[0][0]).toEqual({
      name: 'panel.example.org',
      provider: 'cloudflare',
      apiToken: 'cf-token-123',
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('panel.example.org')).toBeInTheDocument();

    /* Editing keeps the stored token when the token field is left blank. */
    const row = screen.getByText('example.com').closest('tr')!;
    await user.click(within(row).getByRole('button', { name: 'More actions example.com' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const editDialog = await screen.findByRole('dialog');
    expect(within(editDialog).getByLabelText(/^API token\b/)).toHaveValue('');
    const editName = within(editDialog).getByLabelText(/^Domain name\b/);
    await user.clear(editName);
    await user.type(editName, 'example.net');
    await user.click(within(editDialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mocks.dns.updateDomain).toHaveBeenCalledTimes(1));
    expect(mocks.dns.updateDomain.mock.calls[0]).toEqual([
      'd1',
      { name: 'example.net', provider: 'cloudflare' },
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('example.net')).toBeInTheDocument();

    /* The domain secret is masked until the operator reveals it. */
    const updatedRow = screen.getByText('example.net').closest('tr')!;
    await user.click(within(updatedRow).getByRole('button', { name: 'More actions example.net' }));
    await user.click(await screen.findByRole('menuitem', { name: 'View secret' }));
    const secretDialog = await screen.findByRole('dialog');
    expect(mocks.dns.domainSecret).toHaveBeenCalledWith('d1');

    const showButton = await within(secretDialog).findByRole('button', { name: 'Show' });
    expect(within(secretDialog).queryByText('cf-secret-token')).not.toBeInTheDocument();
    await user.click(showButton);
    expect(await within(secretDialog).findByText('cf-secret-token')).toBeInTheDocument();
    await user.click(within(secretDialog).getByRole('button', { name: 'Hide' }));
    expect(within(secretDialog).queryByText('cf-secret-token')).not.toBeInTheDocument();

    await user.click(within(secretDialog).getAllByRole('button', { name: 'Close' })[0]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows a recoverable load failure and hides management actions without dns.manage', async () => {
    const user = userEvent.setup();
    mocks.dns.listDomainPage
      .mockRejectedValueOnce(new Error('dns backend down'))
      .mockResolvedValue(domainPage([makeDomain()]));

    renderPage('/dns');
    expect(await screen.findByText('dns backend down')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('example.com')).toBeInTheDocument();
    expect(screen.queryByText('dns backend down')).not.toBeInTheDocument();

    act(() => {
      useSessionStore.setState({ permissions: [] });
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Add domain' })).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Manage records' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View secret' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });
});

describe('DnsPage – record detail header and provider badge', () => {
  it('edits the domain from the record detail header and renders the provider as a neutral label (FAC F-06/F-13)', async () => {
    const user = userEvent.setup();
    const domains = [makeDomain({ id: 'd1' })];
    mocks.dns.listDomainPage.mockResolvedValue(domainPage(domains));
    mocks.dns.listDomains.mockResolvedValue(domains);
    mocks.dns.listRecords.mockResolvedValue({ items: [], observedAt: NOW, stale: false, refreshing: false });
    mocks.dns.updateDomain.mockResolvedValue({ ...domains[0], name: 'renamed.example.com' });

    renderPage('/dns?domain=d1');

    const detail = await screen.findByRole('dialog', { name: /example\.com/ });
    const provider = (await within(detail).findByText('cloudflare')).closest('.ui-badge');
    expect(provider).toHaveClass('ui-badge--neutral');
    expect(provider).not.toHaveClass('ui-badge--success');

    await user.click(within(detail).getByRole('button', { name: 'Edit' }));
    const editDialog = await screen.findByRole('dialog', { name: 'Edit domain' });
    expect(within(editDialog).getByLabelText(/^Domain name\b/)).toHaveValue('example.com');
    expect(mocks.dns.updateDomain).not.toHaveBeenCalled();
  });
});
