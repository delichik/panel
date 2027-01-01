// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import { translate } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import type { NetworkProbeConfig } from '@/types/networkProbe';
import { NetworkProbeFacility } from './NetworkProbeFacility';

const mocks = vi.hoisted(() => ({
  probe: { config: vi.fn(), targets: vi.fn(), saveConfig: vi.fn() },
  servers: { list: vi.fn() },
}));

vi.mock('@/api/networkProbe', () => ({ networkProbeFacilityApi: mocks.probe }));
vi.mock('@/api/servers', () => ({ serversApi: mocks.servers }));

const savedConfig: NetworkProbeConfig = {
  mode: 'all',
  serverIds: [],
  intervalSeconds: 60,
  pingCount: 3,
  pingTimeoutSeconds: 2,
  thresholds: {},
  version: 2,
  updatedAt: '2026-12-30T00:00:00.000Z',
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/applications/facility-apps/network-probe/config']}>
      <ErrorDialogHost>
        <ToastProvider>
          <Routes>
            <Route
              path="/applications/facility-apps/network-probe/config"
              element={<NetworkProbeFacility configure />}
            />
            <Route
              path="/applications/facility-apps/network-probe"
              element={<div data-testid="probe-overview" />}
            />
          </Routes>
        </ToastProvider>
      </ErrorDialogHost>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useSessionStore.setState({ permissions: ['facilities.manage'] });
  mocks.probe.config.mockResolvedValue({ ...savedConfig, thresholds: { ...savedConfig.thresholds } });
  mocks.probe.targets.mockResolvedValue({ nodes: [], updatedAt: null });
  mocks.probe.saveConfig.mockImplementation(async (input: Partial<NetworkProbeConfig>) => ({
    ...savedConfig,
    ...input,
    thresholds: { ...(input.thresholds ?? {}) },
    version: savedConfig.version + 1,
  }));
  mocks.servers.list.mockResolvedValue([{ id: 'srv-1', name: 'edge-sgp-01', host: '10.0.0.1', reachable: true }]);
});

describe('NetworkProbeFacility configuration', () => {
  it('validates the interval in place and disables save while it is empty (UI-FAC-015)', async () => {
    const user = userEvent.setup();
    renderPage();

    const interval = await screen.findByLabelText(/^Probe interval \(minutes\)/);
    const save = screen.getByRole('button', { name: translate('facilitiesPage.networkProbe.save') });
    expect(save).toBeDisabled();
    await user.clear(interval);
    expect(interval).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(translate('facilitiesPage.networkProbe.validation.interval'))).toBeInTheDocument();
    expect(save).toBeDisabled();
    await user.type(interval, '5');
    expect(interval).not.toHaveAttribute('aria-invalid', 'true');
    expect(save).toBeEnabled();
    await user.click(save);
    await waitFor(() => expect(mocks.probe.saveConfig).toHaveBeenCalledTimes(1));
    expect(mocks.probe.saveConfig).toHaveBeenCalledWith(expect.objectContaining({ intervalSeconds: 300 }));
    await waitFor(() => expect(save).toBeDisabled());
  });

  it('keeps a dirty draft across the header refresh and confirms tab switches (FAC F-01)', async () => {
    const user = userEvent.setup();
    renderPage();

    const interval = await screen.findByLabelText(/^Probe interval \(minutes\)/);
    await user.clear(interval);
    await user.type(interval, '9');
    await user.click(screen.getByRole('button', { name: translate('facilitiesPage.common.refresh') }));
    await waitFor(() => expect(mocks.probe.config).toHaveBeenCalledTimes(2));
    expect(interval).toHaveValue(9);

    await user.click(screen.getByRole('tab', { name: translate('facilitiesPage.tabs.overview') }));
    expect(await screen.findByText(translate('facilitiesPage.unsaved.title'))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: translate('facilitiesPage.unsaved.keepEditing') }));
    expect(interval).toHaveValue(9);
    expect(screen.queryByTestId('probe-overview')).not.toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: translate('facilitiesPage.tabs.overview') }));
    await user.click(await screen.findByRole('button', { name: translate('facilitiesPage.unsaved.discard') }));
    expect(await screen.findByTestId('probe-overview')).toBeInTheDocument();
  });
});
