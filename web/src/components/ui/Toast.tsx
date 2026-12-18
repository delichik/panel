import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type ReactNode,
} from 'react';
import { AlertTriangle, CircleCheck, CircleX, Info, X } from '@/icons';
import { t as translate, useI18n } from '@/i18n';
import { cn } from '@/utils/cn';
import { emitErrorDialog } from './errorDialog';

export type ToastTone = 'info' | 'success' | 'warning' | 'danger';

export interface ToastAction {
  label: ReactNode;
  onClick: () => void;
}

export interface ToastInput {
  tone?: ToastTone;
  title?: ReactNode;
  message?: ReactNode;
  /** Stable identity: a second notify with the same key updates the existing bubble in place. */
  key?: string;
  /** Inline action link (e.g. "View logs"). */
  action?: ToastAction;
  /** Override the default auto-dismiss delay (0 keeps the toast until dismissed). */
  duration?: number;
  /**
   * Event notices from `EventNotificationBridge` (UI-SHELL-065) keep a `danger`
   * tone as an assertive toast with its "View logs" action. Any other `danger`
   * call (including `error()`) still routes to the blocking error dialog.
   */
  eventNotice?: boolean;
}

export interface ToastOptions {
  key?: string;
  duration?: number;
  action?: ToastAction;
}

export interface ToastApi {
  notify: (input: ToastInput, options?: ToastOptions) => string;
  success: (message: ReactNode, title?: ReactNode, options?: ToastOptions) => string;
  /** Errors never toast: routed to the global blocking error dialog (UI-SHELL-032/065). */
  error: (message: ReactNode, title?: ReactNode, options?: ToastOptions) => string;
  info: (message: ReactNode, title?: ReactNode, options?: ToastOptions) => string;
  warning: (message: ReactNode, title?: ReactNode, options?: ToastOptions) => string;
  dismiss: (id: string) => void;
}

interface ToastView {
  id: string;
  tone: ToastTone;
  title?: ReactNode;
  message?: ReactNode;
  action?: ToastAction;
}

interface TimerState {
  duration: number;
  remaining: number;
  startedAt: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  hovered: boolean;
  focused: boolean;
}

const MAX_TOASTS = 3;
const DEFAULT_DURATION = 3500;
const ACTION_DURATION = 6000;

export const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast() must be used inside <ToastProvider>.');
  }
  return context;
}

const TOAST_ICONS: Record<ToastTone, ReactNode> = {
  info: <Info aria-hidden="true" />,
  success: <CircleCheck aria-hidden="true" />,
  warning: <AlertTriangle aria-hidden="true" />,
  danger: <CircleX aria-hidden="true" />,
};

function resolveDuration(explicit: number | undefined, hasAction: boolean): number {
  if (typeof explicit === 'number' && Number.isFinite(explicit)) return explicit > 0 ? explicit : 0;
  return hasAction ? ACTION_DURATION : DEFAULT_DURATION;
}

