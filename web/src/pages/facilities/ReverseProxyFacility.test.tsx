// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import { translate } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import type { ConfigRecord, ReverseProxyConfig } from '@/types/facilityApps';
import { ReverseProxyFacility } from './ReverseProxyFacility';

const mocks = vi.hoisted(() => ({
  api: {
    getConfig: vi.fn(),
    listConfigRecords: vi.fn(),
    getConfigRecord: vi.fn(),
    discardEdit: vi.fn(),
    getGatewayAuthStatus: vi.fn(),
    applyConfigRecord: vi.fn(),
    deleteConfigRecord: vi.fn(),
    syncDNS: vi.fn(),
  },
  servers: { list: vi.fn() },
}));

vi.mock('@/api/facilityApps', () => ({ reverseProxyFacilityApi: mocks.api }));
vi.mock('@/api/servers', () => ({ serversApi: mocks.servers }));

const now = '2026-12-30T00:00:00.000Z';

function makeRecord(): ConfigRecord {
  return {
    recordId: 'a.example.test',
    kind: 'facility_domain',
    version: 2,
    domain: {
      domain: 'a.example.test',
      version: 2,
      originServerIds: ['srv-1'],
      anyAccess: { enabled: false, strategy: 'round_robin', relayServerIds: [], originNoServe: false },
      paths: [],
      httpsEnabled: true,
      customServerDirectives: [],
      authEnabled: false,
      authVer: 0,
      authStrictOffline: false,
    },
    updatedAt: now,
  } as unknown as ConfigRecord;
}

function makeConfig(): ReverseProxyConfig {
  return {
    id: 'reverse_proxy',
    version: 8,
    deploymentServers: ['srv-1'],
    enabledServers: ['srv-1'],
    domains: [{ domain: 'a.example.test' }],
    dnsSync: {
      'a.example.test': { state: 'failed', error: 'Cloudflare token rejected', updatedAt: now },
    },
    settings: {},
    staticAssets: [],
    routeSummaries: [],
    applicationRoutes: [],
    routes: 0,
    updatedAt: now,
  } as unknown as ReverseProxyConfig;
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function renderPage(entry: string) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ErrorDialogHost>
        <ToastProvider>
          <Routes>
            <Route
              path="/applications/facility-apps/reverse-proxy"
              element={<ReverseProxyFacility configure={false} />}
            />
            <Route
              path="/applications/facility-apps/reverse-proxy/config"
              element={<ReverseProxyFacility configure />}
            />
          </Routes>
          <LocationProbe />
        </ToastProvider>
      </ErrorDialogHost>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useSessionStore.setState({ permissions: ['facilities.manage'] });
  mocks.api.getConfig.mockResolvedValue(makeConfig());
  mocks.api.listConfigRecords.mockResolvedValue([makeRecord()]);
  mocks.api.getConfigRecord.mockResolvedValue(makeRecord());
  mocks.api.discardEdit.mockResolvedValue(undefined);
  mocks.api.getGatewayAuthStatus.mockResolvedValue({ domain: 'a.example.test', authEnabled: false, authVer: 0, strictOffline: false, nodes: [] });
  mocks.api.syncDNS.mockResolvedValue({ taskId: 'dns-1' });
  mocks.servers.list.mockResolvedValue([{ id: 'srv-1', name: 'edge-1', host: '10.0.0.1', reachable: true }]);
});

describe('ReverseProxyFacility default detail entries (FAC F-02)', () => {
  it('offers Retry DNS and Overwrite existing on the default DNS tab without config mode', async () => {
    renderPage('/applications/facility-apps/reverse-proxy?tab=dns');

    const dialog = await screen.findByRole('dialog', { name: translate('applicationsPage.gatewayEditor') });
    const retry = await within(dialog).findByRole('button', { name: translate('applicationsPage.dnsSyncRetry') });
    expect(retry).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: translate('applicationsPage.dnsSyncTakeover') })).toBeEnabled();
    expect(within(dialog).getByText('Cloudflare token rejected')).toBeInTheDocument();
  });

  it('enters configuration mode while keeping the current tab', async () => {
    const user = userEvent.setup();
    renderPage('/applications/facility-apps/reverse-proxy?tab=configs');

    const dialog = await screen.findByRole('dialog', { name: translate('applicationsPage.gatewayEditor') });
    // The header entry and the configs-tab entry share the same label.
    const enter = await within(dialog).findAllByRole('button', {
      name: translate('facilitiesPage.reverseProxy.enterConfigMode'),
    });
    expect(enter.length).toBeGreaterThan(0);
    await user.click(enter[0]!);
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(
      '/applications/facility-apps/reverse-proxy/config?tab=configs',
    ));
  });

  it('lets a facility record be opened from the default configs tab and pushes its id into the URL (FAC F-03)', async () => {
    const user = userEvent.setup();
    renderPage('/applications/facility-apps/reverse-proxy?tab=configs');

    const dialog = await screen.findByRole('dialog', { name: translate('applicationsPage.gatewayEditor') });
    const row = (await within(dialog).findByText('a.example.test')).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: translate('common.edit') }));

    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(
      '/applications/facility-apps/reverse-proxy/config?tab=configs&editRecord=a.example.test',
    ));
    const editor = await screen.findByRole('dialog', {
      name: translate('applicationsPage.facilityRecordEditTitle'),
    });
    await within(editor).findByDisplayValue('a.example.test');

    // Closing replaces the record parameter away instead of pushing a new entry.
    await user.click(within(editor).getAllByRole('button', { name: translate('common.cancel') })[0]);
    await waitFor(() => expect(screen.getByTestId('location')).not.toHaveTextContent('editRecord'));
    expect(screen.getByTestId('location')).toHaveTextContent('/applications/facility-apps/reverse-proxy/config?tab=configs');
  });

  it('does not arm or roll back the history guard while the record editor is loading (FAC F-03)', async () => {
    const user = userEvent.setup();
    const pushSpy = vi.spyOn(window.history, 'pushState');
    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    renderPage('/applications/facility-apps/reverse-proxy?tab=configs');

    const dialog = await screen.findByRole('dialog', { name: translate('applicationsPage.gatewayEditor') });
    const row = (await within(dialog).findByText('a.example.test')).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: translate('common.edit') }));

    const editor = await screen.findByRole('dialog', { name: translate('applicationsPage.facilityRecordEditTitle') });
    await within(editor).findByDisplayValue('a.example.test');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('editRecord=a.example.test'));
    // The empty pre-load draft is not user input: no sentinel push, no history.back rollback.
    expect(pushSpy).not.toHaveBeenCalled();
    expect(backSpy).not.toHaveBeenCalled();
  });
});
