import { useCallback, useEffect, useRef, useState } from 'react';
import { debugApi, type ClearRuntimeDataStatus } from '@/api/debug';

/** sessionStorage marker that lets a reload notice an unconfirmed cleanup. */
export const CLEANUP_PENDING_KEY = 'panel.debug.pendingCleanup';
/** Status poll cadence while a cleanup run is active. */
export const CLEANUP_POLL_DELAY_MS = 1500;
/** First retry delay after a status query fails; doubles up to the cap below. */
export const CLEANUP_RETRY_BASE_MS = 5000;
export const CLEANUP_RETRY_MAX_MS = 30000;
/** Deadline for a single status request; a hung request still ends in a retry. */
export const CLEANUP_REQUEST_DEADLINE_MS = 15000;

export interface RuntimeCleanupState {
  status: ClearRuntimeDataStatus | null;
  checking: boolean;
  submitting: boolean;
  checked: boolean;
  queryFailed: boolean;
  resultMissing: boolean;
}

export interface UseRuntimeCleanupOptions {
  /** Called once when a run this page started reaches a terminal state. */
  onTerminal: (result: ClearRuntimeDataStatus) => void;
  /** Called when the POST itself fails (outcome unknown, never retried automatically). */
  onRequestError: (error: unknown) => void;
}

export interface RuntimeCleanupController extends RuntimeCleanupState {
  running: boolean;
  /** Confirmation is ticked and nothing is in flight or blocking. */
  canStart: boolean;
  setChecked: (checked: boolean) => void;
  refresh: () => Promise<void>;
  start: () => Promise<boolean>;
}

function readPending(): string | null {
  try {
    return window.sessionStorage.getItem(CLEANUP_PENDING_KEY);
  } catch {
    return null;
  }
}

function rememberPending(runId: string): void {
  try {
    if (runId) window.sessionStorage.setItem(CLEANUP_PENDING_KEY, runId);
    else window.sessionStorage.removeItem(CLEANUP_PENDING_KEY);
  } catch {
    // Storage unavailable: the in-memory pendingRun ref still tracks this page's run.
  }
}

/**
 * Runtime cleanup lifecycle:
 * - GET the latest status on mount and whenever the tab becomes visible.
 * - Poll every 1.5s while a run is active; back off 5s → 30s after failed queries.
 * - Never re-POST automatically; an unconfirmed POST leaves a session marker and
 *   an idle status from that marker is reported as unconfirmed, not success.
 */
