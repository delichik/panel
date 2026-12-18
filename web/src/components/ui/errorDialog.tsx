import { createContext, useCallback, useContext, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { AlertTriangle } from '@/icons';
import { useI18n } from '@/i18n';
import { Button } from './Button';
import { Dialog } from './Dialog';

/**
 * Blocking error dialog host (UI-SHELL-032 / UI-SHELL-065).
 *
 * Load failures, autosave failures and background refresh failures stay inline
 * on the page. Explicit user actions that failed and need an acknowledgement go
 * through this single, application-wide dialog instead of a toast. The host is
 * mounted above the router (inside the toast provider) so both routed pages and
 * shell-level commands (appearance, language) share one queue and one focus
 * target. Esc, the close button and the backdrop return focus to the opener.
 */

export interface ErrorDialogInput {
  /** Short, localized title describing what failed. */
  title: string;
  /** Optional localized explanation. */
  message?: string;
  /** Original error; its message is shown as supporting detail when different. */
  error?: unknown;
  /** Optional destination for the "view logs" action (only for recorded work). */
  logsTo?: string;
  /** Optional label for the logs action. */
  logsLabel?: string;
}

interface ErrorDialogPayload extends ErrorDialogInput {
  id: number;
}

let current: ErrorDialogPayload | null = null;
const listeners = new Set<() => void>();
let sequence = 0;
const ErrorDialogContext = createContext(false);

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return current;
}

/** Open the application-wide blocking error dialog. */
export function emitErrorDialog(input: ErrorDialogInput): void {
  current = { ...input, id: ++sequence };
  emit();
}

export function dismissErrorDialog(): void {
  if (!current) return;
  current = null;
  emit();
}

function errorDetail(error: unknown): string {
  if (error === undefined || error === null) return '';
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message || '';
  if (typeof error === 'object') {
    const candidate = error as { message?: unknown; detail?: unknown; code?: unknown };
    if (typeof candidate.message === 'string' && candidate.message) return candidate.message;
    if (typeof candidate.detail === 'string' && candidate.detail) return candidate.detail;
    if (typeof candidate.code === 'string' && candidate.code) return candidate.code;
  }
  return '';
}

/**
 * Returns an imperative reporter for action failures. Must be used below an
 * `ErrorDialogHost`; using it outside the host throws, as required by the
 * acceptance contract, so the dialog can never silently disappear.
 */
export function useErrorDialog() {
  const { t } = useI18n();
  const hasHost = useContext(ErrorDialogContext);
  if (!hasHost) {
    // The check is intentionally strict: a missing host would drop errors.
    throw new Error(`useErrorDialog() requires <ErrorDialogHost /> above the caller (${t('v3.common.errorTitle')}).`);
  }
  return useCallback(
    (title: string, error?: unknown) => {
      emitErrorDialog({ title, error });
    },
    [],
  );
}

/** Mount once in App above the router. */
export function ErrorDialogHost({ children }: { children?: ReactNode }) {
  const { t } = useI18n();
  const payload = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  const close = useCallback(() => dismissErrorDialog(), []);
  const detail = payload ? errorDetail(payload.error) : '';
  const showDetail = Boolean(detail) && detail !== payload?.message;

  return (
    <ErrorDialogContext.Provider value>
      <Dialog
      open={payload !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={payload?.title ?? t('v3.common.errorTitle')}
      description={payload?.message ?? (showDetail ? undefined : t('v3.common.errorDescription'))}
      size="md"
      initialFocusRef={closeRef}
      footer={
        <Button ref={closeRef} variant="primary" onClick={close}>
          {t('v3.common.close')}
        </Button>
      }
    >
      {showDetail ? (
        <div className="ui-error-dialog__detail" role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <p>{detail}</p>
        </div>
      ) : null}
      {payload?.logsTo ? (
        <p className="ui-error-dialog__logs">
          <a
            href={payload.logsTo}
            onClick={() => {
              dismissErrorDialog();
            }}
          >
            {payload.logsLabel ?? t('eventsPage.viewLogs')}
          </a>
        </p>
      ) : null}
      </Dialog>
      {children}
    </ErrorDialogContext.Provider>
  );
}

export default ErrorDialogHost;
