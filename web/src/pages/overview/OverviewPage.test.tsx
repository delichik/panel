// @vitest-environment jsdom
import { StrictMode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { translate } from '@/i18n';
import type { ServerDto } from '@/types/servers';
import type { ServerMetricsSeries } from '@/api/servers';
import { OverviewPage } from './OverviewPage';

const apiMocks = vi.hoisted(() => ({
  list: vi.fn(),
  metricsBucketed: vi.fn(),
  networkProbes: vi.fn(),
  probeConfig: vi.fn(),
  metricsConfig: vi.fn(),
  applicationsList: vi.fn(),
  reverseProxyConfig: vi.fn(),
  packageUpdates: vi.fn(),
  images: vi.fn(),
}));

vi.mock('@/api/servers', () => ({
  serversApi: {
    list: apiMocks.list,
    metricsBucketed: apiMocks.metricsBucketed,
    networkProbes: apiMocks.networkProbes,
  },
}));
vi.mock('@/api/packages', () => ({ packagesApi: { updates: apiMocks.packageUpdates } }));
vi.mock('@/api/containers', () => ({ containersApi: { images: apiMocks.images } }));
vi.mock('@/api/applications', () => ({ applicationsApi: { list: apiMocks.applicationsList } }));
vi.mock('@/api/networkProbe', () => ({ networkProbeFacilityApi: { config: apiMocks.probeConfig } }));
vi.mock('@/api/metricsFacility', () => ({ metricsFacilityApi: { config: apiMocks.metricsConfig } }));
vi.mock('@/api/facilityApps', () => ({ reverseProxyFacilityApi: { getConfig: apiMocks.reverseProxyConfig } }));

function server(id: string, name: string): ServerDto {
  return {
    id,
    name,
    host: `${id}.example.test`,
    port: 22,
    credentialId: 'cred-1',
    proxyMode: 'direct',
    tunnelServerId: '',
    tunnelServerName: '',
    socks5Address: '',
    socks5Username: '',
    proxyInvalid: false,
    proxyError: '',
    reachable: true,
  };
}

function metricsSeries(cpuPercent: number): ServerMetricsSeries {
  const now = new Date().toISOString();
  return {
    range: '1d',
    cpu: [{ time: now, usagePercent: cpuPercent }],
    memory: [{ time: now, usedBytes: 4_000_000_000, totalBytes: 8_000_000_000 }],
    diskCurrent: { time: now, usedBytes: 10_000_000_000, totalBytes: 20_000_000_000 },
    diskIo: [{ time: now, readBytesPerSecond: 1000, writeBytesPerSecond: 2000 }],
    network: [{ time: now, rxBytesPerSecond: 1000, txBytesPerSecond: 2000 }],
    load: [{ time: now, load1: 0.5 }],
    latest: {
      time: now,
      cpuUsagePercent: cpuPercent,
      memoryUsedBytes: 4_000_000_000,
      memoryTotalBytes: 8_000_000_000,
      diskUsedBytes: 10_000_000_000,
      diskTotalBytes: 20_000_000_000,
      diskSampledAt: now,
      load1: 0.5,
      rxBytesPerSecond: 1000,
      txBytesPerSecond: 2000,
    },
  };
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location-search">{location.search}</output>;
}

function renderOverview() {
  return render(
    <StrictMode>
      <MemoryRouter initialEntries={['/overview']}>
        <Routes>
          <Route path="/overview" element={<OverviewPage />} />
        </Routes>
        <LocationProbe />
      </MemoryRouter>
    </StrictMode>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.list.mockResolvedValue([server('srv-1', 'alpha'), server('srv-2', 'beta')]);
  apiMocks.metricsBucketed.mockImplementation(async (id: string) => metricsSeries(id === 'srv-1' ? 37.2 : 12.5));
  apiMocks.networkProbes.mockResolvedValue({ serverId: 'srv-1', enabled: true, nodes: [], results: [], updatedAt: null });
  apiMocks.probeConfig.mockResolvedValue({
    mode: 'all',
    serverIds: [],
    intervalSeconds: 60,
    pingCount: 3,
    pingTimeoutSeconds: 2,
    thresholds: { latencyMs: 150, packetLossPercent: 5 },
    version: 1,
    updatedAt: new Date().toISOString(),
  });
  apiMocks.metricsConfig.mockResolvedValue({ thresholds: { cpuUsagePercent: 90 } });
  apiMocks.applicationsList.mockResolvedValue({ items: [], total: 0 });
  apiMocks.reverseProxyConfig.mockResolvedValue({ reconcileStopped: false, deployments: [] });
  apiMocks.packageUpdates.mockResolvedValue({ updates: [] });
  apiMocks.images.mockResolvedValue({ items: [] });
});

describe('OverviewPage', () => {
  it('loads node metrics after the StrictMode mount cycle instead of leaving the dashboard empty', async () => {
    renderOverview();

    await waitFor(() => {
      const requestedIds = new Set(apiMocks.metricsBucketed.mock.calls.map((call) => call[0]));
      expect(requestedIds).toEqual(new Set(['srv-1', 'srv-2']));
    });
    expect(await screen.findByText('2/2')).toBeInTheDocument();
    expect(await screen.findByText('37.2%')).toBeInTheDocument();
  });

  it('offers no empty probe option once candidates exist and falls back to the first candidate', async () => {
    const user = userEvent.setup();
    renderOverview();
    const select = await screen.findByLabelText(translate('overviewPage.probeSource')) as HTMLSelectElement;
    await waitFor(() => expect(select).toHaveValue('srv-1'));
    await waitFor(() => expect(screen.getByTestId('location-search')).toHaveTextContent('probe=srv-1'));
    expect(Array.from(select.options).some((option) => option.value === '')).toBe(false);

    fireEvent.change(select, { target: { value: '' } });
    await waitFor(() => expect(select).toHaveValue('srv-1'));
    expect(screen.getByTestId('location-search')).toHaveTextContent('probe=srv-1');

    await user.selectOptions(select, 'srv-2');
    await waitFor(() => expect(select).toHaveValue('srv-2'));
    await waitFor(() => expect(screen.getByTestId('location-search')).toHaveTextContent('probe=srv-2'));
  });
});
