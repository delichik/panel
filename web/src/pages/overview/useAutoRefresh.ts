import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

export type AutoRefreshMode = 'off' | '10m' | '30m' | '1h';

export const AUTO_REFRESH_MODES: AutoRefreshMode[] = ['off', '10m', '30m', '1h'];

export const AUTO_REFRESH_INTERVALS: Record<AutoRefreshMode, number> = {
  off: 0,
  '10m': 10 * 60 * 1000,
  '30m': 30 * 60 * 1000,
  '1h': 60 * 60 * 1000,
};

export const AUTO_REFRESH_STORAGE_KEY = 'panel.autoRefresh';

const DEFAULT_MODE: AutoRefreshMode = '10m';

function isMode(value: string | null): value is AutoRefreshMode {
  return value === 'off' || value === '10m' || value === '30m' || value === '1h';
}

function readStoredMode(): AutoRefreshMode {
  try {
    const value = window.localStorage.getItem(AUTO_REFRESH_STORAGE_KEY);
    return isMode(value) ? value : DEFAULT_MODE;
  } catch {
    return DEFAULT_MODE;
  }
}

let currentMode: AutoRefreshMode = readStoredMode();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): AutoRefreshMode {
  return currentMode;
}

function setStoredMode(mode: AutoRefreshMode) {
  currentMode = mode;
  try {
    window.localStorage.setItem(AUTO_REFRESH_STORAGE_KEY, mode);
  } catch {
    // Storage may be unavailable (private mode / quota); the in-memory choice still applies.
  }
  listeners.forEach((listener) => listener());
}

// Keep multiple tabs in sync, mirroring the old composable.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== AUTO_REFRESH_STORAGE_KEY) return;
    const next = event.newValue && isMode(event.newValue) ? event.newValue : DEFAULT_MODE;
    if (next === currentMode) return;
    currentMode = next;
    listeners.forEach((listener) => listener());
  });
}

export interface AutoRefreshController {
  mode: AutoRefreshMode;
  enabled: boolean;
  intervalMs: number;
  setMode: (mode: AutoRefreshMode) => void;
  start: (callback: () => void) => void;
  stop: () => void;
}

/**
 * Auto refresh for the overview page.
 *
 * Follows the real configured interval (off / 10m / 30m / 1h, default 10m) and
 * only ticks while the tab is visible; the page callback itself skips ticks
 * while a load is already in flight. Preference is stored in localStorage
 * under the same key the legacy app used.
 */
export function useAutoRefresh(): AutoRefreshController {
  const mode = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const callbackRef = useRef<(() => void) | null>(null);
  const timerRef = useRef<number | null>(null);
  const modeRef = useRef<AutoRefreshMode>(mode);
  modeRef.current = mode;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const schedule = useCallback(() => {
    clearTimer();
    if (typeof window === 'undefined') return;
    const interval = AUTO_REFRESH_INTERVALS[modeRef.current];
    if (interval <= 0 || !callbackRef.current) return;
    timerRef.current = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      callbackRef.current?.();
    }, interval);
  }, [clearTimer]);

  useEffect(() => {
    // Interval may be the only thing that changes; reschedule while started.
    if (callbackRef.current) schedule();
  }, [mode, schedule]);

  useEffect(() => () => {
    callbackRef.current = null;
    clearTimer();
  }, [clearTimer]);

  const start = useCallback((callback: () => void) => {
    callbackRef.current = callback;
    schedule();
  }, [schedule]);

  const stop = useCallback(() => {
    callbackRef.current = null;
    clearTimer();
  }, [clearTimer]);

  const changeMode = useCallback((next: AutoRefreshMode) => {
    if (next === currentMode) return;
    setStoredMode(next);
  }, []);

  return {
    mode,
    enabled: mode !== 'off',
    intervalMs: AUTO_REFRESH_INTERVALS[mode],
    setMode: changeMode,
    start,
    stop,
  };
}

export default useAutoRefresh;
