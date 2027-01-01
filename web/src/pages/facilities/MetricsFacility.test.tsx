// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import { translate } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import type { MetricsFacilityConfig } from '@/types/metricsFacility';
import { MetricsFacility } from './MetricsFacility';

const mocks = vi.hoisted(() => ({
  metrics: { config: vi.fn(), saveConfig: vi.fn() },
  servers: { list: vi.fn() },
}));

vi.mock('@/api/metricsFacility', () => ({ metricsFacilityApi: mocks.metrics }));
vi.mock('@/api/servers', () => ({ serversApi: mocks.servers }));

const savedConfig: MetricsFacilityConfig = {
  mode: 'all',
  serverIds: [],
  retentionDays: 7,
  collectionIntervalSeconds: 60,
  cleanupSchedule: 'daily',
  thresholds: {
    cpuUsagePercent: 85,
    memoryUsagePercent: 90,
    diskReadBytesPerSecond: 1024,
    networkTxBytesPerSecond: 2048,
  },
  version: 3,
  updatedAt: '2026-12-30T00:00:00.000Z',
};

function renderPage(configure = true) {
  return render(
    <MemoryRouter
      initialEntries={[
        configure
          ? '/applications/facility-apps/metrics/config'
          : '/applications/facility-apps/metrics',
      ]}
    >
      <ErrorDialogHost>
        <ToastProvider>
          <Routes>
            <Route path="/applications/facility-apps/metrics/config" element={<MetricsFacility configure />} />
            <Route path="/applications/facility-apps/metrics" element={<div data-testid="metrics-overview" />} />
          </Routes>
        </ToastProvider>
      </ErrorDialogHost>
    </MemoryRouter>,
  );
}

function thresholdInput(labelKey: string) {
  return screen.getByLabelText(translate(labelKey));
}

beforeEach(() => {
  vi.clearAllMocks();
  useSessionStore.setState({ permissions: ['facilities.manage'] });
  mocks.metrics.config.mockResolvedValue({ ...savedConfig, thresholds: { ...savedConfig.thresholds } });
  mocks.metrics.saveConfig.mockImplementation(async (input: MetricsFacilityConfig) => ({
    ...savedConfig,
    ...input,
    thresholds: { ...(input.thresholds ?? {}) },
    version: savedConfig.version + 1,
    updatedAt: '2026-12-30T01:00:00.000Z',
  }));
  mocks.servers.list.mockResolvedValue([{ id: 'srv-1', name: 'edge-sgp-01', host: '10.0.0.1', reachable: true }]);
});

