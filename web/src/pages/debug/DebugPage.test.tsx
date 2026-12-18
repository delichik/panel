// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { useSessionStore } from '@/stores/session';
import type { DebugDatabaseSnapshots, DebugRuntimeSnapshot, DebugTaskSnapshot } from '@/types/debug';
import DebugPage from './DebugPage';

const mocks = vi.hoisted(() => ({
  debug: {
    runtime: vi.fn(),
    tasks: vi.fn(),
    databases: vi.fn(),
    pprofStatus: vi.fn(),
    setPprof: vi.fn(),
    clearRuntimeData: vi.fn(),
    clearRuntimeDataStatus: vi.fn(),
  },
}));

vi.mock('@/api/debug', () => ({ debugApi: mocks.debug }));

const runtimeSnapshot: DebugRuntimeSnapshot = {
  collectedAt: '2026-01-01T10:00:00Z',
  process: {
    startedAt: '2026-01-01T09:00:00Z',
    uptimeSeconds: 3600,
    pid: 4321,
    goVersion: 'go1.24.0',
    os: 'linux',
    architecture: 'amd64',
    cpuCount: 4,
    goroutineCount: 42,
    cgoCallCount: 0,
  },
  memory: { heapAllocBytes: 2048 },
};

const taskSnapshot: DebugTaskSnapshot = {
  collectedAt: '2026-01-01T10:00:01Z',
  eventRuntime: {
    eventRunnerRunning: true,
    registeredEventTypes: 12,
    executableEventTypes: 7,
    periodicEventTypes: 3,
    runningEventExecutions: 1,
    eventDefinitions: [
      {
        type: 'backup.auto',
        hidden: false,
        quiet: false,
        executable: true,
        periodic: true,
        allowRunNow: true,
        allowRetry: false,
        defaultMaxRetries: 2,
        concurrencyPolicy: 'single',
        staleQueuedAfterSeconds: 120,
      },
    ],
  },
};

const databaseSnapshot: DebugDatabaseSnapshots = {
  collectedAt: '2026-01-01T10:00:02Z',
  databases: [
    {
      name: 'main',
      healthy: true,
      fileSizeBytes: 4096,
      pageSizeBytes: 4096,
      pageCount: 1,
      freePageCount: 0,
      usedBytes: 2048,
      freeBytes: 2048,
      connections: {},
      tables: [{ name: 'events', rowCount: 1500, dataSizeBytes: 2048, indexSizeBytes: 0, totalSizeBytes: 2048, databasePercent: 50 }],
    },
  ],
};

const idleStatus = { status: 'idle' as const, running: false, cleared: false };

function renderPage() {
  return render(
    <ToastProvider>
      <DebugPage />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  useSessionStore.setState({ permissions: ['debug.manage'] });
  mocks.debug.runtime.mockResolvedValue(runtimeSnapshot);
  mocks.debug.tasks.mockResolvedValue(taskSnapshot);
  mocks.debug.databases.mockResolvedValue(databaseSnapshot);
  mocks.debug.pprofStatus.mockResolvedValue({ enabled: false, address: '127.0.0.1:6060' });
  mocks.debug.setPprof.mockResolvedValue({ enabled: true, address: '127.0.0.1:6060' });
  mocks.debug.clearRuntimeDataStatus.mockResolvedValue(idleStatus);
  mocks.debug.clearRuntimeData.mockResolvedValue({
    status: 'succeeded',
    running: false,
    cleared: true,
    runId: 'run-1',
  });
});

