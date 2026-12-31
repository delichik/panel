import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, RefreshCw } from '@/icons';
import { useI18n } from '@/i18n';
import { Button, Checkbox, Dialog, FormField, InfoBar, Input, Spinner, useToast } from '@/components/ui';
import { rolesApi, usersApi, type AccessRole, type AccessUser, type PermissionCatalog, type PermissionDefinition } from '@/api/access';
import {
  EMPTY_ROLE_FORM,
  EMPTY_USER_FORM,
  firstErrorField,
  groupGrantablePermissions,
  roleDescription,
  togglePermission,
  validateNewPassword,
  validateRoleForm,
  validateUserForm,
  type FieldErrors,
  type RoleFormValues,
  type UserFormValues,
} from './model';

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** Capability caption shown under each grantable permission in the role editor. */
function permissionCaption(
  permission: PermissionDefinition,
  catalog: PermissionCatalog,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  const mode = permission.mode === 'read' ? t('access.roles.readOnly') : t('access.roles.readWrite');
  const parts = [mode];
  if (permission.requires?.length) {
    const labels = permission.requires.map((key) => {
      const dependency = catalog.permissions.find((item) => item.key === key);
      return dependency ? t(dependency.labelKey) : key;
    });
    parts.push(`${t('access.roles.dependsOn')} ${labels.join(', ')}`);
  }
  return parts.join(' · ');
}

/** Shared notice + retry row used when a supporting list fails to load inside a dialog. */
function RetryNotice({ message, onRetry, loading }: { message: string; onRetry: () => void; loading: boolean }) {
  const { t } = useI18n();
  return (
    <InfoBar tone="danger" title={t('common.loadFailed')}>
      <div className="access-notice-body">
        <p>{message}</p>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          icon={<RefreshCw aria-hidden="true" />}
          loading={loading}
          onClick={onRetry}
        >
          {t('common.retry')}
        </Button>
      </div>
    </InfoBar>
  );
}

/* ── Create / edit user ─────────────────────────────────────────────────── */

export interface UserFormDialogProps {
  open: boolean;
  /** `null` creates a user; an existing user switches the dialog to edit. */
  user: AccessUser | null;
  roles: AccessRole[];
  rolesLoading: boolean;
  rolesError: string;
  onRetryRoles: () => void;
  onOpenChange: (open: boolean) => void;
  /** Called after the server confirmed the save; the page closes and refreshes. */
  onSaved: () => void;
}

/**
 * Create / edit dialog for a panel user.
 *
 * Create: username + optional display name + initial password + roles.
 * Edit: display name + roles only; the username is immutable.
 * Validation messages bind to their fields and the first invalid field is
 * focused; server failures stay inline with the user's input preserved.
 */
