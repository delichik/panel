import { describe, expect, it } from 'vitest';
import type { AccessRole, AccessUser, PermissionCatalog } from '@/api/access';
import {
  builtinRoleDescriptionKey,
  filterRoles,
  firstErrorField,
  groupGrantablePermissions,
  roleDescription,
  togglePermission,
  userRowCapabilities,
  userStatusLabelKey,
  utf8ByteLength,
  validateNewPassword,
  validateRoleForm,
  validateRoleName,
  validateUserForm,
  validateUsername,
  type UserFormValues,
} from './model';

const catalog: PermissionCatalog = {
  groups: [
    { key: 'overview', labelKey: 'permissions.group.overview', order: 2 },
    { key: 'servers', labelKey: 'permissions.group.servers', order: 1 },
    { key: 'empty', labelKey: 'permissions.group.empty', order: 3 },
  ],
  permissions: [
    {
      key: 'overview.view',
      group: 'overview',
      labelKey: 'permissions.overview.view.label',
      descriptionKey: 'permissions.overview.view.description',
      risk: 'normal',
      mode: 'read',
      grantable: true,
      ui: [],
    },
    {
      key: 'servers.view',
      group: 'servers',
      labelKey: 'permissions.servers.view.label',
      descriptionKey: 'permissions.servers.view.description',
      risk: 'normal',
      mode: 'read',
      grantable: true,
      ui: [],
    },
    {
      key: 'servers.manage',
      group: 'servers',
      labelKey: 'permissions.servers.manage.label',
      descriptionKey: 'permissions.servers.manage.description',
      risk: 'normal',
      mode: 'write',
      requires: ['servers.view'],
      grantable: true,
      ui: [],
    },
    {
      key: 'servers.execute',
      group: 'servers',
      labelKey: 'permissions.servers.execute.label',
      descriptionKey: 'permissions.servers.execute.description',
      risk: 'sensitive',
      mode: 'write',
      requires: ['servers.manage'],
      grantable: true,
      ui: [],
    },
    {
      key: 'system.secret',
      group: 'servers',
      labelKey: 'permissions.system.secret.label',
      descriptionKey: 'permissions.system.secret.description',
      risk: 'critical',
      mode: 'write',
      grantable: false,
      ui: [],
    },
  ],
};