export function useRuntimeCleanup(options: UseRuntimeCleanupOptions): RuntimeCleanupController {
  const [state, setState] = useState<RuntimeCleanupState>({
    status: null,
    checking: false,
    submitting: false,
    checked: false,
    queryFailed: false,
    resultMissing: false,
  });

  const optionsRef = useRef(options);
  optionsRef.current = options;

  const stateRef = useRef(state);
  const disposedRef = useRef(false);
  const pollTimerRef = useRef<number | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const failuresRef = useRef(0);
  const pendingRunRef = useRef<string | null>(readPending());

  const patch = useCallback((partial: Partial<RuntimeCleanupState>) => {
    stateRef.current = { ...stateRef.current, ...partial };
    setState(stateRef.current);
  }, []);

  const stopTimer = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const refreshRef = useRef<() => Promise<void>>(async () => undefined);

  /** Arm the next status poll; hidden tabs keep the timer disarmed. */
  const schedule = useCallback(
    (delay: number) => {
      stopTimer();
      if (disposedRef.current || document.visibilityState === 'hidden') return;
      pollTimerRef.current = window.setTimeout(() => {
        pollTimerRef.current = null;
        void refreshRef.current();
      }, delay);
    },
    [stopTimer],
  );

  /** Apply a status response and decide what to do next. */
  const accept = useCallback(
    (next: ClearRuntimeDataStatus) => {
      const pending = pendingRunRef.current;
      const wasPending = Boolean(pending);
      const sameRun = pending === 'pending' || pending === next.runId;
      const resultMissing = next.status === 'idle' && wasPending;

      patch({
        status: next,
        checked: true,
        queryFailed: false,
        resultMissing,
      });
      failuresRef.current = 0;

      if (next.running) {
        rememberPending(next.runId || 'pending');
        pendingRunRef.current = next.runId || 'pending';
        schedule(CLEANUP_POLL_DELAY_MS);
        return;
      }

      stopTimer();
      if (next.status === 'succeeded' || next.status === 'failed') {
        rememberPending('');
        pendingRunRef.current = null;
        if (wasPending && sameRun) optionsRef.current.onTerminal(next);
      }
    },
    [patch, schedule, stopTimer],
  );

  /** Issue one status query with a deadline; the controller aborts on unmount. */
  const queryStatus = useCallback(async (): Promise<ClearRuntimeDataStatus> => {
    const controller = new AbortController();
    controllerRef.current = controller;
    const deadline = window.setTimeout(() => controller.abort(), CLEANUP_REQUEST_DEADLINE_MS);
    try {
      return await debugApi.clearRuntimeDataStatus(controller.signal);
    } finally {
      window.clearTimeout(deadline);
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  }, []);

  const refresh = useCallback(async () => {
    if (disposedRef.current || stateRef.current.checking || stateRef.current.submitting) return;
    patch({ checking: true });
    stopTimer();
    try {
      const next = await queryStatus();
      if (disposedRef.current) return;
      accept(next);
    } catch {
      if (disposedRef.current) return;
      failuresRef.current += 1;
      patch({ queryFailed: true });
      const delay = Math.min(
        CLEANUP_RETRY_BASE_MS * 2 ** Math.max(failuresRef.current - 1, 0),
        CLEANUP_RETRY_MAX_MS,
      );
      schedule(delay);
    } finally {
      if (!disposedRef.current) patch({ checking: false });
    }
  }, [accept, patch, queryStatus, schedule, stopTimer]);

  refreshRef.current = refresh;

  /** POST once; never retried here. Returns whether the request was accepted. */
  const start = useCallback(async (): Promise<boolean> => {
    const current = stateRef.current;
    const blocking = Boolean(current.status?.running);
    const canStart =
      current.checked && !current.queryFailed && !blocking && !current.submitting && !current.checking;
    if (!canStart) return false;
    stopTimer();
    patch({ submitting: true, resultMissing: false });
    rememberPending('pending');
    pendingRunRef.current = 'pending';
    let accepted = false;
    try {
      const controller = new AbortController();
      controllerRef.current = controller;
      const deadline = window.setTimeout(() => controller.abort(), CLEANUP_REQUEST_DEADLINE_MS);
      let next: ClearRuntimeDataStatus;
      try {
        next = await debugApi.clearRuntimeData(controller.signal);
      } finally {
        window.clearTimeout(deadline);
        if (controllerRef.current === controller) controllerRef.current = null;
      }
      if (!disposedRef.current) {
        accept(next);
        accepted = true;
      }
    } catch (error) {
      if (!disposedRef.current) {
        patch({ queryFailed: true });
        optionsRef.current.onRequestError(error);
      }
    } finally {
      if (!disposedRef.current) patch({ submitting: false });
    }
    if (!accepted && !disposedRef.current) {
      // The POST outcome is unknown: fall back to a single status GET.
      await refreshRef.current();
    }
    return accepted;
  }, [accept, patch, stopTimer]);

  useEffect(() => {
    disposedRef.current = false;
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        stopTimer();
        return;
      }
      failuresRef.current = 0;
      void refreshRef.current();
    };
    void refreshRef.current();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      disposedRef.current = true;
      stopTimer();
      controllerRef.current?.abort();
      controllerRef.current = null;
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [stopTimer]);

  const running = Boolean(state.status?.running);

  return {
    ...state,
    running,
    canStart: state.checked && !state.queryFailed && !running && !state.submitting && !state.checking,
    setChecked: useCallback(
      (checked: boolean) => {
        patch({ checked });
      },
      [patch],
    ),
    refresh,
    start,
  };
}

export default useRuntimeCleanup;
