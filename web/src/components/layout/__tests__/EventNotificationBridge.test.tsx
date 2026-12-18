// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventNotification, EventNotificationPage } from '@/types/notifications';

/**
 * Event notification bridge tests (UI-SHELL-065).
 *
 * The bridge is the only non-dialog feedback path for background/process work:
 * it long-polls the notification hub and surfaces start/success/failure states
 * as top-right toasts. These tests pin the long-poll contract that must not
 * regress into busy polling, history replay, or error-toast fallbacks.
 */

type Responder =
  | EventNotificationPage
  | ((after: number, wait: number, signal?: AbortSignal) => Promise<EventNotificationPage>);

const waitMock = vi.fn();
vi.mock('@/api/notifications', () => ({
  NOTIFICATION_WAIT_SECONDS: 20,
  notificationsApi: {
    wait: (...args: unknown[]) => waitMock(...args),
  },
}));

const navigateToMock = vi.fn();
vi.mock('@/app/navigation', () => ({
  navigateTo: (...args: unknown[]) => navigateToMock(...args),
}));

import EventNotificationBridge from '../EventNotificationBridge';
import { dismissErrorDialog, ErrorDialogHost } from '@/components/ui/errorDialog';
import { ToastProvider } from '@/components/ui/Toast';

function notification(seq: number, overrides: Partial<EventNotification> = {}): EventNotification {
  return {
    seq,
    eventId: `evt-${seq}`,
    module: 'applications',
    title: `Event ${seq}`,
    level: 'info',
    hadError: false,
    updatedAt: '2026-11-19T00:00:00Z',
    ...overrides,
  };
}

function page(items: EventNotification[], cursor: number): EventNotificationPage {
  return { items, cursor };
}

/** Answer successive `wait()` calls: the last responder repeats forever. */
function respondWith(...responders: Responder[]) {
  if (responders.length === 0) throw new Error('respondWith needs at least one responder');
  let index = 0;
  waitMock.mockImplementation((after: number, wait: number, signal?: AbortSignal) => {
    const responder = responders[Math.min(index, responders.length - 1)];
    index += 1;
    if (typeof responder === 'function') return responder(after, wait, signal);
    return Promise.resolve(responder);
  });
}

function renderBridge() {
  return render(
    <ToastProvider>
      <ErrorDialogHost>
        <EventNotificationBridge />
      </ErrorDialogHost>
    </ToastProvider>,
  );
}

