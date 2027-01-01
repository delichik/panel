// @vitest-environment jsdom
import { StrictMode } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import type { Event, LogLine } from '@/types/events';
import LogsPage from './LogsPage';

const mocks = vi.hoisted(() => ({
  logs: { list: vi.fn() },
  events: { list: vi.fn(), get: vi.fn(), export: vi.fn() },
}));

vi.mock('@/api/logs', () => ({ logsApi: mocks.logs }));
vi.mock('@/api/events', () => ({ eventsApi: mocks.events }));

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function renderPage(initialEntry = '/logs', strict = false) {
  const tree = (
    <MemoryRouter initialEntries={[initialEntry]}>
      <ToastProvider>
        <LogsPage />
        <LocationProbe />
      </ToastProvider>
    </MemoryRouter>
  );
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

const okLine: LogLine = {
  ts: '2026-01-01T10:00:00Z',
  level: 'info',
  eventId: 'evt-1',
  msg: 'backup started',
};

const errorLine: LogLine = {
  ts: '2026-01-01T10:01:00Z',
  level: 'error',
  eventId: 'evt-2',
  errorCode: 'E_BACKUP',
  error: 'disk full',
  detail: 'pointer details',
  msg: 'backup failed',
};

const eventMeta: Event = {
  id: 'evt-1',
  title: 'Backup started',
  module: 'backup',
  origin: 'user',
  state: 'running',
  level: 'info',
  hadError: false,
  startedAt: '2026-01-01T10:00:00Z',
  updatedAt: '2026-01-01T10:00:00Z',
};

function page(items: LogLine[], extra: { hasMore?: boolean; nextCursor?: string } = {}) {
  return { items, hasMore: Boolean(extra.hasMore), nextCursor: extra.nextCursor ?? null };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.logs.list.mockResolvedValue(page([okLine, errorLine]));
  mocks.events.get.mockResolvedValue(eventMeta);
  mocks.events.list.mockResolvedValue({ items: [], hasMore: false });
});

