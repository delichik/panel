// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import { translate } from '@/i18n';
import FacilitiesPage from './FacilitiesPage';
import { useSessionStore } from '@/stores/session';

const mocks = vi.hoisted(() => ({
  reverseProxy: { getConfig: vi.fn(), getDiagnostics: vi.fn(), listConfigRecords: vi.fn(), reconcile: vi.fn() },
  storage: { get: vi.fn() },
  probe: { config: vi.fn(), results: vi.fn() },
  metrics: { config: vi.fn(), overview: vi.fn() },
  servers: { list: vi.fn() },
}));

vi.mock('@/api/facilityApps', () => ({
  reverseProxyFacilityApi: mocks.reverseProxy,
  storageShareFacilityApi: mocks.storage,
}));
vi.mock('@/api/networkProbe', () => ({ networkProbeFacilityApi: mocks.probe }));
vi.mock('@/api/metricsFacility', () => ({ metricsFacilityApi: mocks.metrics }));
vi.mock('@/api/servers', () => ({ serversApi: mocks.servers }));
vi.mock('@/api/download', () => ({ saveBlobDownload: vi.fn() }));

function renderPage(entry: string) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ErrorDialogHost>
        <ToastProvider>
          <FacilitiesPage />
        </ToastProvider>
      </ErrorDialogHost>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useSessionStore.setState({ permissions: [] });
  mocks.servers.list.mockResolvedValue([{ id: 'srv-1', name: 'edge-sgp-01', host: '10.0.0.1' }]);
  mocks.reverseProxy.getConfig.mockResolvedValue({
    routeSummaries: [{ domain: 'a.example.com' }, { domain: 'b.example.com' }],
    deploymentServers: ['srv-1'],
    staticAssets: [{ name: 'logo' }],
  });
  mocks.storage.get.mockResolvedValue({
    partitions: [{ id: 'p-1' }],
    servers: [{ root: '/srv/share' }, { root: '/srv/share' }],
  });
  mocks.probe.config.mockResolvedValue({ mode: 'all', serverIds: [] });
  mocks.metrics.config.mockResolvedValue({ mode: 'all', serverIds: [], retentionDays: 14 });
});

