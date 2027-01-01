// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { useSessionStore } from '@/stores/session';
import type { DomainCertificateDto, SelfSignedCertificateDto } from '@/types/certificates';
import type { DnsDomainDto } from '@/types/dns';
import type { KeyAssetDto } from '@/types/keyAssets';
import CertificatesPage from './CertificatesPage';

const mocks = vi.hoisted(() => ({
  certificates: {
    list: vi.fn(),
    issue: vi.fn(),
    reissue: vi.fn(),
    renew: vi.fn(),
    secret: vi.fn(),
    delete: vi.fn(),
    listSelfSignedPage: vi.fn(),
    createSelfSignedCa: vi.fn(),
    createSelfSignedLeaf: vi.fn(),
    renewSelfSigned: vi.fn(),
    deleteSelfSigned: vi.fn(),
  },
  dns: { listDomains: vi.fn() },
  keyAssets: {
    listPage: vi.fn(),
    delete: vi.fn(),
    secret: vi.fn(),
    reissue: vi.fn(),
    regenerate: vi.fn(),
    downloadFile: vi.fn(),
    createExport: vi.fn(),
    downloadExport: vi.fn(),
    preflightImport: vi.fn(),
    executeImport: vi.fn(),
    createCa: vi.fn(),
    createTls: vi.fn(),
    generateSsh: vi.fn(),
    importOne: vi.fn(),
  },
  saveBlobDownload: vi.fn(),
  waitForTask: vi.fn(),
}));

vi.mock('@/api/certificates', () => ({ certificatesApi: mocks.certificates }));
vi.mock('@/api/dns', () => ({ dnsApi: mocks.dns }));
vi.mock('@/api/keyAssets', () => ({ keyAssetsApi: mocks.keyAssets }));
vi.mock('@/api/download', () => ({ saveBlobDownload: mocks.saveBlobDownload }));
vi.mock('@/api/taskWait', () => ({ waitForTask: mocks.waitForTask }));

const ALL_PERMISSIONS = ['certificates.manage', 'keyassets.manage', 'keyassets.export', 'secrets.read'];

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function renderPage(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <ToastProvider>
        <CertificatesPage />
        <LocationProbe />
      </ToastProvider>
    </MemoryRouter>,
  );
}

const domain: DnsDomainDto = {
  id: 'd1',
  name: 'example.com',
  provider: 'cloudflare',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
};

function makeCert(overrides: Partial<DomainCertificateDto> = {}): DomainCertificateDto {
  return {
    id: 'c1',
    name: 'app.example.com',
    domainId: 'd1',
    domain: 'example.com',
    prefix: 'app',
    scope: 'prefixes',
    domains: ['example.com', 'app.example.com'],
    issuer: 'Seamark Test CA',
    status: 'issued',
    autoRenew: true,
    notBefore: '2026-01-01T00:00:00Z',
    notAfter: '2027-01-01T00:00:00Z',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-02T00:00:00Z',
    ...overrides,
  };
}

function makeSelf(overrides: Partial<SelfSignedCertificateDto> = {}): SelfSignedCertificateDto {
  return {
    id: 's1',
    kind: 'ca',
    name: 'Lab Root CA',
    commonName: 'Lab Root CA',
    dnsNames: [],
    ipAddresses: [],
    fingerprint: 'AA:BB:CC:DD',
    notBefore: '2026-01-01T00:00:00Z',
    notAfter: '2031-01-01T00:00:00Z',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-02T00:00:00Z',
    ...overrides,
  };
}

function makeAsset(overrides: Partial<KeyAssetDto> = {}): KeyAssetDto {
  return {
    id: 'a1',
    type: 'tls_certificate',
    name: 'web-tls',
    parentAssetId: 'a0',
    algorithm: 'rsa',
    keySize: 2048,
    commonName: 'web.example.com',
    dnsNames: ['web.example.com'],
    ipAddresses: [],
    fingerprint: '11:22:33:44',
    notBefore: '2026-01-01T00:00:00Z',
    notAfter: '2027-01-01T00:00:00Z',
    hasCertificate: true,
    hasPrivateKey: true,
    hasPublicKey: false,
    downloadKinds: ['certificate', 'private_key'],
    childCount: 0,
    referenceCount: 0,
    references: [],
    canReissue: true,
    canRegenerate: false,
    canDelete: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-02T00:00:00Z',
    ...overrides,
  };
}