function makeUser(overrides: Partial<AccessUser> = {}): AccessUser {
  return {
    id: 'u-1',
    username: 'alice',
    displayName: 'Alice',
    status: 'active',
    builtin: false,
    mustChangePassword: false,
    roles: [],
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeRole(overrides: Partial<AccessRole> = {}): AccessRole {
  return {
    id: 'r-1',
    name: 'Operators',
    description: 'Day-to-day operations',
    builtin: false,
    permissionKeys: ['servers.view'],
    userCount: 0,
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('utf8ByteLength', () => {
  it('counts bytes the way the server does', () => {
    expect(utf8ByteLength('abc')).toBe(3);
    expect(utf8ByteLength('é')).toBe(2);
    expect(utf8ByteLength('中')).toBe(3);
    expect(utf8ByteLength('😀')).toBe(4);
    expect(utf8ByteLength('a中😀')).toBe(8);
  });
});

describe('validateUsername', () => {
  it('requires a non-empty value', () => {
    expect(validateUsername('')).toBe('accessPage.validationUsernameRequired');
    expect(validateUsername('   ')).toBe('accessPage.validationUsernameRequired');
  });

  it('enforces 3–64 characters', () => {
    expect(validateUsername('ab')).toBe('accessPage.validationUsernameLength');
    expect(validateUsername('a'.repeat(65))).toBe('accessPage.validationUsernameLength');
    expect(validateUsername('abc')).toBeUndefined();
    expect(validateUsername('a'.repeat(64))).toBeUndefined();
  });

  it('accepts only letters, digits, dots, underscores and hyphens', () => {
    expect(validateUsername('bad name')).toBe('accessPage.validationUsernameFormat');
    expect(validateUsername('bad/name')).toBe('accessPage.validationUsernameFormat');
    expect(validateUsername('用户abc')).toBe('accessPage.validationUsernameFormat');
    expect(validateUsername('  ops.admin-1_x ')).toBeUndefined();
  });
});

describe('validateNewPassword', () => {
  it('requires a value and at least 8 characters', () => {
    expect(validateNewPassword('')).toBe('accessPage.validationPasswordRequired');
    expect(validateNewPassword('1234567')).toBe('auth.newPasswordTooShort');
    expect(validateNewPassword('12345678')).toBeUndefined();
  });

  it('rejects values longer than 72 UTF-8 bytes', () => {
    expect(validateNewPassword('a'.repeat(72))).toBeUndefined();
    expect(validateNewPassword('a'.repeat(73))).toBe('accessPage.validationPasswordTooLong');
    // 27 characters but 81 bytes: bcrypt would silently truncate.
    expect(validateNewPassword('中'.repeat(27))).toBe('accessPage.validationPasswordTooLong');
    expect(validateNewPassword('中'.repeat(24))).toBeUndefined();
    expect(validateNewPassword('😀'.repeat(20))).toBe('accessPage.validationPasswordTooLong');
    expect(validateNewPassword('中'.repeat(8))).toBeUndefined();
  });
});

describe('validateRoleName', () => {
  it('requires a name and caps it at 80 characters', () => {
    expect(validateRoleName('   ')).toBe('accessPage.validationRoleNameRequired');
    expect(validateRoleName('r'.repeat(81))).toBe('accessPage.validationRoleNameTooLong');
    expect(validateRoleName('r'.repeat(80))).toBeUndefined();
    expect(validateRoleName('  Operators ')).toBeUndefined();
  });
});

describe('validateUserForm', () => {
  it('validates username and initial password on create', () => {
    const errors = validateUserForm({ username: '', displayName: '', password: '', roleIds: [] }, 'create');
    expect(errors).toEqual({
      username: 'accessPage.validationUsernameRequired',
      password: 'accessPage.validationPasswordRequired',
    });
    expect(firstErrorField(errors, ['username', 'displayName', 'password'])).toBe('username');
  });

  it('keeps display name optional on create but required on edit', () => {
    const base: UserFormValues = { username: 'alice', displayName: '', password: 'longenough', roleIds: [] };
    expect(validateUserForm(base, 'create')).toEqual({});
    expect(validateUserForm(base, 'edit')).toEqual({
      displayName: 'accessPage.validationDisplayNameRequired',
    });
    expect(validateUserForm({ ...base, displayName: 'Alice' }, 'edit')).toEqual({});
  });

  it('does not let a blank username slip through create validation', () => {
    const errors = validateUserForm(
      { username: '  ', displayName: 'Alice', password: 'longenough', roleIds: [] },
      'create',
    );
    expect(errors.username).toBe('accessPage.validationUsernameRequired');
  });
});

describe('validateRoleForm', () => {
  it('requires a name and at least one permission', () => {
    const errors = validateRoleForm({ name: '', description: '', permissionKeys: [] });
    expect(errors).toEqual({
      name: 'accessPage.validationRoleNameRequired',
      permissions: 'accessPage.validationPermissionsRequired',
    });
    expect(validateRoleForm({ name: 'Operators', description: '', permissionKeys: ['servers.view'] })).toEqual({});
  });
});

describe('groupGrantablePermissions', () => {
  it('groups grantable permissions in catalog order and drops empty groups', () => {
    const groups = groupGrantablePermissions(catalog);
    expect(groups.map((group) => group.key)).toEqual(['servers', 'overview']);
    expect(groups[0].permissions.map((permission) => permission.key)).toEqual([
      'servers.view',
      'servers.manage',
      'servers.execute',
    ]);
    expect(groups[1].permissions.map((permission) => permission.key)).toEqual(['overview.view']);
  });

  it('returns an empty list while the catalog is unavailable', () => {
    expect(groupGrantablePermissions(null)).toEqual([]);
  });
});

describe('togglePermission', () => {
  it('adds the whole dependency chain when a permission is checked', () => {
    expect(togglePermission(catalog, [], 'servers.execute', true)).toEqual([
      'servers.execute',
      'servers.manage',
      'servers.view',
    ]);
  });

  it('is idempotent when the permission is already selected', () => {
    expect(togglePermission(catalog, ['servers.view', 'servers.manage'], 'servers.view', true)).toEqual([
      'servers.view',
      'servers.manage',
    ]);
  });

  it('removes every transitive dependent when a prerequisite is unchecked', () => {
    const selected = ['overview.view', 'servers.view', 'servers.manage', 'servers.execute'];
    expect(togglePermission(catalog, selected, 'servers.view', false)).toEqual(['overview.view']);
  });

  it('removes only the permission and its dependents, not unrelated ones', () => {
    const selected = ['overview.view', 'servers.view', 'servers.manage', 'servers.execute'];
    expect(togglePermission(catalog, selected, 'servers.manage', false)).toEqual([
      'overview.view',
      'servers.view',
    ]);
    expect(togglePermission(catalog, selected, 'servers.execute', false)).toEqual([
      'overview.view',
      'servers.view',
      'servers.manage',
    ]);
  });

  it('tolerates an unknown catalog', () => {
    expect(togglePermission(null, ['a'], 'b', true)).toEqual(['a', 'b']);
    expect(togglePermission(null, ['a', 'b'], 'a', false)).toEqual(['b']);
  });
});

describe('filterRoles', () => {
  const roles = [
    makeRole({ id: 'r-1', name: 'Operators', description: 'Day-to-day operations' }),
    makeRole({ id: 'r-2', name: 'Auditors', description: 'Read-only access' }),
  ];

  it('returns all roles for an empty or blank query', () => {
    expect(filterRoles(roles, '')).toHaveLength(2);
    expect(filterRoles(roles, '   ')).toHaveLength(2);
  });

  it('matches name or description case-insensitively', () => {
    expect(filterRoles(roles, 'oper').map((role) => role.id)).toEqual(['r-1']);
    expect(filterRoles(roles, 'READ-ONLY').map((role) => role.id)).toEqual(['r-2']);
    expect(filterRoles(roles, 'nothing').length).toBe(0);
  });
});

describe('builtinRoleDescriptionKey', () => {
  it('maps every seeded built-in role key to its localized description key', () => {
    expect(builtinRoleDescriptionKey(makeRole({ key: 'administrator', name: 'Administrator', builtin: true }))).toBe(
      'accessPage.builtinRoleAdministratorDescription',
    );
    expect(builtinRoleDescriptionKey(makeRole({ key: 'operator', name: 'Operator', builtin: false }))).toBe(
      'accessPage.builtinRoleOperatorDescription',
    );
    expect(builtinRoleDescriptionKey(makeRole({ key: 'auditor', name: 'Auditor', builtin: false }))).toBe(
      'accessPage.builtinRoleAuditorDescription',
    );
    expect(builtinRoleDescriptionKey(makeRole({ name: 'Administrator', builtin: true }))).toBe(
      'accessPage.builtinRoleAdministratorDescription',
    );
  });

  it('falls back to the server description for custom or unknown roles', () => {
    expect(builtinRoleDescriptionKey(makeRole({ key: 'custom', builtin: true }))).toBeUndefined();
    expect(builtinRoleDescriptionKey(makeRole({ key: '', name: 'Operator', builtin: false }))).toBeUndefined();
    expect(roleDescription(makeRole({ key: 'custom', description: 'Custom text' }), (key) => `t:${key}`)).toBe(
      'Custom text',
    );
    expect(roleDescription(makeRole({ key: 'operator', description: 'raw' }), (key) => `t:${key}`)).toBe(
      't:accessPage.builtinRoleOperatorDescription',
    );
  });
});

describe('userRowCapabilities', () => {
  it('exposes no actions for the built-in administrator', () => {
    expect(userRowCapabilities(makeUser({ builtin: true, username: 'admin' }), 'u-1')).toEqual({
      edit: false,
      resetPassword: false,
      forceLogout: false,
      toggleStatus: false,
      delete: false,
    });
  });

  it('lets users edit and reset themselves but never sign themselves out, disable or delete', () => {
    expect(userRowCapabilities(makeUser({ id: 'u-1' }), 'u-1')).toEqual({
      edit: true,
      resetPassword: true,
      forceLogout: false,
      toggleStatus: false,
      delete: false,
    });
  });

  it('exposes every action for other users', () => {
    expect(userRowCapabilities(makeUser({ id: 'u-2' }), 'u-1')).toEqual({
      edit: true,
      resetPassword: true,
      forceLogout: true,
      toggleStatus: true,
      delete: true,
    });
  });

  it('treats an unknown current user as "not self"', () => {
    const capabilities = userRowCapabilities(makeUser({ id: 'u-2' }), undefined);
    expect(capabilities.forceLogout).toBe(true);
    expect(capabilities.delete).toBe(true);
  });
});

describe('userStatusLabelKey', () => {
  it('maps both statuses to their display keys', () => {
    expect(userStatusLabelKey('active')).toBe('access.users.statusActive');
    expect(userStatusLabelKey('disabled')).toBe('access.users.statusDisabled');
  });
});
