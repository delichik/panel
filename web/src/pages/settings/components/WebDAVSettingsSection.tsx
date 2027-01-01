import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { ExternalLink } from '@/icons';
import { Badge, Button, CopyButton, InfoBar, Input, Switch, useErrorDialog, useToast } from '@/components/ui';
import { settingsApi } from '@/api/settings';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import type {
  RuntimeSettings,
  RuntimeWebDAVMount,
  RuntimeWebDAVSettings,
  RuntimeWebDAVUpdate,
} from '@/types/settings';
import { AutoSaveStatus, SettingsCard, SettingsSection, useAutoSaveLabels } from '../SettingsPrimitives';
import { useDebouncedAutoSave } from '../useDebouncedAutoSave';
import '../settings.css';
import './webdav.css';

export interface WebDAVSettingsSectionHandle {
  cancel: () => void;
  dispose: () => void;
  reload: (source?: RuntimeWebDAVSettings) => void;
}

export interface WebDAVSettingsSectionProps {
  webdavSettings?: RuntimeWebDAVSettings;
  onUpdated?: (settings: RuntimeSettings) => void;
}

const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%';
const PASSWORD_LENGTH = 16;
const PASSWORD_MIN_LENGTH = 8;

function resolveApiErrorMessage(err: unknown, fallback: string) {
  return err instanceof Error && err.message ? err.message : fallback;
}

/**
 * WebDAV partition: enabled switch, endpoint, username, password and per-mount
 * toggles. Auto-saved fields use the shared 500ms debounced controller; the
 * password is an explicit action with its own save button (never auto-saved).
 * Mirrors the legacy WebDAVSettingsSection behaviour (settingsPage.webdav.*).
 */
