import { useCallback, useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { settingsApi } from '@/api/settings';
import { defaultLandingPath } from '@/components/layout/navModel';
import { Button, FormField, InfoBar, Input, SegmentedControl, useErrorDialog } from '@/components/ui';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import AuthLayout from './AuthLayout';
import { isGatewayAuthorizeRedirect, redirectAfterLogin } from './loginRedirect';
import './auth.css';

type LoginMode = 'password' | 'credential';
type LoginField =
  | 'username'
  | 'password'
  | 'credential'
  | 'accountUsername'
  | 'currentPassword'
  | 'newPassword'
  | 'confirmPassword';

interface Branding {
  loginTitle: string;
  loginSubtitle: string;
}

const emptyBranding: Branding = { loginTitle: '', loginSubtitle: '' };

function messageOf(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/**
 * Sign-in page (UI-AUTH-001..006) on the Seamark v1.1 auth frame:
 * - password and temporary-credential modes share one card and switch without
 *   losing the username;
 * - `mustChangePassword` flips the same page into the forced password-update
 *   form (username / current password / new password / confirm);
 * - blocking failures use the global error dialog, local validation is bound
 *   to its field and focuses the first invalid control;
 * - a successful password change never auto-signs-in: it returns to
 *   `/login?changed=1`, and setup returns to `/login?setup=1`.
 *
 * The mock's demo login/destination is NOT reused; authentication stays real.
 */
export default function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const session = useSessionStore();
  const { t } = useI18n();
  const notifyError = useErrorDialog();

  const [loginMode, setLoginMode] = useState<LoginMode>('password');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [credentialToken, setCredentialToken] = useState('');
  const [accountUsername, setAccountUsername] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<LoginField, string>>>({});
  const [branding, setBranding] = useState<Branding>(emptyBranding);

  const usernameRef = useRef<HTMLInputElement | null>(null);
  const passwordRef = useRef<HTMLInputElement | null>(null);
  const credentialRef = useRef<HTMLInputElement | null>(null);
  const accountUsernameRef = useRef<HTMLInputElement | null>(null);
  const currentPasswordRef = useRef<HTMLInputElement | null>(null);
  const newPasswordRef = useRef<HTMLInputElement | null>(null);
  const confirmPasswordRef = useRef<HTMLInputElement | null>(null);
  const inputs: Record<LoginField, RefObject<HTMLInputElement | null>> = {
    username: usernameRef,
    password: passwordRef,
    credential: credentialRef,
    accountUsername: accountUsernameRef,
    currentPassword: currentPasswordRef,
    newPassword: newPasswordRef,
    confirmPassword: confirmPasswordRef,
  };
  const mountedRef = useRef(true);

  const query = new URLSearchParams(location.search);
  const title = branding.loginTitle || t('app.name');
  const subtitle = branding.loginSubtitle || t('auth.defaultSubtitle');
  const changingPassword = session.authenticated && session.mustChangePassword;
  const pageTitle = changingPassword ? t('routes.changePassword.title') : t('routes.login.title');
  const notice =
    query.get('setup') === '1'
      ? t('auth.setupComplete')
      : query.get('changed') === '1'
        ? t('auth.passwordChangedRelogin')
        : '';

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    void settingsApi
      .publicBranding()
      .then((value) => {
        if (active && mountedRef.current) setBranding(value);
      })
      .catch(() => {
        if (active && mountedRef.current) setBranding(emptyBranding);
      });
    return () => {
      active = false;
    };
  }, []);

  // Session restore can land directly in the forced password-change state;
  // prefill the editable username (old behaviour, still required by UI-AUTH-003).
  useEffect(() => {
    if (!changingPassword) return;
    setAccountUsername((current) => current || useSessionStore.getState().username || username);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changingPassword]);

  const clearFieldError = useCallback((field: LoginField) => {
    setFieldErrors((previous) => {
      if (!(field in previous)) return previous;
      const next = { ...previous };
      delete next[field];
      return next;
    });
  }, []);

  function showFieldErrors(errors: Partial<Record<LoginField, string>>, focus: LoginField) {
    setFieldErrors(errors);
    // Focus the first invalid control so keyboard users land on the error.
    inputs[focus].current?.focus();
  }

  const safeRedirect = useCallback((value: unknown): string => {
    const state = useSessionStore.getState();
    const fallback = defaultLandingPath((permission) => state.can(permission));
    if (typeof value !== 'string') return fallback;
    if (!value.startsWith('/') || value.startsWith('//')) return fallback;
    return value;
  }, []);

  async function signOut() {
    setLoading(true);
    try {
      await session.logout();
      setPassword('');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setFieldErrors({});
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }

  async function submitCredential(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const token = credentialToken.trim();
    if (!token) {
      showFieldErrors({ credential: t('auth.credentialRequired') }, 'credential');
      return;
    }
    setFieldErrors({});
    setLoading(true);
    try {
      await session.signInWithCredential(token);
      const target = safeRedirect(query.get('redirect'));
      if (useSessionStore.getState().authKind !== 'session' && isGatewayAuthorizeRedirect(target)) {
        await session.logout();
        setLoginMode('password');
        setCredentialToken('');
        notifyError(t('auth.gatewayRequiresPassword'));
        return;
      }
      await redirectAfterLogin(target, (to) => navigate(to));
    } catch (err) {
      notifyError(messageOf(err, t('auth.signInFailed')), err);
      if (mountedRef.current) setCredentialToken('');
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const errors: Partial<Record<LoginField, string>> = {};
    if (!username) errors.username = t('auth.required');
    if (!password) errors.password = t('auth.required');
    if (errors.username || errors.password) {
      showFieldErrors(errors, errors.username ? 'username' : 'password');
      return;
    }
    setFieldErrors({});
    setLoading(true);
    try {
      await session.signIn(username, password);
      const state = useSessionStore.getState();
      if (state.mustChangePassword) {
        setAccountUsername(state.username || username);
        setCurrentPassword(password);
        setNewPassword('');
        setConfirmPassword('');
        setFieldErrors({});
        return;
      }
      await redirectAfterLogin(safeRedirect(query.get('redirect')), (to) => navigate(to));
    } catch (err) {
      notifyError(messageOf(err, t('auth.signInFailed')), err);
      if (mountedRef.current) setPassword('');
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }

  async function updateAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const errors: Partial<Record<LoginField, string>> = {};
    if (!accountUsername || !currentPassword || !newPassword) {
      const message = t('auth.changePasswordRequiredFields');
      if (!accountUsername) errors.accountUsername = message;
      if (!currentPassword) errors.currentPassword = message;
      if (!newPassword) errors.newPassword = message;
    }
    if (newPassword && newPassword.length < 8) {
      errors.newPassword = t('auth.newPasswordTooShort');
    }
    if (newPassword && newPassword !== confirmPassword) {
      errors.confirmPassword = t('auth.passwordsDoNotMatch');
    }
    if (Object.keys(errors).length > 0) {
      const order: LoginField[] = ['accountUsername', 'currentPassword', 'newPassword', 'confirmPassword'];
      const first = order.find((field) => errors[field]);
      showFieldErrors(errors, first ?? 'accountUsername');
      return;
    }
    setFieldErrors({});
    setLoading(true);
    try {
      await session.updateAccount({
        username: accountUsername,
        currentPassword,
        newPassword,
      });
      const redirect = query.get('redirect');
      await navigate(redirect ? `/login?changed=1&redirect=${encodeURIComponent(redirect)}` : '/login?changed=1');
    } catch (err) {
      notifyError(messageOf(err, t('auth.changePasswordFailed')), err);
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }

  const loginModeOptions = [
    { label: t('auth.loginMode.password'), value: 'password' },
    { label: t('auth.loginMode.credential'), value: 'credential' },
  ];

  return (
    <AuthLayout>
      <h1 className="auth-title">{changingPassword ? pageTitle : title}</h1>
      {changingPassword ? (
        <p className="auth-hint">{t('auth.passwordChangeRequired')}</p>
      ) : subtitle ? (
        <p className="auth-subtitle">{subtitle}</p>
      ) : null}
      {notice ? (
        <InfoBar className="auth-notice" tone="success" role="status">
          {notice}
        </InfoBar>
      ) : null}

      {!changingPassword ? (
        <>
          <div className="auth-mode">
            <SegmentedControl
              value={loginMode}
              onChange={(value) => {
                setLoginMode(value as LoginMode);
                setFieldErrors({});
              }}
              options={loginModeOptions}
              ariaLabel={`${t('auth.loginMode.password')} / ${t('auth.loginMode.credential')}`}
            />
          </div>

          {loginMode === 'password' ? (
            <form className="auth-form auth-form--tight" onSubmit={submit} noValidate>
              <FormField label={t('auth.username')} error={fieldErrors.username}>
                <Input
                  ref={usernameRef}
                  value={username}
                  onChange={(event) => {
                    setUsername(event.target.value);
                    clearFieldError('username');
                  }}
                  autoComplete="username"
                  autoFocus
                  autoCapitalize="none"
                  spellCheck={false}
                  invalid={Boolean(fieldErrors.username)}
                />
              </FormField>
              <FormField label={t('auth.password')} error={fieldErrors.password}>
                <Input
                  ref={passwordRef}
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    clearFieldError('password');
                  }}
                  type="password"
                  autoComplete="current-password"
                  invalid={Boolean(fieldErrors.password)}
                />
              </FormField>
              <Button className="auth-submit" type="submit" variant="primary" block loading={loading}>
                {t('auth.signIn')}
              </Button>
            </form>
          ) : (
            <form className="auth-form auth-form--tight" onSubmit={submitCredential} noValidate>
              <FormField
                label={t('auth.credential')}
                hint={t('auth.credentialHint')}
                error={fieldErrors.credential}
              >
                <Input
                  ref={credentialRef}
                  value={credentialToken}
                  onChange={(event) => {
                    setCredentialToken(event.target.value);
                    clearFieldError('credential');
                  }}
                  type="password"
                  autoComplete="off"
                  autoFocus
                  placeholder={t('auth.credentialPlaceholder')}
                  invalid={Boolean(fieldErrors.credential)}
                />
              </FormField>
              <Button className="auth-submit" type="submit" variant="primary" block loading={loading}>
                {t('auth.signIn')}
              </Button>
            </form>
          )}
        </>
      ) : (
        <form className="auth-form" onSubmit={updateAccount} noValidate>
          <FormField label={t('auth.username')} error={fieldErrors.accountUsername}>
            <Input
              ref={accountUsernameRef}
              value={accountUsername}
              onChange={(event) => {
                setAccountUsername(event.target.value);
                clearFieldError('accountUsername');
              }}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              invalid={Boolean(fieldErrors.accountUsername)}
            />
          </FormField>
          <FormField label={t('auth.currentPassword')} error={fieldErrors.currentPassword}>
            <Input
              ref={currentPasswordRef}
              value={currentPassword}
              onChange={(event) => {
                setCurrentPassword(event.target.value);
                clearFieldError('currentPassword');
              }}
              type="password"
              autoComplete="current-password"
              invalid={Boolean(fieldErrors.currentPassword)}
            />
          </FormField>
          <FormField label={t('auth.newPassword')} error={fieldErrors.newPassword}>
            <Input
              ref={newPasswordRef}
              value={newPassword}
              onChange={(event) => {
                setNewPassword(event.target.value);
                clearFieldError('newPassword');
              }}
              type="password"
              autoComplete="new-password"
              invalid={Boolean(fieldErrors.newPassword)}
            />
          </FormField>
          <FormField label={t('auth.confirmPassword')} error={fieldErrors.confirmPassword}>
            <Input
              ref={confirmPasswordRef}
              value={confirmPassword}
              onChange={(event) => {
                setConfirmPassword(event.target.value);
                clearFieldError('confirmPassword');
              }}
              type="password"
              autoComplete="new-password"
              invalid={Boolean(fieldErrors.confirmPassword)}
            />
          </FormField>
          <div className="auth-actions">
            <Button className="auth-submit" type="submit" variant="primary" block loading={loading}>
              {t('auth.updatePassword')}
            </Button>
            <Button type="button" variant="ghost" disabled={loading} onClick={() => void signOut()}>
              {t('layout.logout')}
            </Button>
          </div>
        </form>
      )}
    </AuthLayout>
  );
}