/**
 * Owns the top-right toast stack. Only event notices and success feedback live
 * here; `tone: 'danger'` (and `error()`) route to the global error dialog
 * instead, per the error-feedback layering contract.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const [toasts, setToasts] = useState<ToastView[]>([]);
  const toastsRef = useRef<ToastView[]>([]);
  const timersRef = useRef<Map<string, TimerState>>(new Map());
  const defaultIdRef = useRef(0);
  const mountedRef = useRef(true);

  // `dismiss` is the only timer callback; keep it stable so pending timers stay valid.
  const dismiss = useCallback((id: string) => {
    const timers = timersRef.current;
    const state = timers.get(id);
    if (state?.timer != null) clearTimeout(state.timer);
    timers.delete(id);
    if (!mountedRef.current) return;
    const next = toastsRef.current.filter((toast) => toast.id !== id);
    if (next.length === toastsRef.current.length) return;
    toastsRef.current = next;
    setToasts(next);
  }, []);

  const armTimer = useCallback((id: string) => {
    const state = timersRef.current.get(id);
    if (!state || state.duration <= 0 || state.remaining <= 0) return;
    if (state.hovered || state.focused) return;
    if (state.timer != null) clearTimeout(state.timer);
    state.startedAt = Date.now();
    state.timer = setTimeout(() => dismiss(id), state.remaining);
  }, [dismiss]);

  const notify = useCallback((input: ToastInput, options?: ToastOptions): string => {
    const tone = input.tone ?? 'info';
    const title = input.title;
    const message = input.message;
    const action = options?.action ?? input.action;

    // UI-SHELL-032/065: blocking-operation errors use the global error dialog.
    // Backend process-event notices are the one exception: their terminal
    // `failed` state is a non-blocking alert toast with the logs deep link.
    if (tone === 'danger' && !input.eventNotice) {
      emitErrorDialog({
        title: typeof title === 'string' && title.trim() ? title : translate('ui.errorTitle'),
        message: typeof message === 'string' ? message : undefined,
        error: typeof message === 'string' ? undefined : message,
      });
      return '';
    }

    const id = options?.key ?? input.key ?? `ui-toast-${++defaultIdRef.current}`;
    const duration = resolveDuration(options?.duration ?? input.duration, Boolean(action));
    const entry: ToastView = { id, tone, title, message, action };
    const timers = timersRef.current;
    const existingIndex = toastsRef.current.findIndex((toast) => toast.id === id);
    let next: ToastView[];

    if (existingIndex >= 0) {
      // Same key: update in place and restart the countdown (keeping any hover/focus pause).
      const previous = timers.get(id);
      if (previous?.timer != null) clearTimeout(previous.timer);
      timers.set(id, {
        duration,
        remaining: duration,
        startedAt: null,
        timer: null,
        hovered: previous?.hovered ?? false,
        focused: previous?.focused ?? false,
      });
      next = toastsRef.current.map((toast, index) => (index === existingIndex ? entry : toast));
      toastsRef.current = next;
      setToasts(next);
      armTimer(id);
      return id;
    }

    next = [...toastsRef.current, entry];
    while (next.length > MAX_TOASTS) {
      const evicted = next.shift()!;
      const evictedTimer = timers.get(evicted.id);
      if (evictedTimer?.timer != null) clearTimeout(evictedTimer.timer);
      timers.delete(evicted.id);
    }
    timers.set(id, {
      duration,
      remaining: duration,
      startedAt: null,
      timer: null,
      hovered: false,
      focused: false,
    });
    toastsRef.current = next;
    setToasts(next);
    armTimer(id);
    return id;
  }, [armTimer]);

  const error = useCallback(
    (message: ReactNode, title?: ReactNode, options?: ToastOptions): string => {
      // `options.action` is not forwarded: the error dialog is persistent and owns its actions.
      return notify({ ...options, tone: 'danger', title, message, action: undefined }, options);
    },
    [notify],
  );

  const success = useCallback(
    (message: ReactNode, title?: ReactNode, options?: ToastOptions): string =>
      notify({ ...options, tone: 'success', title, message }, options),
    [notify],
  );
  const info = useCallback(
    (message: ReactNode, title?: ReactNode, options?: ToastOptions): string =>
      notify({ ...options, tone: 'info', title, message }, options),
    [notify],
  );
  const warning = useCallback(
    (message: ReactNode, title?: ReactNode, options?: ToastOptions): string =>
      notify({ ...options, tone: 'warning', title, message }, options),
    [notify],
  );

  const setInteraction = useCallback(
    (id: string, reason: 'hover' | 'focus', active: boolean) => {
      const state = timersRef.current.get(id);
      if (!state) return;
      if (reason === 'hover') state.hovered = active;
      else state.focused = active;

      if (active) {
        if (state.timer != null) {
          clearTimeout(state.timer);
          state.timer = null;
          const elapsed = state.startedAt != null ? Date.now() - state.startedAt : 0;
          state.remaining = Math.max(0, state.remaining - elapsed);
          state.startedAt = null;
        }
      } else if (!state.hovered && !state.focused && state.timer == null && state.remaining > 0 && state.duration > 0) {
        state.startedAt = Date.now();
        state.timer = setTimeout(() => dismiss(id), state.remaining);
      }
    },
    [dismiss],
  );

  // Clear every pending timeout when the provider unmounts.
  useEffect(() => {
    mountedRef.current = true;
    const timers = timersRef.current;
    return () => {
      mountedRef.current = false;
      timers.forEach((state) => {
        if (state.timer != null) clearTimeout(state.timer);
      });
      timers.clear();
    };
  }, []);

  const api = useMemo<ToastApi>(
    () => ({ notify, success, error, info, warning, dismiss }),
    [notify, success, error, info, warning, dismiss],
  );

  function handleBlur(event: ReactFocusEvent<HTMLDivElement>, id: string) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setInteraction(id, 'focus', false);
    }
  }

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        className="ui-toast-region"
        role="region"
        aria-label={t('ui.notifications')}
        aria-live="polite"
        aria-relevant="additions text"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={cn('ui-toast', `ui-toast--${toast.tone}`)}
            role={toast.tone === 'warning' || toast.tone === 'danger' ? 'alert' : 'status'}
            aria-atomic="true"
            data-toast-id={toast.id}
            onMouseEnter={() => setInteraction(toast.id, 'hover', true)}
            onMouseLeave={() => setInteraction(toast.id, 'hover', false)}
            onFocusCapture={() => setInteraction(toast.id, 'focus', true)}
            onBlurCapture={(event) => handleBlur(event, toast.id)}
          >
            <span className="ui-toast__icon" aria-hidden="true">
              {TOAST_ICONS[toast.tone]}
            </span>
            <div className="ui-toast__content">
              {toast.title !== undefined && toast.title !== null && toast.title !== '' ? (
                <p className="ui-toast__title">{toast.title}</p>
              ) : null}
              {toast.message !== undefined && toast.message !== null && toast.message !== '' ? (
                <div className="ui-toast__message-row">
                  <span className="ui-toast__message">{toast.message}</span>
                  {toast.action ? (
                    <button
                      type="button"
                      className="ui-toast__action"
                      onClick={() => {
                        toast.action?.onClick();
                        dismiss(toast.id);
                      }}
                    >
                      {toast.action.label}
                    </button>
                  ) : null}
                </div>
              ) : toast.action ? (
                <div className="ui-toast__message-row">
                  <button
                    type="button"
                    className="ui-toast__action"
                    onClick={() => {
                      toast.action?.onClick();
                      dismiss(toast.id);
                    }}
                  >
                    {toast.action.label}
                  </button>
                </div>
              ) : null}
            </div>
            <button
              type="button"
              className="ui-toast__close"
              aria-label={t('ui.dismiss')}
              title={t('ui.dismiss')}
              onClick={() => dismiss(toast.id)}
            >
              <X aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export default ToastProvider;
