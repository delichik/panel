import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '@/api/client';
import { maintenanceApi } from '@/api/maintenance';
import { useI18n } from '@/i18n';
import type { MaintenanceStatus } from '@/types/maintenance';
import { formatDateTime } from '@/utils/datetime';
import {
  Badge,
  Button,
  ConfirmDialog,
  FormField,
  InfoBar,
  Input,
  ProgressBar,
  PropertyList,
  type PropertyListItem,
} from '@/components/ui';
import AuthLayout, { AuthBrand } from '@/pages/auth/AuthLayout';
import '@/pages/auth/auth.css';
import './maintenance.css';

type StatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

const RESTORE_TOKEN_KEY = 'panel.maintenance.restore.token';
const DEFAULT_POLL_MS = 2000;
const ERROR_POLL_MS = 2000;

function resolveErrorMessage(err: unknown, fallback: string) {
  return err instanceof Error && err.message ? err.message : fallback;
}

function statusToneOf(phase?: string): StatusTone {
  switch (phase) {
    case 'completed':
      return 'success';
    case 'failed':
      return 'danger';
    case 'password_required':
      return 'warning';
    case 'extracting':
    case 'applying':
      return 'info';
    default:
      return 'neutral';
  }
}

/**
 * Restore maintenance page (UI-MAINT-001..005, 007) — standalone Seamark auth
 * frame, NOT inside AppShell. It never reads or writes the normal panel
 * session: every request uses the isolated maintenance token kept in
 * sessionStorage. Polling follows `pollAfterMs` (fallback 2s), pauses on
 * terminal phases and hidden tabs, and stops on sign-out even when the logout
 * request fails.
 *
 * Backup-export mode was removed from the backend contract; only the restore
 * flow remains, so no export controls are fabricated here.
 */
