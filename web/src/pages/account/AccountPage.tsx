import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Eye, Plus, RefreshCw, Trash2 } from '@/icons';
import {
  accessCredentialsApi,
  type AccessCredential,
  type AccessCredentialCreated,
} from '@/api/access';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  CopyButton,
  Dialog,
  EmptyState,
  FormField,
  IconButton,
  InfoBar,
  Input,
  RadioGroup,
  Spinner,
  Table,
  TableEmptyRow,
  useErrorDialog,
  useToast,
} from '@/components/ui';
import { Page, PageBody, PageHeader } from '@/components/layout/Page';
import { PropertyList, type PropertyListItem } from '@/components/ui/PropertyList';
import { SettingsCard, SettingsSection } from '@/pages/settings/SettingsPrimitives';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import { formatCountdown, formatDateTime, remainingSeconds } from '@/utils/datetime';
import '@/pages/settings/settings.css';
import './account.css';
import ServiceTokensSection from './ServiceTokensSection';

type CredentialScope = 'readonly' | 'readwrite';

const EXPIRY_MIN_MINUTES = 1;
const EXPIRY_MAX_MINUTES = 120;
const EXPIRY_DEFAULT_MINUTES = 15;
const NOTE_MAX_LENGTH = 200;

export default function AccountPage() {
  const { t } = useI18n();
  const session = useSessionStore();
  const notifyError = useErrorDialog();
  const toast = useToast();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState('');

  const [credentials, setCredentials] = useState<AccessCredential[]>([]);
  const [credentialsLoading, setCredentialsLoading] = useState(false);
  const [credentialsError, setCredentialsError] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<AccessCredentialCreated | null>(null);
  const [note, setNote] = useState('');
  const [minutes, setMinutes] = useState<string>(String(EXPIRY_DEFAULT_MINUTES));
  const [scope, setScope] = useState<CredentialScope>('readonly');
  const [allowManagement, setAllowManagement] = useState(false);
  const [allowSecrets, setAllowSecrets] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<AccessCredential | null>(null);
  const [viewTarget, setViewTarget] = useState<AccessCredential | null>(null);
  const [viewedToken, setViewedToken] = useState('');
  const [viewingToken, setViewingToken] = useState(false);

  const [nowMs, setNowMs] = useState(() => Date.now());

  const credentialsRef = useRef<AccessCredential[]>([]);
  credentialsRef.current = credentials;
  const credentialsLoadingRef = useRef(false);
  credentialsLoadingRef.current = credentialsLoading;
  const autoRefreshingExpired = useRef(false);
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const expiredRefreshSentRef = useRef<Set<string>>(new Set());

  const isTempCredential = session.authKind === 'credential';
  const canManageAccess = session.canAny([
    'access.users.manage',
    'access.roles.manage',
    'access.credentials.manage',
  ]);
  const canReadSecrets = session.canAny(['secrets.read', 'keyassets.export']);

  const actingUserLabel = (() => {
    const display = session.displayName.trim();
    const username = session.username.trim();
    if (display && username && display !== username) return `${display} (${username})`;
    return display || username || '—';
  })();

  const sessionRemainingLabel = (() => {
    const secs = remainingSeconds(session.expiresAt, nowMs);
    return secs > 0
      ? t('layout.tempCredential.remaining', { time: formatCountdown(secs) })
      : t('account.credentials.statusValue.expired');
  })();

  const loadCredentials = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setCredentialsLoading(true);
    setCredentialsError('');
    try {
      const result = await accessCredentialsApi.list();
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      const items = Array.isArray(result?.items) ? result.items : [];
      setCredentials(items);
      const activeIds = new Set(items.filter((item) => item.status === 'active').map((item) => item.id));
      for (const id of expiredRefreshSentRef.current) {
        if (!activeIds.has(id)) expiredRefreshSentRef.current.delete(id);
      }
    } catch (err) {
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      setCredentialsError(err instanceof Error && err.message ? err.message : t('account.credentials.loadFailed'));
    } finally {
      if (mountedRef.current && seq === requestSeqRef.current) {
        setCredentialsLoading(false);
      }
    }
  }, [t]);

  const loadCredentialsRef = useRef(loadCredentials);
  loadCredentialsRef.current = loadCredentials;

  useEffect(() => {
    mountedRef.current = true;
    void loadCredentialsRef.current();
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      const newlyExpiredIds = credentialsRef.current
        .filter(
          (item) =>
            item.status === 'active' &&
            remainingSeconds(item.expiresAt, now) === 0 &&
            !expiredRefreshSentRef.current.has(item.id),
        )
        .map((item) => item.id);
      if (newlyExpiredIds.length > 0 && !autoRefreshingExpired.current && !credentialsLoadingRef.current) {
        for (const id of newlyExpiredIds) expiredRefreshSentRef.current.add(id);
        autoRefreshingExpired.current = true;
        void loadCredentialsRef.current().finally(() => {
          autoRefreshingExpired.current = false;
        });
      }
    }, 1000);
    return () => {
      mountedRef.current = false;
      window.clearInterval(timer);
    };
  }, []);

  function formatCredentialOwner(row: AccessCredential) {
    const display = (row.displayName ?? '').trim();
    const username = (row.username ?? '').trim();
    if (display && username && display !== username) return `${display} (${username})`;
    return display || username || actingUserLabel;
  }

  function formatCredentialRemaining(row: AccessCredential) {
    if (row.status !== 'active') return '—';
    const secs = remainingSeconds(row.expiresAt, nowMs);
    if (secs <= 0) return t('account.credentials.statusValue.expired');
    return t('layout.tempCredential.remaining', { time: formatCountdown(secs) });
  }

  function setCreateDialogOpen(open: boolean) {
    if (creating && !open) return;
    setCreateOpen(open);
    if (!open) setCreated(null);
  }

  async function savePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingPassword) return;
    setPasswordError('');
    if (!currentPassword || !newPassword) {
      setPasswordError(t('auth.changePasswordRequiredFields'));
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError(t('auth.newPasswordTooShort'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError(t('auth.passwordsDoNotMatch'));
      return;
    }
    setSavingPassword(true);
    try {
      await session.updateAccount({ currentPassword, newPassword });
      toast.success(t('auth.passwordChangedRelogin'));
      window.location.assign('/login?changed=1');
    } catch (err) {
      notifyError(t('auth.changePasswordFailed'), err);
    } finally {
      setSavingPassword(false);
    }
  }

  function openCreate() {
    setNote('');
    setMinutes(String(EXPIRY_DEFAULT_MINUTES));
    setScope('readonly');
    setAllowManagement(false);
    setAllowSecrets(false);
    setCreated(null);
    setCreateOpen(true);
  }

  async function createCredential() {
    if (creating) return;
    setCreating(true);
    try {
      const parsed = Number(minutes);
      const clamped = Math.min(
        EXPIRY_MAX_MINUTES,
        Math.max(EXPIRY_MIN_MINUTES, Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : EXPIRY_MIN_MINUTES),
      );
      const result = await accessCredentialsApi.create({
        note: note.trim(),
        expiresInSeconds: clamped * 60,
        scope,
        allowManagement: scope === 'readwrite' && allowManagement,
        allowSecrets: canReadSecrets && allowSecrets,
      });
      setCreated(result);
      await loadCredentialsRef.current();
    } catch (err) {
      notifyError(t('account.credentials.createFailed'), err);
    } finally {
      setCreating(false);
    }
  }

  async function openViewToken(row: AccessCredential) {
    setViewTarget(row);
    setViewedToken('');
    setViewingToken(true);
    try {
      const res = await accessCredentialsApi.revealToken(row.id);
      setViewedToken(res.token);
    } catch (err) {
      setViewTarget(null);
      notifyError(t('account.credentials.revealFailed'), err);
    } finally {
      setViewingToken(false);
    }
  }

  async function revoke() {
    if (!revokeTarget) return;
    try {
      await accessCredentialsApi.revoke(revokeTarget.id);
      toast.success(t('account.credentials.revoked'));
      setRevokeTarget(null);
    } catch (err) {
      notifyError(t('account.credentials.revokeFailed'), err);
    } finally {
      await loadCredentialsRef.current();
    }
  }

  const profileItems: PropertyListItem[] = useMemo(
    () => [
      { key: 'username', label: t('auth.username'), value: session.user?.username || '—' },
      { key: 'displayName', label: t('access.users.displayName'), value: session.user?.displayName || '—' },
      { key: 'roles', label: t('account.profile.roles'), value: session.roles.map((role) => role.name).join(', ') || '—' },
    ],
    [session.roles, session.user?.displayName, session.user?.username, t],
  );

  const showTable = !(credentialsError && !credentials.length);
  const columnCount = 7;
  const expiryOptions = useMemo(
    () => [
      { value: 'readonly', label: t('account.credentials.scopeValue.readonly') },
      { value: 'readwrite', label: t('account.credentials.scopeValue.readwrite') },
    ],
    [t],
  );

  return (
    <Page width="full" className="account-page-frame">
      <PageHeader title={t('routes.account.title')} />
      <PageBody>
        <div className="account-page">
          {isTempCredential ? (
            <InfoBar tone="warning">
              {t('account.credentialSession.notice', {
                user: actingUserLabel,
                scope: t(`account.credentials.scopeValue.${session.credentialScope || 'readonly'}`),
                remaining: sessionRemainingLabel,
              })}
            </InfoBar>
          ) : null}

          <SettingsSection title={t('account.profile.title')} description={t('account.profile.description')}>
            <div className="account-property">
              <PropertyList items={profileItems} columns={3} />
            </div>
          </SettingsSection>

          {!isTempCredential ? (
            <SettingsSection title={t('account.password.title')} description={t('account.password.description')}>
              <SettingsCard stacked className="account-form-card">
                <form className="account-form" onSubmit={savePassword} noValidate>
                  <FormField label={t('auth.currentPassword')}>
                    <Input
                      type="password"
                      value={currentPassword}
                      onChange={(event) => setCurrentPassword(event.target.value)}
                      autoComplete="current-password"
                      disabled={savingPassword}
                    />
                  </FormField>
                  <FormField label={t('auth.newPassword')}>
                    <Input
                      type="password"
                      value={newPassword}
                      onChange={(event) => setNewPassword(event.target.value)}
                      autoComplete="new-password"
                      disabled={savingPassword}
                    />
                  </FormField>
                  <FormField label={t('auth.confirmPassword')}>
                    <Input
                      type="password"
                      value={confirmPassword}
                      onChange={(event) => setConfirmPassword(event.target.value)}
                      autoComplete="new-password"
                      disabled={savingPassword}
                    />
                  </FormField>
                  {passwordError ? <InfoBar tone="danger">{passwordError}</InfoBar> : null}
                  <div className="account-form__actions">
                    <Button type="submit" variant="primary" loading={savingPassword}>
                      {t('common.save')}
                    </Button>
                  </div>
                </form>
              </SettingsCard>
            </SettingsSection>
          ) : null}

          <SettingsSection
            title={t('account.credentials.title')}
            description={t('account.credentials.description')}
            actions={
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  loading={credentialsLoading}
                  icon={<RefreshCw size={14} aria-hidden="true" />}
                  onClick={() => void loadCredentials()}
                >
                  {t('common.refresh')}
                </Button>
                {!isTempCredential ? (
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<Plus size={14} aria-hidden="true" />}
                    onClick={openCreate}
                  >
                    {t('account.credentials.create')}
                  </Button>
                ) : null}
              </>
            }
          >
            {!showTable ? (
              <div className="account-inline-pad">
                <EmptyState
                  title={t('common.loadFailed')}
                  description={credentialsError}
                  action={
                    <Button
                      size="sm"
                      loading={credentialsLoading}
                      icon={<RefreshCw size={14} aria-hidden="true" />}
                      onClick={() => void loadCredentials()}
                    >
                      {t('common.retry')}
                    </Button>
                  }
                />
              </div>
            ) : (
              <>
                {credentialsError ? (
                  <div className="account-inline-pad">
                    <InfoBar tone="warning">
                      <div className="account-inline-bar">
                        <span>{credentialsError}</span>
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={credentialsLoading}
                          onClick={() => void loadCredentials()}
                        >
                          {t('common.retry')}
                        </Button>
                      </div>
                    </InfoBar>
                  </div>
                ) : null}
                <div className="account-table">
                  <Table wrapped={false}>
                    <thead>
                      <tr>
                        <th scope="col">{t('account.credentials.note')}</th>
                        <th scope="col">{t('account.credentials.actingUser')}</th>
                        <th scope="col">{t('account.credentials.scope')}</th>
                        <th scope="col">{t('common.status')}</th>
                        <th scope="col">{t('account.credentials.remaining')}</th>
                        <th scope="col">{t('account.credentials.expiresAt')}</th>
                        <th scope="col" className="account-col-actions">
                          <span className="sr-only">{t('common.actions')}</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {credentialsLoading && !credentials.length ? (
                        <TableEmptyRow colSpan={columnCount}>
                          <span className="account-table__loading">
                            <Spinner size="sm" decorative />
                            {t('common.loading')}
                          </span>
                        </TableEmptyRow>
                      ) : credentials.length === 0 ? (
                        <TableEmptyRow colSpan={columnCount}>
                          <EmptyState compact title={t('account.credentials.empty')} />
                        </TableEmptyRow>
                      ) : (
                        credentials.map((row) => (
                          <tr key={row.id} className="account-row">
                            <td className="account-col-note">
                              <div className="account-cred__note">
                                <span>{row.note || '—'}</span>
                                <span className="account-cred__prefix">{row.tokenPrefix}…</span>
                              </div>
                            </td>
                            <td className="account-col-owner">
                              <span className="account-cell-label">{t('account.credentials.actingUser')}</span>
                              {formatCredentialOwner(row)}
                            </td>
                            <td className="account-col-scope">
                              <span className="account-cell-label">{t('account.credentials.scope')}</span>
                              {t(`account.credentials.scopeValue.${row.scope}`)}
                            </td>
                            <td className="account-col-status">
                              <Badge tone={row.status === 'active' ? 'success' : 'neutral'}>
                                {t(`account.credentials.statusValue.${row.status}`)}
                              </Badge>
                            </td>
                            <td className="account-col-remaining">
                              <span className="account-cell-label">{t('account.credentials.remaining')}</span>
                              {formatCredentialRemaining(row)}
                            </td>
                            <td className="account-col-expires">
                              <span className="account-cell-label">{t('account.credentials.expiresAt')}</span>
                              {formatDateTime(row.expiresAt)}
                            </td>
                            <td className="account-col-actions">
                              <div className="account-row-actions">
                                {!isTempCredential && row.canRevealToken ? (
                                  <IconButton
                                    label={t('account.credentials.viewToken')}
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => void openViewToken(row)}
                                  >
                                    <Eye size={15} aria-hidden="true" />
                                  </IconButton>
                                ) : null}
                                <IconButton
                                  label={t('account.credentials.revoke')}
                                  variant="ghost"
                                  size="sm"
                                  disabled={
                                    row.status !== 'active' ||
                                    (isTempCredential && session.credentialScope === 'readonly')
                                  }
                                  onClick={() => setRevokeTarget(row)}
                                >
                                  <Trash2 size={15} aria-hidden="true" />
                                </IconButton>
                              </div>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </Table>
                </div>
              </>
            )}
          </SettingsSection>

          {!isTempCredential && session.can('facilities.manage') ? (
            <ServiceTokensSection />
          ) : null}
        </div>
      </PageBody>

      <Dialog
        open={createOpen}
        onOpenChange={setCreateDialogOpen}
        title={created ? t('account.credentials.createTitle') : t('account.credentials.createTitle')}
        size="lg"
        dismissible={!creating}
        closeOnBackdrop={!creating}
        footer={
          created ? (
            <Button variant="primary" onClick={() => setCreateDialogOpen(false)}>
              {t('common.close')}
            </Button>
          ) : (
            <>
              <Button disabled={creating} onClick={() => setCreateDialogOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button variant="primary" loading={creating} onClick={() => void createCredential()}>
                {t('common.create')}
              </Button>
            </>
          )
        }
      >
        <div className="account-dialog-body">
          {!created ? (
            <>
              <FormField label={t('account.credentials.note')}>
                <Input
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  maxLength={NOTE_MAX_LENGTH}
                  placeholder={t('account.credentials.notePlaceholder')}
                  disabled={creating}
                />
              </FormField>
              <FormField label={t('account.credentials.expiry')}>
                <Input
                  type="number"
                  inputMode="numeric"
                  value={minutes}
                  min={EXPIRY_MIN_MINUTES}
                  max={EXPIRY_MAX_MINUTES}
                  step={1}
                  onChange={(event) => setMinutes(event.target.value)}
                  disabled={creating}
                />
              </FormField>
              <div className="account-dialog-field">
                <span className="account-dialog-label">{t('account.credentials.scope')}</span>
                <RadioGroup
                  name="credential-scope"
                  value={scope}
                  onChange={(value) => setScope(value as CredentialScope)}
                  options={expiryOptions}
                  orientation="vertical"
                />
              </div>
              {canReadSecrets ? (
                <Checkbox
                  checked={allowSecrets}
                  onChange={(event) => setAllowSecrets(event.target.checked)}
                  label={t('account.credentials.allowSecrets')}
                  disabled={creating}
                />
              ) : null}
              {canManageAccess ? (
                <>
                  <Checkbox
                    checked={allowManagement}
                    onChange={(event) => setAllowManagement(event.target.checked)}
                    disabled={creating || scope !== 'readwrite'}
                    label={t('account.credentials.allowManagement')}
                  />
                  {scope === 'readwrite' || allowManagement ? (
                    <InfoBar tone="warning">{t('account.credentials.allowManagementHint')}</InfoBar>
                  ) : null}
                </>
              ) : null}
            </>
          ) : (
            <>
              <div className="account-token-row">
                <Input
                  value={created.token}
                  readOnly
                  className="account-token-input"
                  onFocus={(event) => event.currentTarget.select()}
                  aria-label={t('account.credentials.viewTokenTitle')}
                />
                <CopyButton
                  value={created.token}
                  iconOnly
                  variant="secondary"
                  size="md"
                  label={t('common.copy')}
                  onCopied={() => toast.success(t('common.copied'))}
                />
              </div>
              <p className="account-meta">
                {t('account.credentials.expiresAt')}: {formatDateTime(created.expiresAt)}
              </p>
            </>
          )}
        </div>
      </Dialog>

      <Dialog
        open={Boolean(viewTarget)}
        title={t('account.credentials.viewTokenTitle')}
        size="lg"
        onOpenChange={(open) => {
          if (!open) {
            setViewTarget(null);
            setViewedToken('');
          }
        }}
        footer={
          <Button
            variant="primary"
            onClick={() => {
              setViewTarget(null);
              setViewedToken('');
            }}
          >
            {t('common.close')}
          </Button>
        }
      >
        <div className="account-dialog-body">
          <div className="account-token-row">
            <Input
              value={viewingToken ? t('common.loading') : viewedToken}
              readOnly
              className="account-token-input"
              onFocus={(event) => event.currentTarget.select()}
              aria-label={t('account.credentials.viewTokenTitle')}
            />
            <CopyButton
              value={viewedToken}
              iconOnly
              variant="secondary"
              size="md"
              label={t('common.copy')}
              disabled={viewingToken || !viewedToken}
              onCopied={() => toast.success(t('common.copied'))}
            />
          </div>
          {viewTarget ? (
            <p className="account-meta">
              {t('account.credentials.expiresAt')}: {formatDateTime(viewTarget.expiresAt)}
            </p>
          ) : null}
        </div>
      </Dialog>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        tone="danger"
        title={t('account.credentials.revokeTitle')}
        description={
          revokeTarget
            ? t('account.credentials.revokeConfirm', {
                name: revokeTarget.note.trim() || revokeTarget.tokenPrefix,
              })
            : ''
        }
        confirmLabel={t('account.credentials.revoke')}
        cancelLabel={t('common.cancel')}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        onConfirm={() => revoke()}
      />
    </Page>
  );
}
