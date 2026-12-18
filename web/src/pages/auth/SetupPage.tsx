import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { setupApi } from '@/api/auth';
import { settingsApi } from '@/api/settings';
import { InfoBar, Button, FormField, Input } from '@/components/ui';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import AuthLayout, { AuthBrand } from './AuthLayout';
import './auth.css';

type SetupField = 'username' | 'password' | 'confirmPassword';

interface Branding {
  loginTitle: string;
  loginSubtitle: string;
}

const emptyBranding: Branding = { loginTitle: '', loginSubtitle: '' };

/**
 * First-run setup (UI-AUTH-005) on the Seamark v1.1 auth frame.
 * Defaults stay `admin / admin / admin` and remain editable; creation failure
 * is shown inline; on success the router guard sends `/setup` back to `/login`
 * and the user lands on `/login?setup=1`.
 */
export default function SetupPage() {
  const navigate = useNavigate();
  const { t } = useI18n();
  const [branding, setBranding] = useState<Branding>(emptyBranding);
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('admin');
  const [confirmPassword, setConfirmPassword] = useState('admin');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<SetupField, string>>>({});
  const usernameRef = useRef<HTMLInputElement | null>(null);
  const passwordRef = useRef<HTMLInputElement | null>(null);
  const confirmRef = useRef<HTMLInputElement | null>(null);

  const title = branding.loginTitle || t('app.name');
  const subtitle = branding.loginSubtitle || t('app.subtitle');

  useEffect(() => {
    let active = true;
    void settingsApi
      .publicBranding()
      .then((value) => {
        if (active) setBranding(value);
      })
      .catch(() => {
        if (active) setBranding(emptyBranding);
      });
    return () => {
      active = false;
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    const errors: Partial<Record<SetupField, string>> = {};
    if (!username.trim() || !password) {
      const message = t('auth.required');
      if (!username.trim()) errors.username = message;
      if (!password) errors.password = message;
    }
    if (password && password !== confirmPassword) {
      errors.confirmPassword = t('auth.passwordsDoNotMatch');
    }
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      if (errors.username) usernameRef.current?.focus();
      else if (errors.password) passwordRef.current?.focus();
      else confirmRef.current?.focus();
      return;
    }
    setFieldErrors({});
    setLoading(true);
    try {
      await setupApi.create(username.trim(), password);
      useSessionStore.getState().markSetupComplete();
      await navigate('/login?setup=1');
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('auth.setupFailed'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthLayout>
      <AuthBrand />
      <h1 className="auth-title">{t('auth.setupTitle')}</h1>
      <p className="auth-hint">{t('auth.setupHint')}</p>
      <form className="auth-form" onSubmit={submit} noValidate>
        <FormField label={t('auth.username')} error={fieldErrors.username}>
          <Input
            ref={usernameRef}
            value={username}
            onChange={(event) => {
              setUsername(event.target.value);
              setFieldErrors((previous) => ({ ...previous, username: undefined }));
            }}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
            invalid={Boolean(fieldErrors.username)}
          />
        </FormField>
        <FormField label={t('auth.password')} error={fieldErrors.password}>
          <Input
            ref={passwordRef}
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              setFieldErrors((previous) => ({ ...previous, password: undefined }));
            }}
            type="password"
            autoComplete="new-password"
            invalid={Boolean(fieldErrors.password)}
          />
        </FormField>
        <FormField label={t('auth.confirmPassword')} error={fieldErrors.confirmPassword}>
          <Input
            ref={confirmRef}
            value={confirmPassword}
            onChange={(event) => {
              setConfirmPassword(event.target.value);
              setFieldErrors((previous) => ({ ...previous, confirmPassword: undefined }));
            }}
            type="password"
            autoComplete="new-password"
            invalid={Boolean(fieldErrors.confirmPassword)}
          />
        </FormField>
        {error ? (
          <InfoBar tone="danger" role="alert">
            {error}
          </InfoBar>
        ) : null}
        <Button className="auth-submit" type="submit" variant="primary" block loading={loading}>
          {t('auth.setupSubmit')}
        </Button>
      </form>
    </AuthLayout>
  );
}
