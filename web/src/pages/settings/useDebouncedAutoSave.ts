import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/** Debounce window required by UI-SET-014. */
export const AUTO_SAVE_DELAY = 500;
/** How long the `saved` confirmation stays visible before returning to `idle`. */
export const AUTO_SAVE_SAVED_VISIBLE_MS = 2000;

export type AutoSaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'invalid' | 'error';

export interface AutoSaveStatusLabels {
  saving: string;
  saved: string;
  failed: string;
  invalid: string;
  retry: string;
}

export interface AutoSaveSavedMeta {
  /** True when the user changed the draft again while the request was in flight. */
  queued: boolean;
}

export interface DebouncedAutoSaveOptions<P, R> {
  save: (payload: P) => Promise<R>;
  onSaved?: (result: R, payload: P, meta: AutoSaveSavedMeta) => void;
  onFailed?: (error: unknown, payload: P) => void;
}

export interface DebouncedAutoSaveController<P> {
  status: AutoSaveState;
  /** Schedule a save. `collect` returns `null` when local validation fails. */
  schedule: (collect: () => P | null) => void;
  /** Send the pending (or failed) draft immediately; retry entry for `error`. */
  flush: () => Promise<void>;
  /** Drop timers and pending drafts; an in-flight response is ignored. */
  cancel: () => void;
  /** Unmount: flush pending modifications fire-and-forget. */
  dispose: () => void;
}

/**
 * Per-section auto-save controller (UI-SET-014 / SM-05).
 *
 * - 500ms debounce; every new input cancels the old timer and restarts it.
 * - At most one request in flight per section. Changes made while a request is
 *   running are queued and only start a fresh 500ms debounce once the response
 *   returns (continued typing keeps pushing the timer out).
 * - Local validation failure (`collect` returns null) never sends a request and
 *   exposes `invalid`; `error` keeps the draft so `flush()` / retry can resend.
 * - Stale in-flight responses are ignored after `cancel()`/`dispose()`.
 */
export function useDebouncedAutoSave<P, R>(options: DebouncedAutoSaveOptions<P, R>): DebouncedAutoSaveController<P> {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const [status, setStatus] = useState<AutoSaveState>('idle');
  const statusRef = useRef<AutoSaveState>('idle');
  const collectRef = useRef<(() => P | null) | null>(null);
  const queuedRef = useRef(false);
  const inFlightRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disposedRef = useRef(false);
  const generationRef = useRef(0);
  const mountedRef = useRef(true);

  const update = useCallback((next: AutoSaveState) => {
    statusRef.current = next;
    if (mountedRef.current) setStatus(next);
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const clearSavedTimer = useCallback(() => {
    if (savedTimerRef.current !== null) {
      clearTimeout(savedTimerRef.current);
      savedTimerRef.current = null;
    }
  }, []);

  const send = useCallback(
    (payload: P) => {
      const generation = generationRef.current;
      inFlightRef.current = true;
      clearTimer();
      clearSavedTimer();
      update('saving');
      Promise.resolve()
        .then(() => optionsRef.current.save(payload))
        .then((result) => {
          if (generation !== generationRef.current || disposedRef.current) return;
          inFlightRef.current = false;
          const queued = queuedRef.current;
          optionsRef.current.onSaved?.(result, payload, { queued });
          if (queued) {
            queuedRef.current = false;
            update('pending');
            startTimer();
          } else {
            update('saved');
            clearSavedTimer();
            savedTimerRef.current = setTimeout(() => {
              savedTimerRef.current = null;
              if (statusRef.current === 'saved') update('idle');
            }, AUTO_SAVE_SAVED_VISIBLE_MS);
          }
        })
        .catch((error: unknown) => {
          if (generation !== generationRef.current || disposedRef.current) {
            inFlightRef.current = false;
            return;
          }
          inFlightRef.current = false;
          // A newer draft arrived while this request was in flight: keep the
          // queued draft and retry it after the usual debounce instead of
          // overwriting the user's input with an error state.
          if (queuedRef.current) {
            queuedRef.current = false;
            update('pending');
            startTimer();
            return;
          }
          update('error');
          optionsRef.current.onFailed?.(error, payload);
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [clearSavedTimer, clearTimer, update],
  );

  // Defined with a ref indirection so `send` and the debounce can call each
  // other without recreating the stable controller.
  const startTimerRef = useRef<() => void>(() => {});
  function startTimer() {
    startTimerRef.current();
  }
  startTimerRef.current = () => {
    clearTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (disposedRef.current) return;
      const collect = collectRef.current;
      if (!collect) return;
      const payload = collect();
      if (payload === null) {
        update('invalid');
        return;
      }
      if (inFlightRef.current) {
        queuedRef.current = true;
        return;
      }
      send(payload);
    }, AUTO_SAVE_DELAY);
  };

  const schedule = useCallback(
    (collect: () => P | null) => {
      if (disposedRef.current) return;
      collectRef.current = collect;
      clearSavedTimer();
      clearTimer();
      const value = collect();
      if (value === null) {
        // Local validation failed: no request; queued changes are discarded.
        queuedRef.current = false;
        update('invalid');
        return;
      }
      if (inFlightRef.current) {
        // Do not fire alongside the in-flight request: wait for its response.
        queuedRef.current = true;
        update('pending');
        return;
      }
      update('pending');
      startTimerRef.current();
    },
    [clearSavedTimer, clearTimer, update],
  );

  const flush = useCallback(async () => {
    if (disposedRef.current) return;
    clearTimer();
    const collect = collectRef.current;
    if (!collect) return;
    const payload = collect();
    if (payload === null) {
      update('invalid');
      return;
    }
    if (inFlightRef.current) {
      queuedRef.current = true;
      return;
    }
    queuedRef.current = false;
    send(payload);
  }, [clearTimer, send, update]);

  const cancel = useCallback(() => {
    generationRef.current += 1;
    clearTimer();
    clearSavedTimer();
    queuedRef.current = false;
    collectRef.current = null;
    inFlightRef.current = false;
    update('idle');
  }, [clearSavedTimer, clearTimer, update]);

  const dispose = useCallback(() => {
    if (disposedRef.current) return;
    const pending = timerRef.current !== null || (queuedRef.current && collectRef.current !== null);
    const collect = collectRef.current;
    clearTimer();
    clearSavedTimer();
    disposedRef.current = true;
    // Fire-and-forget the pending draft exactly once; failures are swallowed
    // because the page is going away and must not block navigation.
    if (collect && (pending || statusRef.current === 'error') && !inFlightRef.current) {
      const payload = collect();
      if (payload !== null) {
        Promise.resolve()
          .then(() => optionsRef.current.save(payload))
          .catch(() => {});
      }
    }
  }, [clearSavedTimer, clearTimer]);

  useEffect(() => {
    mountedRef.current = true;
    disposedRef.current = false;
    return () => {
      mountedRef.current = false;
      clearTimer();
      clearSavedTimer();
      disposedRef.current = true;
    };
  }, [clearSavedTimer, clearTimer]);

  return useMemo(
    () => ({ status, schedule, flush, cancel, dispose }),
    [status, schedule, flush, cancel, dispose],
  );
}

export default useDebouncedAutoSave;