const WebDAVSettingsSection = forwardRef<WebDAVSettingsSectionHandle, WebDAVSettingsSectionProps>(
  function WebDAVSettingsSection({ webdavSettings, onUpdated }, ref) {
    const { t } = useI18n();
    const session = useSessionStore();
    const toast = useToast();
    const notifyError = useErrorDialog();
    const labels = useAutoSaveLabels();
    const canManageSettings = !session.ready || session.can('settings.manage');

    const [enabled, setEnabled] = useState(false);
    const [username, setUsername] = useState('webdav');
    const [passwordInput, setPasswordInput] = useState('');
    const [mountEnabled, setMountEnabled] = useState<Record<string, boolean>>({});
    const [savingPassword, setSavingPassword] = useState(false);

    const onUpdatedRef = useRef(onUpdated);
    onUpdatedRef.current = onUpdated;
    const syncingRef = useRef(false);
    const stateRef = useRef({ enabled, username, mountEnabled });
    stateRef.current = { enabled, username, mountEnabled };

    const passwordConfigured = Boolean(webdavSettings?.passwordConfigured);
    const passwordTooShort = passwordInput.length > 0 && passwordInput.length < PASSWORD_MIN_LENGTH;
    const endpointPath = webdavSettings?.endpoint || '/webdav/';
    const mounts = useMemo<RuntimeWebDAVMount[]>(
      () =>
        webdavSettings?.mounts?.length
          ? webdavSettings.mounts
          : [{ id: 'backups', path: '/webdav/backups/', readOnly: true, enabled: true }],
      [webdavSettings],
    );

    function fullUrl(path: string) {
      const normalized = path.startsWith('/') ? path : `/${path}`;
      return typeof window === 'undefined' ? normalized : `${window.location.origin}${normalized}`;
    }
    function mountTitle(id: string) {
      const key = `settingsPage.webdav.mount.${id}.title`;
      const value = t(key);
      return value === key ? id : value;
    }
    function mountDescription(id: string) {
      const key = `settingsPage.webdav.mount.${id}.description`;
      const value = t(key);
      return value === key ? '' : value;
    }
    function syncFrom(source?: RuntimeWebDAVSettings) {
      syncingRef.current = true;
      if (source) {
        setEnabled(Boolean(source.enabled));
        setUsername(source.username || 'webdav');
        const nextMounts: Record<string, boolean> = {};
        for (const mount of source.mounts?.length ? source.mounts : mounts) {
          nextMounts[mount.id] = Boolean(mount.enabled);
        }
        setMountEnabled(nextMounts);
        stateRef.current = { enabled: Boolean(source.enabled), username: source.username || 'webdav', mountEnabled: nextMounts };
      }
      syncingRef.current = false;
    }

    function collect(): RuntimeWebDAVUpdate | null {
      const current = stateRef.current;
      if (current.enabled && !passwordConfigured) return null;
      if (current.enabled && !current.username.trim()) return null;
      return {
        enabled: current.enabled,
        username: current.username.trim(),
        mounts: mounts.map((mount) => ({ id: mount.id, enabled: Boolean(current.mountEnabled[mount.id]) })),
      };
    }

    const autoSave = useDebouncedAutoSave<RuntimeWebDAVUpdate, RuntimeSettings>({
      save: (payload) => settingsApi.updateWebDAV(payload),
      onSaved(updated) {
        onUpdatedRef.current?.(updated);
      },
    });
    const statusRef = useRef(autoSave.status);
    statusRef.current = autoSave.status;

    useEffect(() => {
      if (statusRef.current === 'saving' || statusRef.current === 'pending') return;
      syncFrom(webdavSettings);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [webdavSettings]);

    function schedule() {
      if (syncingRef.current) return;
      const payload = collect();
      if (!payload) {
        autoSave.schedule(() => null);
        return;
      }
      autoSave.schedule(() => payload);
    }
    function updateEnabled(next: boolean) {
      setEnabled(next);
      stateRef.current.enabled = next;
      schedule();
    }
    function updateUsername(next: string) {
      setUsername(next);
      stateRef.current.username = next;
      schedule();
    }
    function toggleMount(mount: RuntimeWebDAVMount, next: boolean) {
      const nextMounts = { ...stateRef.current.mountEnabled, [mount.id]: next };
      setMountEnabled(nextMounts);
      stateRef.current.mountEnabled = nextMounts;
      schedule();
    }
    function generatePassword() {
      const values = new Uint32Array(PASSWORD_LENGTH);
      crypto.getRandomValues(values);
      setPasswordInput(Array.from(values, (value) => PASSWORD_ALPHABET[value % PASSWORD_ALPHABET.length]).join(''));
    }
    function openInBrowser(url: string) {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
    async function savePassword() {
      if (!canManageSettings || !passwordInput.trim() || passwordTooShort || savingPassword) return;
      setSavingPassword(true);
      try {
        const updated = await settingsApi.updateWebDAV({ password: passwordInput });
        setPasswordInput('');
        onUpdatedRef.current?.(updated);
        toast.success(t('settingsPage.webdav.passwordSaved'));
      } catch (err) {
        notifyError(resolveApiErrorMessage(err, t('settingsPage.webdav.saveFailed')), err);
      } finally {
        setSavingPassword(false);
      }
    }

    useImperativeHandle(ref, () => ({
      cancel: autoSave.cancel,
      dispose: autoSave.dispose,
      reload: (source?: RuntimeWebDAVSettings) => {
        autoSave.cancel();
        syncFrom(source ?? webdavSettings);
      },
    }));

    const errors: string[] = [];
    if (enabled && !passwordConfigured) errors.push(t('settingsPage.webdav.passwordRequiredBeforeEnable'));
    if (enabled && !username.trim()) errors.push(t('settingsPage.webdav.usernameRequired'));

    return (
      <div className="settings-stack webdav-section">
        <InfoBar tone="info" title={t('settingsPage.webdav.directAccessInfoTitle')}>
          {t('settingsPage.webdav.directAccessInfoMessage')}
        </InfoBar>

        <SettingsSection
          title={t('settingsPage.webdav.serviceTitle')}
          description={t('settingsPage.webdav.serviceDescription')}
          actions={<AutoSaveStatus status={autoSave.status} labels={labels} onRetry={() => void autoSave.flush()} />}
        >
          <SettingsCard
            title={t('settingsPage.webdav.enabled')}
            tip={t('settingsPage.webdav.enabledHint')}
            control={
              <Switch
                checked={enabled}
                disabled={!canManageSettings}
                aria-label={t('settingsPage.webdav.enabled')}
                onChange={updateEnabled}
              />
            }
          />
          {errors.length ? (
            <div className="webdav-inline-pad">
              <InfoBar tone="warning">{errors.join(' ')}</InfoBar>
            </div>
          ) : null}
          <SettingsCard
            stacked
            title={t('settingsPage.webdav.endpoint')}
            tip={t('settingsPage.webdav.endpointHint')}
            control={
              <div className="webdav-url-row">
                <Input
                  readOnly
                  value={fullUrl(endpointPath)}
                  aria-label={t('settingsPage.webdav.endpoint')}
                  className="webdav-url-input"
                  onFocus={(event) => event.currentTarget.select()}
                />
                <CopyButton
                  value={fullUrl(endpointPath)}
                  size="sm"
                  variant="secondary"
                  label={t('common.copy')}
                  copiedLabel={t('common.copied')}
                  onCopied={() => toast.success(t('settingsPage.webdav.urlCopied'))}
                  onError={(err) => notifyError(t('common.copyFailed'), err)}
                />
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<ExternalLink size={14} aria-hidden="true" />}
                  disabled={!webdavSettings?.enabled}
                  title={!webdavSettings?.enabled ? t('settingsPage.webdav.enableFirst') : undefined}
                  onClick={() => openInBrowser(fullUrl(endpointPath))}
                >
                  {t('settingsPage.webdav.openDirect')}
                </Button>
              </div>
            }
          />
          <SettingsCard
            title={t('settingsPage.webdav.username')}
            htmlFor="webdav-username"
            control={
              <Input
                id="webdav-username"
                disabled={!canManageSettings}
                value={username}
                autoComplete="username"
                className="settings-input"
                onChange={(event) => updateUsername(event.target.value)}
              />
            }
          />
          <SettingsCard
            stacked
            title={t('settingsPage.webdav.password')}
            tip={t('settingsPage.webdav.passwordHint')}
            invalid={passwordTooShort}
            control={
              <div className="webdav-password-row">
                <div className="webdav-password-row__input">
                  <Input
                    disabled={!canManageSettings}
                    type="password"
                    autoComplete="new-password"
                    value={passwordInput}
                    aria-label={t('settingsPage.webdav.password')}
                    placeholder={t('settingsPage.webdav.passwordNewPlaceholder')}
                    invalid={passwordTooShort}
                    onChange={(event) => setPasswordInput(event.target.value)}
                  />
                </div>
                <Badge tone={passwordConfigured ? 'success' : 'warning'}>
                  {passwordConfigured ? t('settingsPage.configured') : t('settingsPage.notConfigured')}
                </Badge>
                <Button size="sm" variant="secondary" disabled={!canManageSettings} onClick={generatePassword}>
                  {t('settingsPage.generatePassword')}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  loading={savingPassword}
                  disabled={!canManageSettings || !passwordInput.trim() || passwordTooShort}
                  onClick={() => void savePassword()}
                >
                  {t('settingsPage.savePassword')}
                </Button>
              </div>
            }
            hint={
              passwordTooShort ? (
                <span className="settings-field-error" role="alert">
                  {t('settingsPage.webdav.passwordTooShort')}
                </span>
              ) : null
            }
          />
        </SettingsSection>

        <SettingsSection title={t('settingsPage.webdav.mountsTitle')} description={t('settingsPage.webdav.mountsDescription')}>
          {mounts.map((mount) => (
            <SettingsCard
              key={mount.id}
              stacked
              title={
                <span className="webdav-mount-title">
                  <span>{mountTitle(mount.id)}</span>
                  <Badge tone="neutral">{t('settingsPage.webdav.readOnly')}</Badge>
                </span>
              }
              description={mountDescription(mount.id)}
              control={
                <div className="webdav-mount-row">
                  <div className="webdav-mount-row__main">
                    <Switch
                      checked={Boolean(mountEnabled[mount.id])}
                      disabled={!canManageSettings}
                      label={t('settingsPage.webdav.mountToggle')}
                      onChange={(next) => toggleMount(mount, next)}
                    />
                  </div>
                  <div className="webdav-mount-row__actions">
                    <CopyButton
                      value={fullUrl(mount.path)}
                      size="sm"
                      variant="secondary"
                      label={t('common.copy')}
                      copiedLabel={t('common.copied')}
                      onCopied={() => toast.success(t('settingsPage.webdav.urlCopied'))}
                      onError={(err) => notifyError(t('common.copyFailed'), err)}
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<ExternalLink size={14} aria-hidden="true" />}
                      disabled={!webdavSettings?.enabled || !mountEnabled[mount.id]}
                      title={
                        !webdavSettings?.enabled
                          ? t('settingsPage.webdav.enableFirst')
                          : !mountEnabled[mount.id]
                            ? t('settingsPage.webdav.mountDisabled')
                            : undefined
                      }
                      onClick={() => openInBrowser(fullUrl(mount.path))}
                    >
                      {t('settingsPage.webdav.openDirect')}
                    </Button>
                  </div>
                </div>
              }
            />
          ))}
        </SettingsSection>
      </div>
    );
  },
);

export { WebDAVSettingsSection };
export default WebDAVSettingsSection;