function page(items: unknown[], total = items.length) {
  return { items, total, page: 1, pageSize: 50 };
}

beforeEach(() => {
  vi.clearAllMocks();
  useSessionStore.setState({ permissions: [...ALL_PERMISSIONS] });
  mocks.waitForTask.mockResolvedValue(undefined);
  mocks.saveBlobDownload.mockResolvedValue(undefined);
});

describe('CertificatesPage – domain certificates', () => {
  it('lists certificates, opens a detail through the URL, and issues a new certificate', async () => {
    const user = userEvent.setup();
    const rows = [makeCert()];
    mocks.certificates.list.mockImplementation(async () => page(rows));
    mocks.dns.listDomains.mockResolvedValue([domain]);
    mocks.certificates.issue.mockImplementation(async (input: { name: string; domainId: string; prefixes: string[] }) => {
      const created = makeCert({
        id: 'c2',
        name: input.name,
        domainId: input.domainId,
        prefix: '@',
        scope: 'single',
        domains: ['example.com'],
      });
      rows.push(created);
      return { certificate: created };
    });

    renderPage('/certificates/domains');

    expect(await screen.findByRole('heading', { level: 1, name: 'Certificates' })).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/certificates/domains');

    const nameButton = await screen.findByRole('button', { name: 'app.example.com' });
    await user.click(nameButton);

    expect(screen.getByTestId('location')).toHaveTextContent('?selected=c1');
    const detailDialog = screen.getByRole('dialog', { name: 'app.example.com' });
    expect(within(detailDialog).getByRole('heading', { level: 2, name: 'app.example.com' })).toBeInTheDocument();
    expect(within(detailDialog).getByRole('heading', { name: 'Coverage' })).toBeInTheDocument();
    expect(within(detailDialog).getByText('Seamark Test CA')).toBeInTheDocument();
    // Both the root domain and the subdomain are listed in the coverage card.
    expect(within(detailDialog).getAllByText('example.com').length).toBeGreaterThan(0);

    await user.click(within(detailDialog).getByRole('button', { name: 'Close' }));
    expect(screen.getByTestId('location')).not.toHaveTextContent('selected');

    await user.click(await screen.findByRole('button', { name: 'Issue certificate' }));
    const dialog = await screen.findByRole('dialog', { name: 'Issue certificate' });
    await user.type(within(dialog).getByLabelText(/^Name\b/), 'Web app');
    await user.click(within(dialog).getByRole('button', { name: 'Issue certificate' }));

    await waitFor(() => expect(mocks.certificates.issue).toHaveBeenCalledTimes(1));
    expect(mocks.certificates.issue.mock.calls[0][0]).toMatchObject({
      name: 'Web app',
      domainId: 'd1',
      prefixes: ['@'],
    });
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('?selected=c2'));
    expect(await screen.findByRole('dialog', { name: 'Web app' })).toBeInTheDocument();
  });

  it('hides management actions when the user lacks manage permissions', async () => {
    useSessionStore.setState({ permissions: [] });
    mocks.certificates.list.mockResolvedValue(page([makeCert()]));
    mocks.dns.listDomains.mockResolvedValue([domain]);

    renderPage('/certificates/domains');

    await screen.findByRole('button', { name: 'app.example.com' });
    expect(screen.queryByRole('button', { name: 'Issue certificate' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Renew' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'More actions' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Details' })).toBeInTheDocument();
  });

  it('shows the load failure state with a retry that recovers', async () => {
    const user = userEvent.setup();
    mocks.certificates.list.mockRejectedValueOnce(new Error('backend exploded')).mockResolvedValueOnce(page([makeCert()]));
    mocks.dns.listDomains.mockResolvedValue([domain]);

    renderPage('/certificates/domains');

    expect(await screen.findByText('backend exploded')).toBeInTheDocument();
    expect(screen.getByText('Unable to load data.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: 'app.example.com' })).toBeInTheDocument();
  });
});

describe('CertificatesPage – self-signed certificates', () => {
  it('derives the section from the path, validates the generate form, and creates a CA', async () => {
    const user = userEvent.setup();
    const rows: SelfSignedCertificateDto[] = [makeSelf()];
    mocks.certificates.listSelfSignedPage.mockImplementation(async () => page(rows));
    mocks.certificates.createSelfSignedCa.mockImplementation(async (input: { name: string; commonName: string; years: number }) => {
      const created = makeSelf({ id: 's2', name: input.name, commonName: input.commonName });
      rows.push(created);
      return created;
    });

    renderPage('/certificates/self-signed');

    expect(await screen.findByRole('heading', { level: 1, name: 'Self-Signed Certificates' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Lab Root CA' })).toBeInTheDocument();
    expect(mocks.certificates.list).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Generate CA' }));
    const dialog = await screen.findByRole('dialog');
    // Required fields keep the primary action disabled until the form is valid (UI-CERT-005).
    expect(within(dialog).getByRole('button', { name: 'Create' })).toBeDisabled();
    expect(mocks.certificates.createSelfSignedCa).not.toHaveBeenCalled();

    await user.type(within(dialog).getByLabelText(/^Name\b/), 'New Root');
    await user.type(within(dialog).getByLabelText(/^Common name\b/), 'New Root CN');
    expect(within(dialog).getByRole('button', { name: 'Create' })).toBeEnabled();
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(mocks.certificates.createSelfSignedCa).toHaveBeenCalledTimes(1));
    expect(mocks.certificates.createSelfSignedCa.mock.calls[0][0]).toEqual({
      name: 'New Root',
      commonName: 'New Root CN',
      years: 5,
    });
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('?selected=s2'));
    expect(await screen.findByRole('dialog', { name: 'New Root' })).toBeInTheDocument();
  });
});

describe('CertificatesPage – detail actions and expiry semantics', () => {
  it('keeps issue disabled until required fields are filled (UI-CERT-003)', async () => {
    const user = userEvent.setup();
    mocks.certificates.list.mockResolvedValue(page([makeCert()]));
    mocks.dns.listDomains.mockResolvedValue([domain]);

    renderPage('/certificates/domains');

    await user.click(await screen.findByRole('button', { name: 'Issue certificate' }));
    const dialog = await screen.findByRole('dialog', { name: 'Issue certificate' });
    const submit = within(dialog).getAllByRole('button', { name: 'Issue certificate' }).at(-1)!;
    expect(submit).toBeDisabled();
    await user.type(within(dialog).getByLabelText(/^Name\b/), 'Web app');
    expect(submit).toBeEnabled();
  });

  it('offers renew, reissue and delete in the certificate detail header and disables renew while issuing (UI-CERT-004/007)', async () => {
    const user = userEvent.setup();
    mocks.certificates.list.mockResolvedValue(page([
      makeCert({ id: 'c1', name: 'app.example.com' }),
      makeCert({ id: 'c2', name: 'issuing.example.com', status: 'issuing', notAfter: undefined }),
    ]));
    mocks.dns.listDomains.mockResolvedValue([domain]);
    mocks.certificates.renew.mockResolvedValue({});

    renderPage('/certificates/domains?selected=c1');

    const dialog = await screen.findByRole('dialog', { name: 'app.example.com' });
    expect(within(dialog).getByRole('button', { name: 'Renew' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Adjust and reissue' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Delete' })).toBeEnabled();

    await user.click(within(dialog).getByRole('button', { name: 'Renew' }));
    await waitFor(() => expect(mocks.certificates.renew).toHaveBeenCalledWith('c1'));

    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await user.click(await screen.findByRole('button', { name: 'issuing.example.com' }));
    const issuing = await screen.findByRole('dialog', { name: 'issuing.example.com' });
    const renew = within(issuing).getByRole('button', { name: 'Renew' });
    expect(renew).toBeDisabled();
    expect(renew).toHaveAttribute('title');
    // Missing expiry on an issuing certificate reads as its state, not "Not available" (F-12).
    expect(within(issuing).getAllByText('Issuing').length).toBeGreaterThan(0);
    expect(within(issuing).queryByText('Not available')).not.toBeInTheDocument();
  });

  it('shows an SSH key without expiry as never expiring and exposes regenerate/delete in its detail (FAC F-11/F-12)', async () => {
    const user = userEvent.setup();
    mocks.keyAssets.listPage.mockResolvedValue(page([
      makeAsset({ id: 'k1', type: 'ssh_key_pair', name: 'deploy-ssh', notAfter: undefined, canReissue: true, canRegenerate: true, canDelete: true }),
    ]));

    renderPage('/certificates/keys?selected=k1');

    const dialog = await screen.findByRole('dialog', { name: 'deploy-ssh' });
    expect(within(dialog).getAllByText('Never expires').length).toBeGreaterThan(0);
    expect(within(dialog).queryByText('Not available')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Regenerate' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Delete' })).toBeEnabled();
  });
});

