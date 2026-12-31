import type { AccessRole, AccessUser, PermissionCatalog, PermissionDefinition } from '@/api/access';

/** URL section of the access page. Only `users` and `roles` are routable. */
export type AccessSection = 'users' | 'roles';

/**
 * Status filter as presented in the toolbar. `all` maps to an omitted API
 * parameter — the shared `Select` treats an empty string as "nothing chosen"
 * and would render a second, disabled placeholder option for it.
 */
export type UserStatusFilter = 'all' | 'active' | 'disabled';

/** Page size for the server-paginated users table (`GET /users?page&pageSize`). */
export const USER_PAGE_SIZE = 20;
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 64;
/** The server accepts at most 72 UTF-8 bytes (bcrypt truncation boundary). */
export const PASSWORD_MAX_BYTES = 72;
export const PASSWORD_MIN_CHARS = 8;
export const ROLE_NAME_MAX = 80;

/** Field name → i18n key of the message shown under that field. */
export type FieldErrors = Record<string, string>;

export interface UserFormValues {
  username: string;
  displayName: string;
  password: string;
  roleIds: string[];
}

export interface RoleFormValues {
  name: string;
  description: string;
  permissionKeys: string[];
}

export interface PermissionGroupView {
  key: string;
  labelKey: string;
  order: number;
  permissions: PermissionDefinition[];
}

/** i18n keys for built-in roles whose seeded description is not localized. */
const BUILTIN_ROLE_DESCRIPTION_KEYS: Record<string, string> = {
  administrator: 'accessPage.builtinRoleAdministratorDescription',
  operator: 'accessPage.builtinRoleOperatorDescription',
  auditor: 'accessPage.builtinRoleAuditorDescription',
};

/**
 * Localized description key for a known built-in role. Returns `undefined` for
 * custom or unknown roles so callers fall back to the server-provided text.
 * Keys are matched regardless of the `builtin` flag: the mock seeds Operator
 * and Auditor with `builtin: false` while the backend seeds Administrator as
 * the only protected built-in role.
 */
export function builtinRoleDescriptionKey(
  role: Pick<AccessRole, 'key' | 'name' | 'builtin'>,
): string | undefined {
  const key = (role.key ?? '').trim().toLowerCase();
  if (key && BUILTIN_ROLE_DESCRIPTION_KEYS[key]) return BUILTIN_ROLE_DESCRIPTION_KEYS[key];
  if (!role.builtin) return undefined;
  return BUILTIN_ROLE_DESCRIPTION_KEYS[role.name.trim().toLowerCase()];
}

/** Localized role description with the raw server text as the fallback. */
export function roleDescription(
  role: Pick<AccessRole, 'key' | 'name' | 'builtin' | 'description'>,
  t: (key: string) => string,
): string {
  const key = builtinRoleDescriptionKey(role);
  return key ? t(key) : role.description;
}

export const EMPTY_USER_FORM: UserFormValues = { username: '', displayName: '', password: '', roleIds: [] };
export const EMPTY_ROLE_FORM: RoleFormValues = { name: '', description: '', permissionKeys: [] };

/** Count UTF-8 bytes the same way the Go backend counts a password's bytes. */
export function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
  }
  return bytes;
}

export function validateUsername(value: string): string | undefined {
  const username = value.trim();
  if (!username) return 'accessPage.validationUsernameRequired';
  if (username.length < USERNAME_MIN || username.length > USERNAME_MAX) return 'accessPage.validationUsernameLength';
  if (!/^[A-Za-z0-9._-]+$/.test(username)) return 'accessPage.validationUsernameFormat';
  return undefined;
}

export function validateNewPassword(value: string): string | undefined {
  if (!value) return 'accessPage.validationPasswordRequired';
  if ([...value].length < PASSWORD_MIN_CHARS) return 'auth.newPasswordTooShort';
  if (utf8ByteLength(value) > PASSWORD_MAX_BYTES) return 'accessPage.validationPasswordTooLong';
  return undefined;
}

export function validateRoleName(value: string): string | undefined {
  const name = value.trim();
  if (!name) return 'accessPage.validationRoleNameRequired';
  if ([...name].length > ROLE_NAME_MAX) return 'accessPage.validationRoleNameTooLong';
  return undefined;
}