describe('DebugPage – diagnostics and cleanup tools', () => {
  it('loads runtime, tasks, databases and pprof in parallel and renders the runtime tab', async () => {
    renderPage();

    expect(await screen.findByRole('heading', { level: 1, name: 'Diagnostics' })).toBeInTheDocument();
    expect(await screen.findByText('3600s')).toBeInTheDocument();
    expect(screen.getByText('42')).toBeInTheDocument();
    expect(screen.getByText('4321')).toBeInTheDocument();
    expect(screen.getByText('go1.24.0')).toBeInTheDocument();
    expect(screen.getByText('linux / amd64')).toBeInTheDocument();
    expect(screen.getByText('Live snapshot')).toBeInTheDocument();

    expect(mocks.debug.runtime).toHaveBeenCalledTimes(1);
    expect(mocks.debug.tasks).toHaveBeenCalledTimes(1);
    expect(mocks.debug.databases).toHaveBeenCalledTimes(1);
    expect(mocks.debug.pprofStatus).toHaveBeenCalledTimes(1);
  });

  it('shows event runtime metrics and definitions on the tasks tab without stringifying definitions', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('3600s');

    await user.click(screen.getByRole('tab', { name: 'Events runtime' }));
    expect(await screen.findByText('Registered event types')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
    expect(screen.getAllByText('backup.auto').length).toBeGreaterThan(0);
    expect(screen.queryByText(/\[object Object\]/)).not.toBeInTheDocument();
  });

  it('shows database summary, healthy badge, sizes, and table rows on the database tab', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('3600s');

    await user.click(screen.getByRole('tab', { name: 'Database' }));
    expect(await screen.findByText('Database summary')).toBeInTheDocument();
    expect(screen.getByText('1 / 1')).toBeInTheDocument();
    expect(screen.getAllByText('main').length).toBeGreaterThan(0);
    expect(screen.getByText('events')).toBeInTheDocument();
    expect(screen.getByText('1500')).toBeInTheDocument();
  });

  it('keeps healthy blocks visible while another block fails, and retries only that block', async () => {
    const user = userEvent.setup();
    mocks.debug.runtime.mockRejectedValueOnce(new Error('runtime probe failed')).mockResolvedValueOnce(runtimeSnapshot);
    renderPage();

    expect(await screen.findByText('runtime probe failed')).toBeInTheDocument();
    expect(screen.getByText('Unable to load data.')).toBeInTheDocument();

    // Other tabs still have their data.
    await user.click(screen.getByRole('tab', { name: 'Events runtime' }));
    expect(await screen.findByText('Registered event types')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Runtime' }));
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('3600s')).toBeInTheDocument();
    expect(mocks.debug.runtime).toHaveBeenCalledTimes(2);
    expect(mocks.debug.tasks).toHaveBeenCalledTimes(1);
  });

  it('toggles pprof via PUT, disables the switch while pending, and exposes the local-only link', async () => {
    const user = userEvent.setup();
    let resolvePut: (value: { enabled: boolean; address: string }) => void = () => undefined;
    mocks.debug.setPprof.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePut = resolve;
        }),
    );
    renderPage();
    await screen.findByText('3600s');

    const toggle = screen.getByRole('switch', { name: 'Enable local pprof server' });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);

    await waitFor(() => expect(mocks.debug.setPprof).toHaveBeenCalledWith(true));
    expect(toggle).toBeDisabled();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();

    resolvePut({ enabled: true, address: '127.0.0.1:6060' });
    const link = await screen.findByRole('link');
    expect(link).toHaveAttribute('href', 'http://127.0.0.1:6060/debug/pprof/');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
    expect(screen.getByRole('switch', { name: 'Enable local pprof server' })).toBeChecked();
  });

  it('requires the acknowledgement checkbox before confirming a cleanup and never re-POSTs on success', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('3600s');

    const clearButton = screen.getAllByRole('button', { name: 'Clear runtime data' })[0];
    await waitFor(() => expect(clearButton).toBeEnabled());
    await user.click(clearButton);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { level: 2, name: 'Clear all runtime data?' })).toBeInTheDocument();
    const confirm = within(dialog).getByRole('button', { name: 'Clear runtime data' });
    expect(confirm).toBeDisabled();
    expect(mocks.debug.clearRuntimeData).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('checkbox', { name: /I understand this operational history/ }));
    expect(confirm).toBeEnabled();
    await user.click(confirm);

    await waitFor(() => expect(mocks.debug.clearRuntimeData).toHaveBeenCalledTimes(1));
    // Success is reported from the server-confirmed status, and the diagnostics reload.
    expect(await screen.findByText('Runtime data cleared.')).toBeInTheDocument();
    await waitFor(() => expect(mocks.debug.runtime).toHaveBeenCalledTimes(2));
    expect(mocks.debug.clearRuntimeData).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Completed')).toBeInTheDocument();
  });

  it('polls a running cleanup to a terminal state and never re-submits the request', async () => {
    const user = userEvent.setup();
    mocks.debug.clearRuntimeData.mockResolvedValueOnce({
      status: 'running',
      running: true,
      cleared: false,
      runId: 'run-9',
      stage: 'clearing_logs',
      startedAt: '2026-01-01T10:02:00Z',
    });
    mocks.debug.clearRuntimeDataStatus
      .mockResolvedValueOnce(idleStatus)
      .mockResolvedValueOnce({
        status: 'running',
        running: true,
        cleared: false,
        runId: 'run-9',
        stage: 'clearing_logs',
        startedAt: '2026-01-01T10:02:00Z',
      })
      .mockResolvedValue({
        status: 'succeeded',
        running: false,
        cleared: true,
        runId: 'run-9',
        finishedAt: '2026-01-01T10:03:00Z',
      });

    renderPage();
    await screen.findByText('3600s');
    const clearButton = screen.getAllByRole('button', { name: 'Clear runtime data' })[0];
    await waitFor(() => expect(clearButton).toBeEnabled());
    await user.click(clearButton);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('checkbox', { name: /I understand this operational history/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Clear runtime data' }));

    expect(await screen.findByText('Clearing logs')).toBeInTheDocument();
    expect(mocks.debug.clearRuntimeData).toHaveBeenCalledTimes(1);

    expect(await screen.findByText('Runtime data cleared.', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(mocks.debug.clearRuntimeDataStatus.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(mocks.debug.clearRuntimeData).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Completed')).toBeInTheDocument();
  }, 12000);
});