describe('CertificatesPage – key assets', () => {
  it('lists user assets, downloads material, and enforces the export password minimum', async () => {
    const user = userEvent.setup();
    const userAsset = makeAsset();
    const systemAsset = makeAsset({ id: 'sys1', name: 'System agent TLS', metadata: { systemManaged: true } });
    mocks.keyAssets.listPage.mockResolvedValue(page([userAsset, systemAsset], 2));
    mocks.keyAssets.downloadFile.mockResolvedValue({ blob: new Blob(['pem']), filename: 'web-tls.crt' });
    mocks.keyAssets.createExport.mockResolvedValue({ taskId: 'exp-1' });
    mocks.keyAssets.downloadExport.mockResolvedValue({ blob: new Blob(['zip']), filename: 'key-assets.zip' });

    renderPage('/certificates/keys');

    expect(await screen.findByRole('heading', { level: 1, name: 'Keys' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'web-tls' })).toBeInTheDocument();
    // System-managed assets are hidden from the user asset list.
    expect(screen.queryByRole('button', { name: 'System agent TLS' })).not.toBeInTheDocument();

    const row = screen.getByRole('row', { name: /web-tls/ });
    await user.click(within(row).getByRole('button', { name: 'Details' }));

    expect(screen.getByTestId('location')).toHaveTextContent('?selected=a1');
    const detailDialog = screen.getByRole('dialog', { name: 'web-tls' });
    expect(within(detailDialog).getByRole('heading', { level: 2, name: 'web-tls' })).toBeInTheDocument();
    const certificateButton = await within(detailDialog).findByRole('button', { name: 'Certificate' });
    await user.click(certificateButton);
    await waitFor(() => expect(mocks.keyAssets.downloadFile).toHaveBeenCalledWith('a1', 'certificate'));
    expect(mocks.saveBlobDownload).toHaveBeenCalledTimes(1);

    // Export from the row overflow menu.
    await user.click(within(detailDialog).getByRole('button', { name: 'Close' }));
    const listRow = await screen.findByRole('row', { name: /web-tls/ });
    await user.click(within(listRow).getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Export asset' }));

    const dialog = await screen.findByRole('dialog');
    const passwordInput = within(dialog).getByLabelText(/Archive password/);
    await user.type(passwordInput, 'too-short');
    await user.click(within(dialog).getByRole('button', { name: 'Export asset' }));

    expect(await within(dialog).findByText('Use at least 12 characters.')).toBeInTheDocument();
    expect(mocks.keyAssets.createExport).not.toHaveBeenCalled();

    await user.clear(passwordInput);
    await user.type(passwordInput, 'a-long-enough-password');
    await user.click(within(dialog).getByRole('button', { name: 'Export asset' }));

    await waitFor(() => expect(mocks.keyAssets.createExport).toHaveBeenCalledTimes(1));
    expect(mocks.keyAssets.createExport).toHaveBeenCalledWith({
      assetIds: ['a1'],
      password: 'a-long-enough-password',
    });
    await waitFor(() => expect(mocks.keyAssets.downloadExport).toHaveBeenCalledWith('exp-1'));
    expect(mocks.saveBlobDownload).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});