describe('LogsPage – JSONL log workbench', () => {
  it('defaults to the diagnose level set, writes it back to the URL, and loads exactly once', async () => {
    renderPage();

    expect(await screen.findByRole('heading', { level: 1, name: 'Logs' })).toBeInTheDocument();
    expect(await screen.findByText('backup started')).toBeInTheDocument();
    expect(screen.getByText('backup failed')).toBeInTheDocument();

    await waitFor(() => expect(mocks.logs.list).toHaveBeenCalledTimes(1));
    expect(mocks.logs.list.mock.calls[0][0]).toMatchObject({ level: 'info,warning,error', limit: 200 });
    expect(mocks.logs.list.mock.calls[0][0].eventId).toBeUndefined();
    expect(mocks.logs.list.mock.calls[0][0].after).toBeUndefined();

    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('level=info%2Cwarning%2Cerror'));
    // No polling: the list is not fetched again by a timer.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(mocks.logs.list).toHaveBeenCalledTimes(1);
    // Cursor pagination shows no totals/page numbers.
    expect(screen.queryByText(/total|page 1/i)).not.toBeInTheDocument();
  });

  it('treats the URL as the source of truth for eventId/level filters and fetches from it', async () => {
    renderPage('/logs?eventId=evt-1&level=error');
    expect(await screen.findByText('backup started')).toBeInTheDocument();
    expect(mocks.logs.list).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'evt-1', level: 'error' }),
    );
    expect(await screen.findByText('Backup started')).toBeInTheDocument();
  });

  it('survives React StrictMode double-invoked effects and still loads the first page', async () => {
    // Development runs under <StrictMode>: mount → cleanup → mount. The
    // aborted first request must not leave the page stuck on its skeleton.
    renderPage('/logs', true);

    expect(await screen.findByText('backup started')).toBeInTheDocument();
    expect(screen.getByText('backup failed')).toBeInTheDocument();
    await waitFor(() => expect(mocks.logs.list).toHaveBeenCalled());
  });

  it('filters by eventId when clicking a row event id and returns the URL to the default level', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('backup started');

    const eventButtons = screen.getAllByRole('button', { name: 'evt-1' });
    await user.click(eventButtons[0]);

    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('eventId=evt-1'));
    await waitFor(() =>
      expect(mocks.logs.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ eventId: 'evt-1', level: 'info,warning,error' }),
      ),
    );
  });

  it('shows structured error fields in the row and opens a detail dialog without replacing the list', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('backup failed');

    const row = screen.getByText('backup failed').closest('tr') as HTMLElement;
    expect(within(row).getByText('E_BACKUP')).toBeInTheDocument();
    expect(within(row).getByText('disk full')).toBeInTheDocument();
    expect(within(row).getByText('pointer details')).toBeInTheDocument();

    const detailsButtons = screen.getAllByRole('button', { name: /^Details/ });
    await user.click(detailsButtons[1]);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { level: 2, name: 'Log detail' })).toBeInTheDocument();
    expect(within(dialog).getByText('E_BACKUP')).toBeInTheDocument();
    expect(within(dialog).getByText('disk full')).toBeInTheDocument();
    expect(within(dialog).getByText('pointer details')).toBeInTheDocument();
    expect(within(dialog).getByText('backup failed')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Copy message' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Download log line' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Filter to this event ID' })).toBeInTheDocument();
    // List stays mounted behind the dialog.
    expect(screen.getByText('backup started')).toBeInTheDocument();
  });

  it('loads older lines with the cursor and returns to the first page', async () => {
    const user = userEvent.setup();
    mocks.logs.list
      .mockResolvedValueOnce(page([okLine], { hasMore: true, nextCursor: 'after-1' }))
      .mockResolvedValueOnce(page([errorLine]))
      .mockResolvedValueOnce(page([okLine], { hasMore: true, nextCursor: 'after-1' }));
    renderPage();
    await screen.findByText('backup started');

    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Next' }));

    await waitFor(() => expect(mocks.logs.list).toHaveBeenCalledTimes(2));
    expect(mocks.logs.list.mock.calls[1][0]).toMatchObject({ after: 'after-1' });
    expect(await screen.findByText('backup failed')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Previous' }));
    await waitFor(() => expect(mocks.logs.list).toHaveBeenCalledTimes(3));
    expect(mocks.logs.list.mock.calls[2][0].after).toBeUndefined();
  });

  it('shows inline error with retry, then recovers to the log rows', async () => {
    const user = userEvent.setup();
    mocks.logs.list.mockRejectedValueOnce(new Error('log store unavailable')).mockResolvedValueOnce(page([okLine]));
    renderPage();

    expect(await screen.findByText('log store unavailable')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('backup started')).toBeInTheDocument();
  });

  it('shows the empty state when there are no lines', async () => {
    mocks.logs.list.mockResolvedValue(page([]));
    renderPage();
    expect(await screen.findByText('No log lines match the filters')).toBeInTheDocument();
  });

  it('navigates back to events preserving the from window', async () => {
    const user = userEvent.setup();
    renderPage('/logs?from=2026-01-01T00%3A00%3A00Z');
    await screen.findByText('backup started');
    await user.click(screen.getByRole('button', { name: 'Open events' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/events?from='));
  });

  it('gives both filters a visible label instead of relying on placeholders', async () => {
    renderPage();
    await screen.findByText('backup started');

    const filterbar = screen.getByRole('region', { name: 'Log filters' });
    expect(
      within(filterbar).getByText('Event ID', { selector: '.ui-field__label-text' }),
    ).toBeInTheDocument();
    expect(
      within(filterbar).getByText('Level', { selector: '.ui-field__label-text' }),
    ).toBeInTheDocument();
  });

  it('resolves a correlation deep link to an event id instead of filtering by the raw correlation id', async () => {
    mocks.events.list.mockResolvedValue({ items: [eventMeta], hasMore: false });
    renderPage('/logs?executionId=exec-1&level=info%2Cwarning%2Cerror');
    expect(await screen.findByText('backup started')).toBeInTheDocument();
    await waitFor(() => expect(mocks.events.list).toHaveBeenCalledWith(expect.objectContaining({ limit: 1, executionId: 'exec-1' })));
    await waitFor(() => expect(mocks.logs.list).toHaveBeenCalledWith(expect.objectContaining({ eventId: 'evt-1' })));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('eventId=evt-1'));
    expect(screen.getByTestId('location')).toHaveTextContent('executionId=exec-1');
    expect(await screen.findByText('Related execution: exec-1')).toBeInTheDocument();
    expect(screen.queryByText('Resolving logs for this operation.')).not.toBeInTheDocument();
  });

  it('clears only the correlation filters and keeps the event id filter', async () => {
    const user = userEvent.setup();
    renderPage('/logs?eventId=evt-1&operationId=op-1&level=info%2Cwarning%2Cerror');
    await screen.findByText('backup started');
    expect(await screen.findByText('Related operation: op-1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear resource filters' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('eventId=evt-1'));
    expect(screen.getByTestId('location')).not.toHaveTextContent('operationId');
    expect(screen.getByTestId('location')).not.toHaveTextContent('executionId');
    expect(mocks.logs.list).toHaveBeenLastCalledWith(expect.objectContaining({ eventId: 'evt-1' }));
  });
});