/**
 * Create validates the username and initial password; edit keeps the username
 * immutable and only requires a non-empty display name. Display name stays
 * optional on create (the server falls back to the username).
 */
export function validateUserForm(values: UserFormValues, mode: 'create' | 'edit'): FieldErrors {
  const errors: FieldErrors = {};
  if (mode === 'create') {
    const username = validateUsername(values.username);
    if (username) errors.username = username;
    const password = validateNewPassword(values.password);
    if (password) errors.password = password;
  } else if (!values.displayName.trim()) {
    errors.displayName = 'accessPage.validationDisplayNameRequired';
  }
  return errors;
}

export function validateRoleForm(values: RoleFormValues): FieldErrors {
  const errors: FieldErrors = {};
  const name = validateRoleName(values.name);
  if (name) errors.name = name;
  if (values.permissionKeys.length === 0) errors.permissions = 'accessPage.validationPermissionsRequired';
  return errors;
}

/** First field (in visual order) that carries a validation error. */
export function firstErrorField(errors: FieldErrors, order: string[]): string | undefined {
  return order.find((field) => Boolean(errors[field]));
}

/**
 * Grantable permissions grouped in catalog order. Non-grantable permissions
 * are never offered; groups without offerable permissions disappear.
 */
export function groupGrantablePermissions(catalog: PermissionCatalog | null): PermissionGroupView[] {
  if (!catalog) return [];
  return catalog.groups
    .map((group) => ({
      key: group.key,
      labelKey: group.labelKey,
      order: group.order,
      permissions: catalog.permissions.filter(
        (permission) => permission.group === group.key && permission.grantable,
      ),
    }))
    .filter((group) => group.permissions.length > 0)
    .sort((a, b) => a.order - b.order);
}

/**
 * Toggle one permission while preserving the dependency contract:
 * checking adds every transitive `requires` entry; unchecking removes the
 * permission and every dependent that transitively requires it, so a saved
 * role can never contain a permission whose prerequisite is missing.
 */
export function togglePermission(
  catalog: PermissionCatalog | null,
  selected: string[],
  key: string,
  checked: boolean,
): string[] {
  const all = catalog?.permissions ?? [];
  const next = new Set(selected);
  if (checked) {
    const addWithDependencies = (value: string) => {
      if (next.has(value)) return;
      next.add(value);
      for (const dependency of all.find((permission) => permission.key === value)?.requires ?? []) {
        addWithDependencies(dependency);
      }
    };
    addWithDependencies(key);
  } else {
    const removal = new Set([key]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const permission of all) {
        if (removal.has(permission.key)) continue;
        if ((permission.requires ?? []).some((dependency) => removal.has(dependency))) {
          removal.add(permission.key);
          changed = true;
        }
      }
    }
    for (const value of removal) next.delete(value);
  }
  return [...next];
}

/** Client-side role filter: name or description, case-insensitive. */
export function filterRoles(
  roles: AccessRole[],
  query: string,
  descriptionOf: (role: AccessRole) => string = (role) => role.description,
): AccessRole[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return roles;
  return roles.filter(
    (role) =>
      role.name.toLowerCase().includes(needle) || (descriptionOf(role) ?? '').toLowerCase().includes(needle),
  );
}

/**
 * Which row actions a user may see. The built-in administrator is immutable
 * (no actions at all); the signed-in user can edit and reset their own
 * password but can never sign themselves out, disable or delete themselves.
 */
export interface UserRowCapabilities {
  edit: boolean;
  resetPassword: boolean;
  forceLogout: boolean;
  toggleStatus: boolean;
  delete: boolean;
}

export function userRowCapabilities(user: AccessUser, currentUserId: string | undefined): UserRowCapabilities {
  if (user.builtin) {
    return { edit: false, resetPassword: false, forceLogout: false, toggleStatus: false, delete: false };
  }
  const isSelf = Boolean(currentUserId) && user.id === currentUserId;
  return { edit: true, resetPassword: true, forceLogout: !isSelf, toggleStatus: !isSelf, delete: !isSelf };
}

/** Status strings used by the API and their display label keys. */
export function userStatusLabelKey(status: AccessUser['status']): string {
  return status === 'active' ? 'access.users.statusActive' : 'access.users.statusDisabled';
}

export type { AccessUser };
