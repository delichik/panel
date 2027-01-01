import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { ConfirmDialog } from '@/components/ui';
import { useI18n } from '@/i18n';

const SENTINEL_KEY = '__facilityUnsavedGuard';

export interface UnsavedGuardApi {
  /** True while the owner draft or any registered child editor is dirty. */
  isDirty: () => boolean;
  /** Run the action now when clean, otherwise ask before discarding the draft. */
  guard: (action: () => void) => void;
  /** Register one dirty source; keys stay stable for the hook lifetime. */
  register: (id: symbol, dirty: boolean) => void;
  unregister: (id: symbol) => void;
}

const UnsavedGuardContext = createContext<UnsavedGuardApi | null>(null);

/** Exposes the active facility guard to nested tabs/editors inside a facility card. */
export function FacilityUnsavedProvider({ value, children }: { value: UnsavedGuardApi; children: ReactNode }) {
  return <UnsavedGuardContext.Provider value={value}>{children}</UnsavedGuardContext.Provider>;
}

/** Report a child editor's dirty state to the enclosing facility guard. */
export function useReportDirty(dirty: boolean) {
  const guard = useContext(UnsavedGuardContext);
  const id = useRef<symbol>(Symbol('facility-dirty')).current;
  useEffect(() => {
    if (!guard) return undefined;
    guard.register(id, dirty);
    return () => guard.unregister(id);
  }, [guard, id, dirty]);
}

interface GuardHistoryState {
  idx?: unknown;
  usr?: unknown;
  [key: string]: unknown;
}

function historyState(): GuardHistoryState | null {
  if (typeof window === 'undefined') return null;
  const state = window.history.state as GuardHistoryState | null;
  return state && typeof state === 'object' ? state : null;
}

function historyIndex(): number {
  const idx = historyState()?.idx;
  return typeof idx === 'number' && Number.isFinite(idx) ? idx : 0;
}

function onSentinel(): boolean {
  return Boolean(historyState()?.[SENTINEL_KEY]);
}

export interface UnsavedGuardOptions {
  /** Owner-level draft flag (the page's own form). Child editors register themselves. */
  dirty?: boolean;
  enabled?: boolean;
  /** Route used after discarding when the browser has no earlier entry to go back to. */
  fallbackPath?: string;
}

export interface UnsavedGuard extends UnsavedGuardApi {
  /** Render once by whoever created the guard. */
  dialog: ReactNode;
}

/**
 * Shared unsaved-change guard for facility detail/config cards (FAC F-01/F-03/F-07).
 *
 * - `guard(action)` confirms before in-page navigation (tab switch, close).
 * - While dirty, a duplicate history entry keeps browser Back on the same URL;
 *   the popstate handler then asks before discarding instead of silently
 *   unmounting the page. On confirm the browser steps back over the duplicate.
 * - `beforeunload` warns on tab close / reload.
 * - Nested editors call `useReportDirty(dirty)` (see FacilityUnsavedProvider).
 */
export function useUnsavedGuard({
  dirty = false,
  enabled = true,
  fallbackPath = '/applications/facility-apps',
}: UnsavedGuardOptions = {}): UnsavedGuard {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const ownerDirtyRef = useRef(dirty);
  ownerDirtyRef.current = dirty;
  const fallbackRef = useRef(fallbackPath);
  fallbackRef.current = fallbackPath;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const sourcesRef = useRef(new Map<symbol, boolean>());
  const pendingRef = useRef<{ action: (() => void) | null } | null>(null);
  const bypassRef = useRef(false);

  const isDirty = useCallback(() => {
    if (!enabledRef.current) return false;
    if (ownerDirtyRef.current) return true;
    for (const value of sourcesRef.current.values()) {
      if (value) return true;
    }
    return false;
  }, []);

  const arm = useCallback(() => {
    if (typeof window === 'undefined' || onSentinel()) return;
    const state = historyState() ?? {};
    const idx = historyIndex();
    window.history.pushState(
      {
        ...state,
        usr: state.usr ?? null,
        idx: idx + 1,
        key: `guard-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        [SENTINEL_KEY]: true,
      },
      '',
      window.location.href,
    );
  }, []);

  const disarm = useCallback(() => {
    if (typeof window === 'undefined' || !onSentinel()) return;
    bypassRef.current = true;
    window.history.back();
  }, []);

  const sync = useCallback(() => {
    if (isDirty()) arm();
    else disarm();
  }, [arm, disarm, isDirty]);

  useEffect(() => {
    sync();
  }, [dirty, enabled, sync]);

  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!isDirty()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    const handlePopState = () => {
      if (bypassRef.current) {
        bypassRef.current = false;
        return;
      }
      if (!isDirty()) return;
      // Re-arm straight away so repeated Back presses keep landing here.
      arm();
      if (!pendingRef.current) {
        pendingRef.current = { action: null };
        setOpen(true);
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('popstate', handlePopState);
    };
  }, [arm, isDirty]);

  const guard = useCallback(
    (action: () => void) => {
      if (!isDirty()) {
        action();
        return;
      }
      pendingRef.current = { action };
      setOpen(true);
    },
    [isDirty],
  );

  const register = useCallback(
    (id: symbol, value: boolean) => {
      const previous = sourcesRef.current.get(id) ?? false;
      if (previous === value) return;
      sourcesRef.current.set(id, value);
      sync();
    },
    [sync],
  );

  const unregister = useCallback(
    (id: symbol) => {
      const previous = sourcesRef.current.get(id) ?? false;
      sourcesRef.current.delete(id);
      if (previous) sync();
    },
    [sync],
  );

  const api = useMemo<UnsavedGuardApi>(
    () => ({ isDirty, guard, register, unregister }),
    [isDirty, guard, register, unregister],
  );

  function closePending() {
    pendingRef.current = null;
    setOpen(false);
    sync();
  }

  function confirmDiscard() {
    const pending = pendingRef.current;
    pendingRef.current = null;
    setOpen(false);
    if (!pending) return;
    for (const id of sourcesRef.current.keys()) sourcesRef.current.set(id, false);
    if (pending.action) {
      pending.action();
      return;
    }
    // Browser Back was intercepted. The armed duplicate sits one entry above
    // the real one; step over both to reach the entry the user was heading to.
    const currentIdx = historyIndex();
    const realIdx = onSentinel() ? currentIdx - 1 : currentIdx;
    bypassRef.current = true;
    if (realIdx > 0) {
      window.history.go(realIdx - 1 - currentIdx);
    } else {
      navigateRef.current(fallbackRef.current, { replace: true });
    }
  }

  const dialog = (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) closePending();
      }}
      title={t('facilitiesPage.unsaved.title')}
      description={t('facilitiesPage.unsaved.body')}
      confirmLabel={t('facilitiesPage.unsaved.discard')}
      cancelLabel={t('facilitiesPage.unsaved.keepEditing')}
      tone="danger"
      onConfirm={confirmDiscard}
    />
  );

  return { ...api, dialog };
}