describe('FacilitiesPage', () => {
  it('shows the facility catalog with stats from all four facilities', async () => {
    renderPage('/applications/facility-apps');

    expect(await screen.findByText(translate('facilitiesPage.catalog.kinds.reverseProxy.title'))).toBeTruthy();
    expect(screen.getByText(translate('facilitiesPage.catalog.kinds.storageShare.title'))).toBeTruthy();
    expect(screen.getByText(translate('facilitiesPage.catalog.kinds.networkProbe.title'))).toBeTruthy();
    expect(screen.getByText(translate('facilitiesPage.catalog.kinds.metrics.title'))).toBeTruthy();
    expect(screen.getByText(translate('facilitiesPage.catalog.days', { days: 14 }))).toBeTruthy();

    const links = await screen.findAllByRole('link');
    const hrefs = links.map((link) => link.getAttribute('href'));
    expect(hrefs).toContain('/applications/facility-apps/reverse-proxy');
    expect(hrefs).toContain('/applications/facility-apps/storage-share');
    expect(hrefs).toContain('/applications/facility-apps/network-probe');
    expect(hrefs).toContain('/applications/facility-apps/metrics');
  });

  it('keeps all cards visible with a retry link when facility requests fail', async () => {
    mocks.reverseProxy.getConfig.mockRejectedValue(new Error('boom'));
    mocks.storage.get.mockRejectedValue(new Error('boom'));
    mocks.probe.config.mockRejectedValue(new Error('boom'));
    mocks.metrics.config.mockRejectedValue(new Error('boom'));
    renderPage('/applications/facility-apps');

    expect(await screen.findByText(translate('facilitiesPage.catalog.allUnavailable'))).toBeTruthy();
    expect(screen.getByText(translate('facilitiesPage.catalog.kinds.reverseProxy.title'))).toBeTruthy();
    expect(screen.getAllByRole('link').length).toBeGreaterThanOrEqual(4);
  });

  it('renders an unavailable state for an unknown facility kind', async () => {
    renderPage('/applications/facility-apps/unknown-kind');

    await waitFor(() => {
      expect(screen.getAllByText(translate('applicationsPage.facilityUnavailable')).length).toBeGreaterThan(0);
    });
    expect(mocks.reverseProxy.getConfig).not.toHaveBeenCalled();
  });

  it('keeps the catalog mounted behind known facility card dialogs', async () => {
    mocks.metrics.overview.mockResolvedValue({ servers: [] });
    renderPage('/applications/facility-apps/metrics');

    expect(await screen.findByRole('dialog', { name: translate('facilitiesPage.kind.metrics.title') })).toBeInTheDocument();
    expect(screen.getByText(translate('facilitiesPage.catalog.kinds.reverseProxy.title'))).toBeInTheDocument();
    expect(screen.getByText(translate('facilitiesPage.catalog.kinds.storageShare.title'))).toBeInTheDocument();
  });

  it('scrolls gateway tab content inside a bounded panel', async () => {
    mocks.reverseProxy.listConfigRecords.mockResolvedValue([]);
    renderPage('/applications/facility-apps/reverse-proxy');

    const dialog = await screen.findByRole('dialog', { name: translate('applicationsPage.gatewayEditor') });
    const panel = dialog.querySelector('.fac-rp-tab-panel');
    expect(panel).toBeTruthy();
    expect(panel).toHaveClass('fac-scroll');
    expect(panel?.querySelector('.fac-stack')).toBeTruthy();
  });

  it('shows the actual failed node and nginx output in the facility catalog', async () => {
    const operation = {
      id: 'job-1',
      applicationId: 'facility-reverse-proxy',
      type: 'application_deploy',
      status: 'failed_retryable',
      generation: 1,
      stage: 'image_preflight',
      errorCode: 'image_preflight_failed',
      error: 'image preflight command exited with code 1',
      errorDetail: 'nginx: [emerg] unknown directive "server_tokens" in /etc/panel-nginx/conf.d/example.conf:1',
      createdAt: '2026-12-31T04:00:00Z',
      updatedAt: '2026-12-31T05:00:00Z',
    };
    mocks.reverseProxy.getConfig.mockResolvedValue({
      routeSummaries: [],
      deploymentServers: ['srv-1'],
      staticAssets: [],
      reconcileStopped: true,
      deployments: [{ serverId: 'srv-1', serverName: 'edge-sgp-01', observedState: 'failed', operation }],
      operation,
    });
    renderPage('/applications/facility-apps');

    expect(await screen.findByText(/image preflight command exited with code 1.*unknown directive "server_tokens"/)).toBeTruthy();
    expect(screen.queryByText(translate('facilityDiagnostics.stoppedNoDetail'))).toBeNull();
  });

  it('keeps gateway sync clickable in the read-only detail view for managers and shows the full failure', async () => {
    const user = userEvent.setup();
    useSessionStore.setState({ permissions: ['facilities.manage'] });
    const operation = {
      id: 'job-1',
      applicationId: 'facility-reverse-proxy',
      type: 'application_deploy',
      status: 'failed_retryable',
      generation: 1,
      stage: 'image_preflight',
      errorCode: 'image_preflight_failed',
      error: 'image preflight command exited with code 1',
      errorDetail: 'nginx: [emerg] cannot load certificate: No such file or directory',
      createdAt: '2026-12-31T04:00:00Z',
      updatedAt: '2026-12-31T05:00:00Z',
    };
    mocks.reverseProxy.getConfig.mockResolvedValue({
      version: 1,
      routeSummaries: [],
      deploymentServers: ['srv-1'],
      deployments: [{ serverId: 'srv-1', serverName: 'edge-sgp-01', observedState: 'failed', operation }],
      operation,
      reconcileStopped: true,
      staticAssets: [],
      updatedAt: '2026-12-31T05:00:00Z',
    });
    mocks.reverseProxy.listConfigRecords.mockResolvedValue([]);
    mocks.reverseProxy.reconcile.mockResolvedValue({ config: {} });
    renderPage('/applications/facility-apps/reverse-proxy');

    const dialog = await screen.findByRole('dialog', { name: translate('applicationsPage.gatewayEditor') });
    expect((await screen.findAllByText('image preflight command exited with code 1')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('nginx: [emerg] cannot load certificate: No such file or directory').length).toBeGreaterThan(0);
    const syncButtons = screen.getAllByRole('button', { name: translate('applicationsPage.reconcileGateway') });
    expect(syncButtons.length).toBeGreaterThanOrEqual(2);
    for (const button of syncButtons) expect(button).toBeEnabled();
    expect(dialog).toBeTruthy();

    await user.click(syncButtons[0]);
    await waitFor(() => {
      expect(mocks.reverseProxy.reconcile).toHaveBeenCalledWith({});
    });
  });
});