describe('MetricsFacility threshold configuration', () => {
  it('echoes stored thresholds, saves edits and keeps untouched values', async () => {
    const user = userEvent.setup();
    renderPage();

    const cpu = await screen.findByLabelText(translate('applicationsPage.metricsThresholdCpu'));
    expect(cpu).toHaveValue(85);
    expect(thresholdInput('applicationsPage.metricsThresholdMemory')).toHaveValue(90);
    expect(thresholdInput('applicationsPage.metricsThresholdDiskRead')).toHaveValue(1024);
    expect(thresholdInput('applicationsPage.metricsThresholdNetworkTx')).toHaveValue(2048);
    expect(thresholdInput('applicationsPage.metricsThresholdDiskWrite')).toHaveValue(null);
    expect(thresholdInput('applicationsPage.metricsThresholdNetworkRx')).toHaveValue(null);

    const save = screen.getByRole('button', { name: translate('facilitiesPage.metrics.save') });
    expect(save).toBeDisabled();

    await user.clear(cpu);
    await user.type(cpu, '75');
    expect(save).toBeEnabled();
    await user.click(save);

    await waitFor(() => expect(mocks.metrics.saveConfig).toHaveBeenCalledTimes(1));
    expect(mocks.metrics.saveConfig).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'all',
      serverIds: [],
      retentionDays: 7,
      collectionIntervalSeconds: 60,
      cleanupSchedule: 'daily',
      thresholds: {
        cpuUsagePercent: 75,
        memoryUsagePercent: 90,
        diskReadBytesPerSecond: 1024,
        networkTxBytesPerSecond: 2048,
      },
    }));

    await waitFor(() => expect(cpu).toHaveValue(75));
    expect(save).toBeDisabled();
  });

  it('flags invalid values immediately, disables save and never calls the API (UI-FAC-019)', async () => {
    const user = userEvent.setup();
    renderPage();

    const cpu = await screen.findByLabelText(translate('applicationsPage.metricsThresholdCpu'));
    const diskWrite = thresholdInput('applicationsPage.metricsThresholdDiskWrite');
    const save = screen.getByRole('button', { name: translate('facilitiesPage.metrics.save') });
    await user.clear(cpu);
    await user.type(cpu, '101');
    await user.clear(diskWrite);
    await user.type(diskWrite, '0');

    expect(await screen.findByText(translate('facilitiesPage.metrics.validation.thresholdPercent'))).toBeInTheDocument();
    expect(screen.getByText(translate('facilitiesPage.metrics.validation.thresholdRate'))).toBeInTheDocument();
    expect(save).toBeDisabled();
    expect(mocks.metrics.saveConfig).not.toHaveBeenCalled();
  });

  it('reports an empty retention immediately and blocks save until it is valid', async () => {
    const user = userEvent.setup();
    renderPage();

    const retention = await screen.findByLabelText(/^Retention \(days\)/);
    const save = screen.getByRole('button', { name: translate('facilitiesPage.metrics.save') });
    await user.clear(retention);
    expect(retention).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(translate('facilitiesPage.metrics.validation.retention'))).toBeInTheDocument();
    expect(save).toBeDisabled();
    await user.type(retention, '0');
    expect(save).toBeDisabled();
    await user.clear(retention);
    await user.type(retention, '14');
    expect(save).toBeEnabled();
    expect(screen.queryByText(translate('facilitiesPage.metrics.validation.retention'))).not.toBeInTheDocument();
  });

  it('keeps the unsaved draft when the header refresh reloads the config (FAC F-01)', async () => {
    const user = userEvent.setup();
    renderPage();

    const retention = await screen.findByLabelText(/^Retention \(days\)/);
    await user.clear(retention);
    await user.type(retention, '14');
    await user.click(screen.getByRole('button', { name: translate('facilitiesPage.common.refresh') }));
    await waitFor(() => expect(mocks.metrics.config).toHaveBeenCalledTimes(2));
    expect(retention).toHaveValue(14);
    expect(screen.getByRole('button', { name: translate('facilitiesPage.metrics.save') })).toBeEnabled();
  });

  it('confirms before switching tabs with a dirty draft and keeps it on cancel (FAC F-01)', async () => {
    const user = userEvent.setup();
    renderPage();

    const retention = await screen.findByLabelText(/^Retention \(days\)/);
    await user.clear(retention);
    await user.type(retention, '14');
    await user.click(screen.getByRole('tab', { name: translate('facilitiesPage.tabs.overview') }));

    expect(await screen.findByText(translate('facilitiesPage.unsaved.title'))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: translate('facilitiesPage.unsaved.keepEditing') }));
    expect(retention).toHaveValue(14);
    expect(screen.queryByTestId('metrics-overview')).not.toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: translate('facilitiesPage.tabs.overview') }));
    await user.click(await screen.findByRole('button', { name: translate('facilitiesPage.unsaved.discard') }));
    expect(await screen.findByTestId('metrics-overview')).toBeInTheDocument();
  });

  it('treats an empty threshold as disabled and omits it from the payload', async () => {
    const user = userEvent.setup();
    renderPage();

    const memory = await screen.findByLabelText(translate('applicationsPage.metricsThresholdMemory'));
    await user.clear(memory);
    await user.click(screen.getByRole('button', { name: translate('facilitiesPage.metrics.save') }));

    await waitFor(() => expect(mocks.metrics.saveConfig).toHaveBeenCalledTimes(1));
    expect(mocks.metrics.saveConfig).toHaveBeenCalledWith(expect.objectContaining({
      thresholds: {
        cpuUsagePercent: 85,
        diskReadBytesPerSecond: 1024,
        networkTxBytesPerSecond: 2048,
      },
    }));
  });
});