/** Let pending microtasks (resolved `wait()` promises) settle at the current fake time. */
async function settle() {
  for (let index = 0; index < 4; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

/** Advance fake time (including timers due at exactly 0ms) and settle promises. */
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle();
}

const callsAfter = () => waitMock.mock.calls.map((call) => call[0]);

describe('EventNotificationBridge', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    setVisibility('visible');
    respondWith(page([], 0));
  });

  afterEach(() => {
    act(() => {
      dismissErrorDialog();
    });
    vi.clearAllTimers();
    vi.useRealTimers();
    setVisibility('visible');
  });

  it('uses the first wait(0) only as a baseline and never replays history', async () => {
    // A real hub answers after=0 immediately with the current cursor and no history.
    // Even a misbehaving server that echoes items must not surface them.
    respondWith(
      page([notification(1, { title: 'Historical deploy' }), notification(2, { title: 'Historical failure', state: 'failed' })], 7),
      page([], 7),
      page([], 7),
    );

    renderBridge();
    await settle();

    expect(callsAfter()).toEqual([0]);
    expect(waitMock.mock.calls[0]?.[1]).toBe(20);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // The baseline batch leads to the next round with the baseline cursor (7);
    // its empty fast response is then padded to the 1s idle floor.
    await advance(999);
    expect(callsAfter()).toEqual([0, 7]);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    await advance(1);
    expect(callsAfter()).toEqual([0, 7, 7]);
  });

  it('delivers incremental notifications with localized state and the logs deep link', async () => {
    respondWith(
      page([], 7),
      page([notification(8, { eventId: 'evt-deploy', title: 'Deploying billing', module: 'applications', state: 'running' })], 8),
      page([], 8),
      page([], 8),
    );

    renderBridge();
    await settle();

    // First round only took the baseline; the empty answer waits for the 1s floor.
    expect(callsAfter()).toEqual([0]);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    await advance(1000);
    expect(callsAfter()).toEqual([0, 7]);

    const toast = screen.getByRole('status');
    expect(toast).toHaveTextContent('Deploying billing');
    expect(toast).toHaveClass('ui-toast--info');
    // State label resolves through i18n (a non-empty localized label, never the raw key).
    expect(toast.textContent).not.toContain('activity.state.running');
    expect(toast.textContent).toMatch(/运行|Running|running/);

    // A data-bearing batch polls again immediately with the new cursor.
    await advance(1);
    expect(callsAfter()).toEqual([0, 7, 8]);

    fireEvent.click(screen.getByRole('button', { name: /View logs|查看日志|查看/i }));
    expect(navigateToMock).toHaveBeenCalledTimes(1);
    expect(String(navigateToMock.mock.calls[0]?.[0])).toContain('eventId=evt-deploy');
  });

  it('updates the same event bubble in place for its terminal state', async () => {
    respondWith(
      page([], 7),
      page([notification(8, { eventId: 'evt-same', title: 'Deploying billing', state: 'running' })], 8),
      page([notification(9, { eventId: 'evt-same', title: 'Deploying billing', state: 'succeeded' })], 9),
      page([], 9),
      page([], 9),
    );

    renderBridge();
    await settle();
    await advance(1000);

    let toasts = screen.getAllByRole('status');
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toHaveClass('ui-toast--info');

    await advance(1);
    expect(callsAfter()).toEqual([0, 7, 8]);
    toasts = screen.getAllByRole('status');
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toHaveClass('ui-toast--success');
    expect(toasts[0]).toHaveTextContent('Deploying billing');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('maps failed and cancelled states to their semantic tones without opening error dialogs', async () => {
    respondWith(
      page([], 7),
      page([
        notification(8, { eventId: 'evt-fail', title: 'Backup failed', state: 'failed' }),
        notification(9, { eventId: 'evt-cancel', title: 'Deploy cancelled', state: 'cancelled' }),
      ], 9),
      page([], 9),
      page([], 9),
    );

    renderBridge();
    await settle();
    await advance(1000);

    // Failed/cancelled process events are assertive alerts, not blocking dialogs.
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(2);
    const failed = alerts.find((node) => node.textContent?.includes('Backup failed'));
    const cancelled = alerts.find((node) => node.textContent?.includes('Deploy cancelled'));
    expect(failed).toHaveClass('ui-toast--danger');
    expect(failed).toHaveTextContent('Failed');
    expect(failed).toHaveTextContent(/View logs|查看日志/);
    expect(cancelled).toHaveClass('ui-toast--warning');
    expect(cancelled).toHaveTextContent('Cancelled');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    // Notifications never become blocking dialogs; there is no dialog role.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('deduplicates by seq and keeps one bubble for start and terminal milestones', async () => {
    respondWith(
      page([], 7),
      page([notification(8, { eventId: 'evt-dup', title: 'Deploying billing', state: 'running' })], 8),
      page([
        // Replayed duplicate of seq 8 must be ignored.
        notification(8, { eventId: 'evt-dup', title: 'Deploying billing', state: 'running' }),
        notification(9, { eventId: 'evt-dup', title: 'Deploying billing', state: 'succeeded' }),
      ], 9),
      page([], 9),
      page([], 9),
    );

    renderBridge();
    await settle();
    await advance(1000);
    await advance(1);

    const toasts = screen.getAllByRole('status');
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toHaveClass('ui-toast--success');
    expect(callsAfter()).toEqual([0, 7, 8]);

    // The follow-up empty round (after=9) is padded to the 1s floor; the
    // earlier data-bearing rounds did not busy-poll.
    await advance(1);
    expect(callsAfter()).toEqual([0, 7, 8, 9]);
    await advance(999);
    expect(callsAfter()).toEqual([0, 7, 8, 9]);
    await advance(1);
    expect(callsAfter()).toEqual([0, 7, 8, 9, 9]);
  });

  it('pauses new polls while the page is hidden and resumes with the cursor when visible', async () => {
    let release: ((value: EventNotificationPage) => void) | null = null;
    respondWith(
      page([], 7),
      () => new Promise<EventNotificationPage>((resolve) => {
        release = resolve;
      }),
      page([], 8),
    );

    renderBridge();
    await settle();
    await advance(1000);
    // Second round is in flight (after=7) and parked on the long poll.
    expect(callsAfter()).toEqual([0, 7]);

    // Go hidden while in flight; let the in-flight request settle with a new item.
    setVisibility('hidden');
    await act(async () => {
      release?.(page([notification(8, { eventId: 'evt-hidden', title: 'Deploy finished', state: 'success' })], 8));
      await Promise.resolve();
    });
    await advance(5000);
    // No new poll may start while hidden; the in-flight response itself is still shown.
    expect(callsAfter()).toEqual([0, 7]);
    expect(screen.getByRole('status')).toHaveTextContent('Deploy finished');

    setVisibility('visible');
    await advance(1);
    expect(callsAfter()).toEqual([0, 7, 8]);
  });

  it('does not poll while hidden on mount and surfaces nothing when the hub is down', async () => {
    setVisibility('hidden');
    renderBridge();
    await settle();
    expect(waitMock).not.toHaveBeenCalled();

    // Visible again: the first round is issued immediately.
    respondWith(page([], 3));
    setVisibility('visible');
    await advance(1);
    expect(callsAfter()).toEqual([0]);

    // Fail the next round: retry only after the 5s backoff, silently.
    let failuresLeft = 1;
    waitMock.mockImplementation((after: number) => {
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        return Promise.reject(Object.assign(new Error('hub down'), { code: 'network_error' }));
      }
      return Promise.resolve(page([], after));
    });
    await advance(1000);
    expect(callsAfter()).toEqual([0, 3]);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // The baseline round was issued at t=1s and the failing round 999ms later
    // (t≈1s): a 5s backoff means the retry is not due before t≈6s.
    await advance(4998);
    expect(callsAfter()).toEqual([0, 3]);
    await advance(2);
    expect(callsAfter()).toEqual([0, 3, 3]);
  });

  it('aborts the in-flight long poll and clears timers on unmount', async () => {
    let capturedSignal: AbortSignal | undefined;
    respondWith(
      (_after, _wait, signal) => {
        capturedSignal = signal;
        return new Promise<EventNotificationPage>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      },
    );

    const { unmount } = renderBridge();
    await settle();
    expect(waitMock).toHaveBeenCalledTimes(1);
    expect(capturedSignal?.aborted).toBe(false);

    unmount();
    expect(capturedSignal?.aborted).toBe(true);
    await settle();

    // No timers remain that would issue another round after unmount.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(waitMock).toHaveBeenCalledTimes(1);
  });

  it('ignores AbortError without scheduling a retry', async () => {
    respondWith(
      page([], 4),
      () => Promise.reject(new DOMException('Aborted', 'AbortError')),
    );

    renderBridge();
    await settle();
    expect(waitMock).toHaveBeenCalledTimes(1);

    // Second (idle) round begins at the 1s floor and is aborted by the client.
    await advance(1000);
    expect(waitMock).toHaveBeenCalledTimes(2);

    // AbortError is silent: no toast/dialog and no 5s retry scheduled.
    await advance(10_000);
    expect(waitMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('drops debug-level process notifications even if the hub sends them', async () => {
    respondWith(
      page([], 1),
      page([
        notification(2, { eventId: 'evt-debug', title: 'Routine agent check', level: 'debug' }),
        notification(3, { eventId: 'evt-info', title: 'Visible deploy', level: 'info', state: 'running' }),
      ], 3),
      page([], 3),
      page([], 3),
    );

    renderBridge();
    await settle();
    await advance(1000);

    const toasts = screen.getAllByRole('status');
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toHaveTextContent('Visible deploy');
    expect(screen.queryByText('Routine agent check')).not.toBeInTheDocument();
  });
});