export function UserFormDialog({
  open,
  user,
  roles,
  rolesLoading,
  rolesError,
  onRetryRoles,
  onOpenChange,
  onSaved,
}: UserFormDialogProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [form, setForm] = useState<UserFormValues>(EMPTY_USER_FORM);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState('');
  const [saving, setSaving] = useState(false);
  const usernameRef = useRef<HTMLInputElement>(null);
  const displayNameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const mode: 'create' | 'edit' = user ? 'edit' : 'create';

  useEffect(() => {
    if (!open) return;
    setForm(
      user
        ? {
            username: user.username,
            displayName: user.displayName,
            password: '',
            roleIds: (user.roles ?? []).map((role) => role.id),
          }
        : EMPTY_USER_FORM,
    );
    setErrors({});
    setServerError('');
    setSaving(false);
  }, [open, user]);

  function patchForm(patch: Partial<UserFormValues>) {
    setForm((previous) => ({ ...previous, ...patch }));
    setServerError('');
    setErrors((previous) => {
      const next = { ...previous };
      for (const field of Object.keys(patch)) delete next[field];
      return next;
    });
  }

  function toggleRole(roleId: string, checked: boolean) {
    patchForm({
      roleIds: checked ? [...form.roleIds, roleId] : form.roleIds.filter((id) => id !== roleId),
    });
  }

  function handleOpenChange(next: boolean) {
    if (saving) return;
    onOpenChange(next);
  }

  async function handleSubmit() {
    if (saving) return;
    const nextErrors = validateUserForm(form, mode);
    setErrors(nextErrors);
    const first = firstErrorField(nextErrors, ['username', 'displayName', 'password']);
    if (first) {
      if (first === 'username') usernameRef.current?.focus();
      else if (first === 'displayName') displayNameRef.current?.focus();
      else passwordRef.current?.focus();
      return;
    }
    setServerError('');
    setSaving(true);
    try {
      if (user) {
        await usersApi.update(user.id, { displayName: form.displayName.trim(), roleIds: form.roleIds });
        toast.success(t('access.users.updated'));
      } else {
        await usersApi.create({
          username: form.username.trim(),
          displayName: form.displayName.trim(),
          password: form.password,
          roleIds: form.roleIds,
        });
        toast.success(t('access.users.created'));
      }
      onSaved();
    } catch (error) {
      setServerError(
        errorMessage(error, t(mode === 'edit' ? 'access.users.updateFailed' : 'access.users.createFailed')),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={handleOpenChange}
      title={t(mode === 'edit' ? 'access.users.editTitle' : 'access.users.createTitle')}
      description={t(mode === 'edit' ? 'accessPage.editUserDescription' : 'accessPage.createUserDescription')}
      closeLabel={t('common.close')}
      dismissible={!saving}
      closeOnBackdrop={!saving}
      footer={
        <div className="access-dialog-actions">
          <Button type="button" variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button type="button" variant="primary" loading={saving} onClick={() => void handleSubmit()}>
            {t(mode === 'edit' ? 'common.save' : 'common.create')}
          </Button>
        </div>
      }
    >
      <div className="access-form-stack">
        {serverError ? (
          <InfoBar tone="danger" title={t(mode === 'edit' ? 'access.users.updateFailed' : 'access.users.createFailed')}>
            {serverError}
          </InfoBar>
        ) : null}

        <FormField
          label={t('access.users.username')}
          required={mode === 'create'}
          hint={mode === 'create' ? t('accessPage.usernameHint') : t('accessPage.usernameLockedHint')}
          error={errors.username ? t(errors.username) : ''}
        >
          <Input
            ref={usernameRef}
            value={form.username}
            disabled={mode === 'edit'}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            invalid={Boolean(errors.username)}
            onChange={(event) => patchForm({ username: event.target.value })}
          />
        </FormField>

        <FormField
          label={t('access.users.displayName')}
          required={mode === 'edit'}
          optional={mode === 'create'}
          error={errors.displayName ? t(errors.displayName) : ''}
        >
          <Input
            ref={displayNameRef}
            value={form.displayName}
            autoComplete="off"
            invalid={Boolean(errors.displayName)}
            onChange={(event) => patchForm({ displayName: event.target.value })}
          />
        </FormField>

        {mode === 'create' ? (
          <FormField
            label={t('access.users.initialPassword')}
            required
            hint={t('accessPage.passwordHint')}
            error={errors.password ? t(errors.password) : ''}
          >
            <Input
              ref={passwordRef}
              type="password"
              value={form.password}
              autoComplete="new-password"
              spellCheck={false}
              invalid={Boolean(errors.password)}
              onChange={(event) => patchForm({ password: event.target.value })}
            />
          </FormField>
        ) : null}

        <fieldset className="access-fieldset">
          <legend className="access-fieldset__legend">{t('access.users.roles')}</legend>
          {rolesError ? (
            <RetryNotice message={rolesError} onRetry={onRetryRoles} loading={rolesLoading} />
          ) : null}
          {rolesLoading && roles.length === 0 ? (
            <p className="access-inline-status" aria-live="polite">
              <Spinner size="sm" decorative />
              <span>{t('common.loading')}</span>
            </p>
          ) : roles.length === 0 ? (
            !rolesError ? <p className="access-hint">{t('access.users.noRoles')}</p> : null
          ) : (
            <div className="access-check-list">
              {roles.map((role) => (
                <Checkbox
                  key={role.id}
                  checked={form.roleIds.includes(role.id)}
                  disabled={role.builtin}
                  onChange={(event) => toggleRole(role.id, event.target.checked)}
                  label={role.name}
                  description={
                    role.builtin
                      ? [roleDescription(role, t), t('accessPage.builtinRoleFixed')].filter(Boolean).join(' · ')
                      : roleDescription(role, t) || undefined
                  }
                />
              ))}
            </div>
          )}
          <p className="access-hint">{t('accessPage.rolesHint')}</p>
        </fieldset>
      </div>
    </Dialog>
  );
}

/* ── Reset user password ────────────────────────────────────────────────── */

export interface ResetPasswordDialogProps {
  open: boolean;
  user: AccessUser | null;
  onOpenChange: (open: boolean) => void;
  /** Called after the server confirmed the reset; the page refreshes users. */
  onReset: () => void;
}

/**
 * Sets a new temporary password. The client enforces the same minimum as the
 * server; success revokes existing sessions and forces a change at next
 * sign-in (server side), so the copy states that impact before submitting.
 */
export function ResetPasswordDialog({ open, user, onOpenChange, onReset }: ResetPasswordDialogProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [password, setPassword] = useState('');
  const [errorKey, setErrorKey] = useState('');
  const [serverError, setServerError] = useState('');
  const [saving, setSaving] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setPassword('');
    setErrorKey('');
    setServerError('');
    setSaving(false);
  }, [open, user]);

  function handleOpenChange(next: boolean) {
    if (saving) return;
    onOpenChange(next);
  }

  async function handleSubmit() {
    if (saving || !user) return;
    const validation = password ? validateNewPassword(password) : 'accessPage.validationResetPasswordRequired';
    if (validation) {
      setErrorKey(validation);
      passwordRef.current?.focus();
      return;
    }
    setErrorKey('');
    setServerError('');
    setSaving(true);
    try {
      await usersApi.resetPassword(user.id, password);
      toast.success(t('access.users.passwordReset'));
      onOpenChange(false);
      onReset();
    } catch (error) {
      setServerError(errorMessage(error, t('access.users.resetPasswordFailed')));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={handleOpenChange}
      title={t('access.users.resetPasswordTitle')}
      description={user ? t('accessPage.resetPasswordDescription', { name: user.username }) : ''}
      closeLabel={t('common.close')}
      dismissible={!saving}
      closeOnBackdrop={!saving}
      footer={
        <div className="access-dialog-actions">
          <Button type="button" variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button type="button" variant="primary" loading={saving} onClick={() => void handleSubmit()}>
            {t('common.save')}
          </Button>
        </div>
      }
    >
      <div className="access-form-stack">
        {serverError ? (
          <InfoBar tone="danger" title={t('access.users.resetPasswordFailed')}>
            {serverError}
          </InfoBar>
        ) : null}
        <FormField
          label={t('auth.newPassword')}
          required
          hint={t('accessPage.passwordMinHint')}
          error={errorKey ? t(errorKey) : ''}
        >
          <Input
            ref={passwordRef}
            type="password"
            value={password}
            autoComplete="new-password"
            spellCheck={false}
            invalid={Boolean(errorKey)}
            onChange={(event) => {
              setPassword(event.target.value);
              setServerError('');
              if (errorKey) setErrorKey('');
            }}
          />
        </FormField>
      </div>
    </Dialog>
  );
}

/* ── Create / edit role ─────────────────────────────────────────────────── */

export interface RoleFormDialogProps {
  open: boolean;
  /** `null` creates a role; an existing role switches the dialog to edit. */
  role: AccessRole | null;
  catalog: PermissionCatalog | null;
  catalogLoading: boolean;
  catalogError: string;
  onRetryCatalog: () => void;
  onOpenChange: (open: boolean) => void;
  /** Called after the server confirmed the save; the page closes and refreshes. */
  onSaved: () => void;
}

/**
 * Create / edit dialog for a custom role. Only grantable permissions are
 * offered, grouped in catalog order; checking a permission pulls in its
 * required dependencies and unchecking one drops every dependent permission.
 * Editing states how many users the role currently affects.
 */
export function RoleFormDialog({
  open,
  role,
  catalog,
  catalogLoading,
  catalogError,
  onRetryCatalog,
  onOpenChange,
  onSaved,
}: RoleFormDialogProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [form, setForm] = useState<RoleFormValues>(EMPTY_ROLE_FORM);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState('');
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const permissionsRef = useRef<HTMLFieldSetElement>(null);

  const isEdit = Boolean(role);
  const groups = groupGrantablePermissions(catalog);

  useEffect(() => {
    if (!open) return;
    setForm(
      role
        ? { name: role.name, description: role.description, permissionKeys: [...role.permissionKeys] }
        : EMPTY_ROLE_FORM,
    );
    setErrors({});
    setServerError('');
    setSaving(false);
  }, [open, role]);

  function patchField(patch: Partial<Pick<RoleFormValues, 'name' | 'description'>>) {
    setForm((previous) => ({ ...previous, ...patch }));
    setServerError('');
    setErrors((previous) => {
      const next = { ...previous };
      for (const field of Object.keys(patch)) delete next[field];
      return next;
    });
  }

  function handleTogglePermission(key: string, checked: boolean) {
    setForm((previous) => ({
      ...previous,
      permissionKeys: togglePermission(catalog, previous.permissionKeys, key, checked),
    }));
    setServerError('');
    setErrors((previous) => {
      if (!previous.permissions) return previous;
      const next = { ...previous };
      delete next.permissions;
      return next;
    });
  }

  function handleOpenChange(next: boolean) {
    if (saving) return;
    onOpenChange(next);
  }

  async function handleSubmit() {
    if (saving) return;
    const nextErrors = validateRoleForm(form);
    setErrors(nextErrors);
    const first = firstErrorField(nextErrors, ['name', 'permissions']);
    if (first) {
      if (first === 'name') nameRef.current?.focus();
      else permissionsRef.current?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.focus();
      return;
    }
    setServerError('');
    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        description: form.description.trim(),
        permissionKeys: form.permissionKeys,
      };
      if (role) await rolesApi.update(role.id, payload);
      else await rolesApi.create(payload);
      toast.success(t('access.roles.saved'));
      onSaved();
    } catch (error) {
      setServerError(errorMessage(error, t('access.roles.saveFailed')));
    } finally {
      setSaving(false);
    }
  }

  let permissionsBody: ReactNode;
  if (catalogLoading && !catalog) {
    permissionsBody = (
      <p className="access-inline-status" aria-live="polite">
        <Spinner size="sm" decorative />
        <span>{t('accessPage.catalogLoading')}</span>
      </p>
    );
  } else if (!catalog) {
    permissionsBody = catalogError ? null : <p className="access-hint">{t('accessPage.catalogLoading')}</p>;
  } else if (groups.length === 0) {
    permissionsBody = <p className="access-hint">{t('accessPage.noGrantablePermissions')}</p>;
  } else {
    permissionsBody = (
      <div className="access-permission-groups">
        {groups.map((group) => (
          <div className="access-permission-group" key={group.key}>
            <div className="access-permission-group__title">{t(group.labelKey)}</div>
            <div className="access-permission-list">
              {group.permissions.map((permission) => (
                <div className="access-permission" key={permission.key}>
                  <Checkbox
                    checked={form.permissionKeys.includes(permission.key)}
                    onChange={(event) => handleTogglePermission(permission.key, event.target.checked)}
                    label={t(permission.labelKey)}
                  />
                  <span className="access-permission__meta">{permissionCaption(permission, catalog, t)}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={handleOpenChange}
      title={t(isEdit ? 'access.roles.editTitle' : 'access.roles.createTitle')}
      size="lg"
      className="access-role-dialog"
      closeLabel={t('common.close')}
      dismissible={!saving}
      closeOnBackdrop={!saving}
      footer={
        <div className="access-dialog-actions">
          <Button type="button" variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button type="button" variant="primary" loading={saving} onClick={() => void handleSubmit()}>
            {t(role ? 'common.save' : 'common.create')}
          </Button>
        </div>
      }
    >
      <div className="access-form-stack">
        {serverError ? (
          <InfoBar tone="danger" title={t('access.roles.saveFailed')}>
            {serverError}
          </InfoBar>
        ) : null}
        <InfoBar tone="info">
          {isEdit && role ? t('accessPage.roleImpact', { count: role.userCount }) : t('accessPage.roleImpactNew')}
        </InfoBar>
        <FormField label={t('access.roles.name')} required error={errors.name ? t(errors.name) : ''}>
          <Input
            ref={nameRef}
            value={form.name}
            autoComplete="off"
            invalid={Boolean(errors.name)}
            onChange={(event) => patchField({ name: event.target.value })}
          />
        </FormField>
        <FormField label={t('access.roles.description')}>
          <Input
            value={form.description}
            autoComplete="off"
            onChange={(event) => patchField({ description: event.target.value })}
          />
        </FormField>
        <fieldset
          ref={permissionsRef}
          className="access-fieldset"
          aria-describedby={errors.permissions ? 'access-role-permissions-error' : undefined}
        >
          <legend className="access-fieldset__legend">
            {t('access.roles.permissions')}
            <span className="access-required" aria-hidden="true">
              *
            </span>
            <span className="sr-only"> ({t('ui.required')})</span>
          </legend>
          {catalogError ? (
            <RetryNotice message={catalogError} onRetry={onRetryCatalog} loading={catalogLoading} />
          ) : null}
          {permissionsBody}
          {errors.permissions ? (
            <p className="access-field-error" id="access-role-permissions-error" role="alert">
              <AlertCircle aria-hidden="true" />
              <span>{t(errors.permissions)}</span>
            </p>
          ) : null}
        </fieldset>
      </div>
    </Dialog>
  );
}
