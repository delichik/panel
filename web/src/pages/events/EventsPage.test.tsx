// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { useSessionStore } from '@/stores/session';
import type { Event } from '@/types/events';
import EventsPage from './EventsPage';

const mocks = vi.hoisted(() => ({
  events: {
    list: vi.fn(),
    get: vi.fn(),
    export: vi.fn(),
  },
  saveBlobDownload: vi.fn(),
}));

vi.mock('@/api/events', () => ({ eventsApi: mocks.events }));
vi.mock('@/api/download', () => ({ saveBlobDownload: mocks.saveBlobDownload }));

const ALL_PERMISSIONS = ['events.export', 'settings.manage'];

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function renderPage(initialEntry = '/events') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <ToastProvider>
        <EventsPage />
        <LocationProbe />
      </ToastProvider>
    </MemoryRouter>,
  );
}

const okEvent: Event = {
  id: 'e-ok',
  title: 'Backup completed',
  summary: 'Backup completed successfully',
  module: 'backup',
  origin: 'user',
  state: 'succeeded',
  level: 'info',
  hadError: false,
  startedAt: '2026-01-01T10:00:00Z',
  finishedAt: '2026-01-01T10:01:00Z',
  updatedAt: '2026-01-01T10:01:00Z',
};

const failedEvent: Event = {
  id: 'e-fail',
  title: 'Restore failed',
  summary: 'Disk full while restoring',
  module: 'restore',
  origin: 'system',
  state: 'failed',
  level: 'error',
  hadError: true,
  operationId: 'op-1',
  executionId: 'ex-1',
  startedAt: '2026-01-01T11:00:00Z',
  finishedAt: '2026-01-01T11:02:00Z',
  updatedAt: '2026-01-01T11:02:00Z',
};

function page(items: Event[], extra: { hasMore?: boolean; nextCursor?: string | null } = {}) {
  return { items, hasMore: Boolean(extra.hasMore), nextCursor: extra.nextCursor ?? null };
}

beforeEach(() => {
  vi.clearAllMocks();
  useSessionStore.setState({ permissions: [...ALL_PERMISSIONS] });
  mocks.events.list.mockResolvedValue(page([okEvent, failedEvent]));
  mocks.events.get.mockResolvedValue(failedEvent);
  mocks.saveBlobDownload.mockResolvedValue(undefined);
  mocks.events.export.mockResolvedValue({ blob: new Blob(['{}']), filename: 'events.json' });
});