export default function MaintenancePage() {
  const { t } = useI18n();

  const [authenticated, setAuthenticatedState] = useState(() => Boolean(maintenanceApi.storedToken()));
  const authenticatedRef = useRef(authenticated);
  function setAuthenticated(value: boolean) {
    authenticatedRef.current = value;
    setAuthenticatedState(value);
  }

  const [username, setUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);

  const [status, setStatus] = useState<MaintenanceStatus | null>(null);
  const [statusError, setStatusError] = useState('');
  const [actionError, setActionError] = useState('');
  const [backupPassword, setBackupPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [clearDialogOpen, setClearDialogOpen] = useState(false);

  const mountedRef = useRef(true);
  // Normal-panel probe is only used once the restore has completed; it does not
  // drive rendering.
  const waitingForNormalPanel = useRef(false);
  const pollTimer = useRef<number | null>(null);
  const normalProbeTimer = useRef<number | null>(null);
  // Timers / async callbacks always call the latest render's closures.
  const loadStatusRef = useRef<() => Promise<void>>(async () => {});
  const scheduleNextPollRef = useRef<(next: MaintenanceStatus | null) => void>(() => {});
  const startNormalPanelProbeRef = useRef<() => void>(() => {});
  const usernameRef = useRef<HTMLInputElement | null>(null);
  const loginPasswordRef = useRef<HTMLInputElement | null>(null);

  const phaseLabel = (() => {
    const phase = status?.phase;
    if (!phase) return t('maintenancePage.phases.loading');
    const key = `maintenancePage.phases.${phase}`;
    const translated = t(key);
    return translated === key ? phase : translated;
  })();
  const statusTone = statusToneOf(status?.phase);

  function clearPollTimer() {
    if (pollTimer.current !== null) {
      window.clearTimeout(pollTimer.current);
      pollTimer.current = null;
    }
  }

  function clearTimers() {
    clearPollTimer();
    if (normalProbeTimer.current !== null) {
      window.clearTimeout(normalProbeTimer.current);
      normalProbeTimer.current = null;
    }
  }

  function scheduleNextPoll(nextStatus: MaintenanceStatus | null) {
    clearPollTimer();
    if (!mountedRef.current || !authenticatedRef.current || !nextStatus) return;
    if (nextStatus.phase === 'completed' || nextStatus.phase === 'failed') {
      if (nextStatus.phase === 'completed' && nextStatus.restartSupported) {
        startNormalPanelProbeRef.current();
      }
      return;
    }
    const delay = nextStatus.pollAfterMs && nextStatus.pollAfterMs > 0 ? nextStatus.pollAfterMs : DEFAULT_POLL_MS;
    pollTimer.current = window.setTimeout(() => {
      pollTimer.current = null;
      void loadStatusRef.current();
    }, delay);
  }

  function startNormalPanelProbe() {
    if (waitingForNormalPanel.current || !mountedRef.current) return;
    waitingForNormalPanel.current = true;
    const probe = async () => {
      if (!mountedRef.current) return;
      try {
        const res = await fetch('/api/v1/settings/public-branding', { cache: 'no-store' });
        if (res.ok) {
          window.location.href = '/login';
          return;
        }
      } catch {
        // Panel is still restarting.
      }
      if (mountedRef.current) {
        normalProbeTimer.current = window.setTimeout(() => void probe(), 1500);
      }
    };
    normalProbeTimer.current = window.setTimeout(() => void probe(), 2000);
  }

  async function loadStatus() {
    if (!authenticatedRef.current) return;
    try {
      const next = await maintenanceApi.restoreStatus();
      if (!mountedRef.current) return;
      setStatus(next);
      setStatusError('');
      scheduleNextPollRef.current(next);
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError && err.status === 401) {
        setAuthenticated(false);
        setStatus(null);
        sessionStorage.removeItem(RESTORE_TOKEN_KEY);
        setLoginError(t('maintenancePage.sessionExpired'));
        clearTimers();
        return;
      }
      setStatusError(resolveErrorMessage(err, t('maintenancePage.loadFailed')));
      if (waitingForNormalPanel.current) return;
      clearPollTimer();
      pollTimer.current = window.setTimeout(() => {
        pollTimer.current = null;
        void loadStatusRef.current();
      }, ERROR_POLL_MS);
    }
  }

  async function submitLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = username.trim();
    if (!trimmed || !loginPassword) {
      setLoginError(t('auth.required'));
      if (!trimmed) usernameRef.current?.focus();
      else loginPasswordRef.current?.focus();
      return;
    }
    setLoggingIn(true);
    setLoginError('');
    try {
      await maintenanceApi.login(trimmed, loginPassword);
      if (!mountedRef.current) return;
      setLoginPassword('');
      setAuthenticated(true);
      await loadStatusRef.current();
    } catch (err) {
      if (mountedRef.current) setLoginError(resolveErrorMessage(err, t('maintenancePage.loginFailed')));
    } finally {
      if (mountedRef.current) setLoggingIn(false);
    }
  }

  async function submitPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!status || !backupPassword) return;
    setBusy(true);
    setActionError('');
    try {
      const next = await maintenanceApi.submitRestorePassword(status, backupPassword);
      if (!mountedRef.current) return;
      setBackupPassword('');
      setStatus(next);
      scheduleNextPollRef.current(next);
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError && err.status === 409) {
        await loadStatusRef.current();
      } else {
        setActionError(resolveErrorMessage(err, t('maintenancePage.actionFailed')));
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function retryRestore() {
    if (!status) return;
    setBusy(true);
    setActionError('');
    try {
      const next = await maintenanceApi.retryRestore(status);
      if (!mountedRef.current) return;
      setStatus(next);
      scheduleNextPollRef.current(next);
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError && err.status === 409) {
        await loadStatusRef.current();
      } else {
        setActionError(resolveErrorMessage(err, t('maintenancePage.actionFailed')));
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function confirmClearPending() {
    if (!status) return;
    setBusy(true);
    setActionError('');
    try {
      const next = await maintenanceApi.clearRestorePending(status);
      if (!mountedRef.current) return;
      setStatus(next);
      setClearDialogOpen(false);
      if (next.restartSupported) {
        startNormalPanelProbeRef.current();
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError && err.status === 409) {
        await loadStatusRef.current();
      } else {
        setActionError(resolveErrorMessage(err, t('maintenancePage.actionFailed')));
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function logout() {
    clearTimers();
    waitingForNormalPanel.current = false;
    try {
      await maintenanceApi.logout();
    } catch {
      // Local cleanup must complete even when the logout request fails.
    } finally {
      if (mountedRef.current) {
        setAuthenticated(false);
        setStatus(null);
        setBackupPassword('');
        setActionError('');
        setStatusError('');
      }
    }
  }

  // Keep latest closures in refs for timers and async callbacks.
  loadStatusRef.current = loadStatus;
  scheduleNextPollRef.current = scheduleNextPoll;
  startNormalPanelProbeRef.current = startNormalPanelProbe;

  useEffect(() => {
    mountedRef.current = true;
    if (authenticatedRef.current) void loadStatusRef.current();
    const onVisibilityChange = () => {
      if (document.hidden) {
        clearTimers();
        return;
      }
      if (!authenticatedRef.current) return;
      if (waitingForNormalPanel.current) {
        waitingForNormalPanel.current = false;
        startNormalPanelProbeRef.current();
      } else {
        void loadStatusRef.current();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      mountedRef.current = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      clearTimers();
      waitingForNormalPanel.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const metadataItems: PropertyListItem[] = [
    { label: t('maintenancePage.phase'), value: phaseLabel },
    {
      label: t('maintenancePage.backupCreated'),
      value: status?.manifest?.createdAt ? formatDateTime(status.manifest.createdAt) || '—' : '—',
    },
    { label: t('maintenancePage.panelVersion'), value: status?.manifest?.panelVersion || '—' },
    { label: t('maintenancePage.encrypted'), value: status?.manifest?.encrypted ? t('common.yes') : t('common.no') },
    {
      label: t('maintenancePage.restartSupported'),
      value: status?.restartSupported ? t('common.yes') : t('common.no'),
    },
  ];
  const errorMessage = actionError || status?.error || statusError;
  const canClearPending = Boolean(status?.capabilities.canClearPending) && status?.phase !== 'applying';

  return (
    <AuthLayout wide>
      <AuthBrand />
      <div className="maint-head">
        <div className="maint-head__text">
          <h1 className="auth-title">{t('maintenancePage.restoreTitle')}</h1>
          <p className="auth-hint">{t('maintenancePage.restoreSubtitle')}</p>
        </div>
        {authenticated && status ? (
          <Badge tone={statusTone}>{phaseLabel}</Badge>
        ) : null}
      </div>

      {!authenticated ? (
        <form className="auth-form" onSubmit={submitLogin} noValidate>
          <FormField label={t('maintenancePage.username')}>
            <Input
              ref={usernameRef}
              value={username}
              onChange={(event) => {
                setUsername(event.target.value);
                if (loginError) setLoginError('');
              }}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
              invalid={Boolean(loginError) && !username.trim()}
            />
          </FormField>
          <FormField label={t('maintenancePage.password')}>
            <Input
              ref={loginPasswordRef}
              value={loginPassword}
              onChange={(event) => {
                setLoginPassword(event.target.value);
                if (loginError) setLoginError('');
              }}
              type="password"
              autoComplete="current-password"
              invalid={Boolean(loginError) && !loginPassword}
            />
          </FormField>
          {loginError ? (
            <InfoBar tone="danger" role="alert">
              {loginError}
            </InfoBar>
          ) : null}
          <Button className="auth-submit" type="submit" variant="primary" block loading={loggingIn}>
            {t('maintenancePage.signIn')}
          </Button>
        </form>
      ) : (
        <div className="maint-body">
          <ProgressBar value={status?.progress ?? 0} label={phaseLabel} tone={statusTone === 'neutral' ? 'accent' : statusTone === 'info' ? 'info' : statusTone} />

          <div className="maint-meta">
            <PropertyList items={metadataItems} columns={1} />
          </div>

          {status?.capabilities.canSubmitPassword ? (
            <form className="maint-password" onSubmit={submitPassword} noValidate>
              <FormField label={t('maintenancePage.backupPassword')}>
                <Input
                  value={backupPassword}
                  onChange={(event) => setBackupPassword(event.target.value)}
                  type="password"
                  autoComplete="off"
                />
              </FormField>
              <div className="maint-password__actions">
                <Button type="submit" variant="primary" loading={busy} disabled={!backupPassword}>
                  {t('maintenancePage.continueRestore')}
                </Button>
              </div>
            </form>
          ) : null}

          {errorMessage ? (
            <InfoBar tone="danger" role="alert">
              {errorMessage}
            </InfoBar>
          ) : null}

          {status?.phase === 'completed' ? (
            <InfoBar tone="success" role="status">
              {status.restartSupported
                ? t('maintenancePage.restoreCompletedRestarting')
                : t('maintenancePage.restoreCompletedManualRestart')}
            </InfoBar>
          ) : null}

          <div className="maint-actions">
            <div className="maint-actions__primary">
              {status?.capabilities.canRetry ? (
                <Button variant="primary" loading={busy} onClick={() => void retryRestore()}>
                  {t('maintenancePage.retry')}
                </Button>
              ) : null}
              {canClearPending ? (
                <Button variant="danger" disabled={busy} onClick={() => setClearDialogOpen(true)}>
                  {t('maintenancePage.clearPending')}
                </Button>
              ) : null}
            </div>
            <Button variant="ghost" disabled={busy} onClick={() => void logout()}>
              {t('maintenancePage.signOut')}
            </Button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={clearDialogOpen}
        title={t('maintenancePage.clearPendingTitle')}
        description={t('maintenancePage.clearPendingDescription')}
        confirmLabel={t('maintenancePage.clearPending')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={busy}
        onOpenChange={setClearDialogOpen}
        onConfirm={() => void confirmClearPending()}
      />
    </AuthLayout>
  );
}
