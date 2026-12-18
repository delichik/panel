import { useEffect, useRef } from 'react';
import { eventsPath } from '@/api/activityReference';
import { notificationsApi, NOTIFICATION_WAIT_SECONDS } from '@/api/notifications';
import { useToast, type ToastTone } from '@/components/ui';
import { useI18n } from '@/i18n';
import { navigateTo } from '@/app/navigation';
import type { EventNotification, EventNotificationPage } from '@/types/notifications';

const POLL_WAIT_SECONDS = NOTIFICATION_WAIT_SECONDS;
const RETRY_DELAY_MS = 5000;
/** Pad empty fast responses so a mock never turns the long poll into a busy loop. */
const MIN_IDLE_INTERVAL_MS = 1000;

/** Event state → notification tone; unknown/empty states fall back to info. */
const STATE_TONES: Record<string, ToastTone> = {
  queued: 'info',
  running: 'info',
  succeeded: 'success',
  success: 'success',
  failed: 'danger',
  failure: 'danger',
  cancelled: 'warning',
  superseded: 'warning',
  partial: 'warning',
  partial_success: 'warning',
};

function pageVisible() {
  return typeof document === 'undefined' || document.visibilityState === 'visible';
}

function isAbortError(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  // An aborted long poll is a normal lifecycle event (unmount, logout, hidden
  // tab): it must stay silent and never trigger the failure backoff. The API
  // client reports external aborts as `request_aborted`; a raw AbortError from
  // the transport is recognised by name as well (across realms, where
  // `instanceof DOMException` can be false).
  const candidate = error as { name?: unknown; code?: unknown };
  if (candidate.code === 'request_aborted') return true;
  return candidate.name === 'AbortError';
}

/**
 * Event notification bridge: only backend process events (deployments, tasks,
 * certificates, backups…) become top-right toasts for their start/success/fail
 * transitions. HTTP failures never toast or open a dialog here.
 *
 * Long-poll contract (UI-SHELL-065):
 * - the first `wait(0)` only establishes the baseline cursor, never replays history;
 * - subsequent `wait(cursor)` rounds reuse the server cursor;
 * - polling pauses while the page is hidden and resumes when visible;
 * - mounted inside AppShell, so the login page never polls;
 * - failures back off silently for 5s; unmount/logout aborts.
 */
export default function EventNotificationBridge() {
  const { t } = useI18n();
  const toast = useToast();
  const tRef = useRef(t);
  tRef.current = t;
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const stoppedRef = useRef(false);
  const controllerRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const inFlightRef = useRef(false);
  const baselineLoadedRef = useRef(false);
  const cursorRef = useRef(0);
  const seenSeqsRef = useRef<Set<number>>(new Set());

  function localizedState(state?: string) {
    if (!state) return '';
    const key = `activity.state.${state}`;
    const label = tRef.current(key);
    return label === key ? state : label;
  }

  function deliver(notification: EventNotification) {
    if (!notification || typeof notification.seq !== 'number') return;
    // Defensive drop: routine debug-level process events never become toasts
    // (UI-SHELL-065), even if an older Panel or a buggy hub still publishes them.
    if ((notification.level ?? '').toLowerCase() === 'debug') return;
    const seen = seenSeqsRef.current;
    if (seen.has(notification.seq)) return;
    seen.add(notification.seq);
    if (seen.size > 1024) {
      const oldest = seen.values().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }

    const title = notification.title?.trim() || notification.eventId;
    if (!title) return;
    const stateLabel = localizedState(notification.state);

    toastRef.current.notify({
      key: notification.eventId || undefined,
      title,
      message: stateLabel || undefined,
      tone: notification.state ? (STATE_TONES[notification.state] ?? 'info') : 'info',
      // Process events are non-blocking notices: a failed deployment/backup must
      // not steal focus with a modal error dialog (UI-SHELL-065).
      eventNotice: true,
      action: notification.eventId
        ? {
            label: tRef.current('eventsPage.viewLogs'),
            onClick: () => {
              navigateTo(eventsPath({ eventId: notification.eventId }));
            },
          }
        : undefined,
    });
  }

  function scheduleNext(delay: number) {
    if (stoppedRef.current) return;
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = undefined;
      void poll();
    }, delay);
  }

  function nextRoundDelay(page: EventNotificationPage, elapsedMs: number) {
    if ((page.items?.length ?? 0) > 0) return 0;
    return elapsedMs < MIN_IDLE_INTERVAL_MS ? MIN_IDLE_INTERVAL_MS - elapsedMs : 0;
  }

  async function poll() {
    if (stoppedRef.current || inFlightRef.current || !pageVisible()) return;
    const signal = controllerRef.current?.signal;
    if (!signal) return;
    inFlightRef.current = true;
    const startedAt = Date.now();
    try {
      const page = await notificationsApi.wait(baselineLoadedRef.current ? cursorRef.current : 0, POLL_WAIT_SECONDS, signal);
      const elapsed = Date.now() - startedAt;
      if (stoppedRef.current) return;
      if (typeof page.cursor === 'number') cursorRef.current = page.cursor;
      if (!baselineLoadedRef.current) {
        // First round only takes the baseline: never push history.
        baselineLoadedRef.current = true;
        scheduleNext(nextRoundDelay(page, elapsed));
        return;
      }
      for (const notification of page.items ?? []) deliver(notification);
      scheduleNext(nextRoundDelay(page, elapsed));
    } catch (error) {
      if (stoppedRef.current || isAbortError(error)) return;
      scheduleNext(RETRY_DELAY_MS);
    } finally {
      inFlightRef.current = false;
    }
  }

  function onVisibilityChange() {
    if (stoppedRef.current || !pageVisible()) return;
    if (!inFlightRef.current && timerRef.current === undefined) scheduleNext(0);
  }

  useEffect(() => {
    stoppedRef.current = false;
    const controller = new AbortController();
    controllerRef.current = controller;
    document.addEventListener('visibilitychange', onVisibilityChange);
    void poll();

    return () => {
      stoppedRef.current = true;
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      controller.abort();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, []);

  return <span hidden aria-hidden="true" />;
}