describe('EventsPage – intent records workbench', () => {
  it('loads once with the 24h default window, writes it back to the URL, and renders real title + summary + state', async () => {
    renderPage();

    expect(await screen.findByRole('heading', { level: 1, name: 'Events' })).toBeInTheDocument();
    expect(await screen.findByText('Backup completed')).toBeInTheDocument();
    expect(screen.getByText('Backup completed successfully')).toBeInTheDocument();
    expect(screen.getByText('Restore failed')).toBeInTheDocument();
    expect(screen.getByText('Disk full while restoring')).toBeInTheDocument();

    await waitFor(() => expect(mocks.events.list).toHaveBeenCalledTimes(1));
    const call = mocks.events.list.mock.calls[0][0];
    expect(call).toMatchObject({ limit: 50 });
    expect(typeof call.from).toBe('string');
    expect(call.cursor).toBeUndefined();

    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('from='));
    expect(screen.getByTestId('location')).toHaveTextContent('from=' + encodeURIComponent(call.from));
    // No polling: after several timer turns the list is still only fetched once.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(mocks.events.list).toHaveBeenCalledTimes(1);
  });

  it('opens the detail dialog from the URL, keeps the list mounted, and shows paired logs entries', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('Restore failed');
    const detailsButtons = screen.getAllByRole('button', { name: /^Details/ });
    expect(detailsButtons).toHaveLength(2);
    await user.click(detailsButtons[1]);

    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('eventId=e-fail'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { level: 2, name: 'Restore failed' })).toBeInTheDocument();
    expect(within(dialog).getByText('Disk full while restoring')).toBeInTheDocument();
    expect(within(dialog).getByText('op-1')).toBeInTheDocument();
    expect(within(dialog).getByText('ex-1')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Coordination process logs' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Execution evidence logs' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'View logs' })).toBeInTheDocument();
    // The list behind the modal is still in the document.
    expect(screen.getByText('Backup completed')).toBeInTheDocument();
    // The old page's forbidden sections are not invented here.
    expect(within(dialog).queryByText(/steps/i)).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/timeline/i)).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.getByTestId('location')).not.toHaveTextContent('eventId'));
  });

  it('deep-links directly to a detail via eventId and fetches the record when it is not on the page', async () => {
    mocks.events.list.mockResolvedValue(page([okEvent]));
    mocks.events.get.mockResolvedValue(failedEvent);
    renderPage('/events?eventId=e-fail');

    const dialog = await screen.findByRole('dialog');
    await waitFor(() =>
      expect(within(dialog).getByRole('heading', { level: 2, name: 'Restore failed' })).toBeInTheDocument(),
    );
    expect(mocks.events.get).toHaveBeenCalledWith('e-fail');
  });

  it('uses a switch for "Needs attention" and refetches with hadError without clearing the previous rows', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Restore failed');

    const attention = screen.getByRole('switch', { name: 'Needs attention' });
    expect(attention).not.toBeChecked();
    await user.click(attention);

    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('hadError=true'),
    );
    await waitFor(() => expect(mocks.events.list).toHaveBeenCalledTimes(2));
    expect(mocks.events.list.mock.calls[1][0]).toMatchObject({ hadError: 'true' });
    // Refreshing keeps the current rows visible until the response arrives.
    expect(screen.getByText('Restore failed')).toBeInTheDocument();
  });

  it('shows an inline error with retry that recovers, never a fake empty list', async () => {
    const user = userEvent.setup();
    mocks.events.list.mockRejectedValueOnce(new Error('events backend exploded')).mockResolvedValueOnce(page([okEvent]));
    renderPage();

    expect(await screen.findByText('events backend exploded')).toBeInTheDocument();
    expect(screen.getByText('Unable to load data.')).toBeInTheDocument();
    expect(screen.queryByText('No events in this range')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Backup completed')).toBeInTheDocument();
    expect(mocks.events.list).toHaveBeenCalledTimes(2);
  });

  it('pages forward and back with cursors, keeping the URL in sync', async () => {
    const user = userEvent.setup();
    mocks.events.list
      .mockResolvedValueOnce(page([okEvent], { hasMore: true, nextCursor: 'cursor-2' }))
      .mockResolvedValueOnce(page([failedEvent]))
      .mockResolvedValueOnce(page([okEvent], { hasMore: true, nextCursor: 'cursor-2' }));
    renderPage();
    await screen.findByText('Backup completed');

    const next = screen.getByRole('button', { name: 'Next' });
    expect(next).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    await user.click(next);

    await waitFor(() => expect(mocks.events.list).toHaveBeenCalledTimes(2));
    expect(mocks.events.list.mock.calls[1][0]).toMatchObject({ cursor: 'cursor-2' });
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('cursor=cursor-2'));
    expect(await screen.findByText('Restore failed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Previous' }));
    await waitFor(() => expect(mocks.events.list).toHaveBeenCalledTimes(3));
    expect(mocks.events.list.mock.calls[2][0].cursor).toBeUndefined();
    await waitFor(() => expect(screen.getByTestId('location')).not.toHaveTextContent('cursor='));
    // Cursor pagination must not show page numbers or totals.
    expect(screen.queryByText(/page 1|of \d+|total/i)).not.toBeInTheDocument();
  });

  it('exports the current filters through the events export endpoint, and hides management actions without permission', async () => {
    const user = userEvent.setup();
    renderPage('/events?state=failed&level=error');
    await screen.findByText('Restore failed');

    expect(screen.getByRole('button', { name: 'Event settings' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Export logs' }));
    await waitFor(() => expect(mocks.events.export).toHaveBeenCalledTimes(1));
    expect(mocks.events.export.mock.calls[0][0]).toMatchObject({ state: 'failed', level: 'error', limit: 50 });
    expect(mocks.saveBlobDownload).toHaveBeenCalledWith({ blob: expect.any(Blob), filename: 'events.json' });
  });

  it('hides export and settings when the user lacks permission', async () => {
    useSessionStore.setState({ permissions: [] });
    renderPage();
    await screen.findByText('Restore failed');
    expect(screen.queryByRole('button', { name: 'Export logs' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Event settings' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
  });

  it('gives every filter a visible label and folds the low-frequency filters behind a toggle', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Backup completed');

    const filterbar = screen.getByRole('region', { name: 'Event filters' });
    for (const label of ['Search', 'Level', 'Origin', 'Module', 'State', 'From', 'To']) {
      expect(within(filterbar).getByText(label, { selector: '.ui-field__label-text' })).toBeInTheDocument();
    }
    expect(within(filterbar).getByRole('switch', { name: 'Needs attention' })).toBeInTheDocument();

    const toggle = within(filterbar).getByRole('button', { name: 'Filters' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById('ev-more-filters')).not.toHaveClass('is-open');

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveTextContent('Hide filters');
    expect(toggle).toHaveAttribute('aria-controls', 'ev-more-filters');
    expect(document.getElementById('ev-more-filters')).toHaveClass('is-open');
  });

  it('keeps a retained-error success summary in warning tone instead of danger', async () => {
    mocks.events.list.mockResolvedValue(
      page([
        okEvent,
        { ...okEvent, id: 'e-warn', title: 'Completed with retries', summary: 'Retried once then succeeded', hadError: true },
        failedEvent,
      ]),
    );
    renderPage();

    const warningSummary = await screen.findByText('Retried once then succeeded');
    expect(warningSummary).toHaveClass('is-warning');
    expect(warningSummary).not.toHaveClass('is-failure');
    expect(screen.getByText('Disk full while restoring')).toHaveClass('is-failure');
    const cleanSummary = screen.getByText('Backup completed successfully');
    expect(cleanSummary).not.toHaveClass('is-warning');
    expect(cleanSummary).not.toHaveClass('is-failure');
  });
});
