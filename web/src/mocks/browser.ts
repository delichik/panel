import type { ApiEnvelope } from '@/api/client';
import {
  createAsset,
  createDomain,
  createSelfCa,
  createSelfLeaf,
  deleteAsset,
  deleteCertificate,
  deleteDomain,
  deleteRecord,
  deleteSelfSigned,
  issueCertificate,
  listRecords,
  mockDnsDomains,
  mockDomainCertificates,
  mockKeyAssets,
  mockSelfSigned,
  mutateAsset,
  reissueCertificate,
  refreshRecords,
  renewCertificate,
  renewSelfSigned,
  saveRecord,
  updateDomain,
} from './certificates';
import {
  getNetworkProbeConfig,
  getNetworkProbeMatrix,
  getNetworkProbeTargets,
  getServerNetworkProbes,
  MockNetworkProbeError,
  saveNetworkProbeConfig,
} from './networkProbe';
import {
  getMetricsFacilityConfig,
  MockMetricsFacilityError,
  saveMetricsFacilityConfig,
} from './metricsFacility';
import {
  accepted,
  createCredential,
  createServer,
  deleteCredential,
  deleteServer,
  MockServerProxyError,
  mockCredentials,
  mockServerMetrics,
  mockServers,
  probeServer,
  testServer,
  updateCredential,
  updateServer,
} from './servers';
import type { CredentialInput } from '@/types/credentials';
import type { MetricsFacilitySaveInput } from '@/types/metricsFacility';
import type { NetworkProbeSaveInput } from '@/types/networkProbe';
import type { ServerProbeInput, ServerSaveInput } from '@/types/servers';
import {
  appDiagnostics,
  appLogs,
  appOperation,
  appRuntime,
  appSession,
  applyMockConfigRecord,
  beginAppSession,
  beginFacilitySession,
  commitAppSession,
  appFileContent,
  commitFacilitySession,
  deleteApp,
  deleteAppFile,
  deleteFacilityAsset,
  deleteMockConfigRecord,
  deleteStoragePartition,
  deployedAppFileContent,
  facilityAssetContent,
  facilityDiagnostics,
  facilitySession,
  facilityStaticAssetContent,
  getAppFile,
  getMockGatewayAuthStatus,
  getMockConfigRecord,
  invalidateMockGatewayAuth,
  listMockConfigRecords,
  mockApplicationSummaries,
  mockApplications,
  listAppFiles,
  mockFacility,
  mockProxyPlane,
  mockStorageShare,
  mockCheckFacilityImage,
  mockResumeFacilityImage,
  mockRollbackFacilityImage,
  mockUpdateFacilityImage,
  saveMockFacilitySettings,
  patchAppSession,
  patchFacilitySession,
  pruneServerFromMockApplications,
  putAppFile,
  putFacilityAsset,
  restorePersistentData,
  saveMockProxyPlane,
  saveStorageShare,
  uninstallStorageShare,
  uploadAppArchive,
  uploadAppFile,
} from './applications';
import type { ApplicationEditSession } from '@/types/applications';
import type { CreateProxyIpBanInput, FacilityRouteDomain, FacilitySettingsSaveInput, ProxyImageRollbackInput, ProxyImageUpdateInput, ProxyPlaneSaveInput } from '@/types/facilityApps';
import type { KeyAssetDto, SystemCertificateDto } from '@/types/keyAssets';
import type { UfwAllowInput } from '@/types/security';
import {
  mockAddUfwRule,
  mockDeleteUfwRule,
  mockUfwState,
} from './security';
import {
  clearMockSecurityEvents,
  createMockSecurityBan,
  deleteMockSecurityBan,
  listMockSecurityBans,
  listMockSecurityEvents,
  setMockSecurityEventIgnored,
} from './proxySecurity';
import {
  mockContainerAction,
  mockContainerLogs,
  mockContainers,
  mockDeleteContainer,
  mockDeleteImage,
  mockDeleteVolume,
  mockImages,
  mockNetworks,
  mockPackages,
  mockPruneImages,
  mockPruneVolumes,
  mockPullImage,
  mockRefreshPackages,
  mockUpgradePackages,
  mockVolumes,
} from './resources';
import { acceptedAgentDeployment, completedTask, mockTasks, mockTaskLogs, mockTaskSteps, retryTask, runTaskNow } from './tasks';
import { resolveMockExecution } from './activity';
import { mockEventsRoute } from './events';
import { isNotificationsRoute, mockNotificationsRoute } from './notifications';
import { getMockBackupPasswordInfo, getMockBackupSettingsSnapshot, MockBackupSettingsError, MockEventsSettingsError, MockWebDAVSettingsError, mockRuntimeSettings, mockServerVariables, resetMockBackupSettings, restoreMockBackupSettingsSnapshot, runRuntimeAutoUpdate, saveRuntimeAgent, saveRuntimeAutoUpdate, saveRuntimeBackup, saveRuntimeBranding, saveRuntimeCertificates, saveRuntimeEvents, saveRuntimeGeneral, saveRuntimeSecurity, saveRuntimeWebDAV, saveServerVariables, settleMockRuntimeAutoUpdate, startExport } from './settings';
import {
  confirmMockRestore,
  deleteMockBackup,
  getMockBackupRecord,
  getMockBackupsSnapshot,
  listMockBackups,
  MockBackupError,
  preflightMockRestore,
  resetMockBackups,
  restoreMockBackupRecord,
  restoreMockBackupsSnapshot,
  runMockApplicationsBackup,
  runMockSystemBackup,
  type MockRestoreInput,
} from './backups';
import { createMockImageRegistry, deleteMockImageRegistry, getMockImageRegistry, listMockImageRegistries, testMockImageRegistry, updateMockImageRegistry } from './registries';
import {
  mockAppearance,
  mockBackgroundBlob,
  publicMockAppearance,
  removeMockBackground,
  getMockAppearanceSnapshot,
  resetMockAppearance,
  restoreMockAppearanceSnapshot,
  saveMockAppearance,
  uploadMockBackground,
} from './appearance';
import type { AppearanceUpdate } from '@/types/appearance';
import type { ImageRegistrySaveInput } from '@/types/registries';
import type { RuntimeAgentUpdate, RuntimeAutoUpdateUpdate, RuntimeBackupUpdate, RuntimeBrandingUpdate, RuntimeCertificatesUpdate, RuntimeEventsUpdate, RuntimeGeneralUpdate, RuntimeSecurityUpdate, RuntimeWebDAVUpdate } from '@/types/settings';
import {
  advanceExport,
  beginMockRestorePending,
  clearMockRestorePending,
  exportStatus,
  getMockMaintenanceSnapshot,
  hasPendingMockRestore,
  issueMockMaintenanceSession,
  logoutMockMaintenance,
  mockMaintenanceAuthorized,
  resetExport,
  resetMockMaintenance,
  restoreMockMaintenanceSnapshot,
  restoreStatus,
  retryMockRestore,
  submitMockRestorePassword,
} from './maintenance';
import { debugClearRuntimeDataStatus, debugDatabases, debugPprofStatus, debugRuntime, debugTasks, setDebugPprof, startDebugClearRuntimeData } from './debug';

const nativeFetch = window.fetch.bind(window);
const mockAuthToken = 'panel_mock_admin_token';
const mockPermissions = [
  'overview.view', 'servers.view', 'servers.manage', 'servers.execute', 'credentials.view', 'credentials.manage', 'secrets.read',
  'containers.view', 'containers.manage', 'applications.view', 'applications.edit', 'applications.deploy',
  'registries.view', 'registries.manage',
  'facilities.view', 'facilities.manage', 'dns.view', 'dns.manage', 'certificates.view', 'certificates.manage',
  'keyassets.view', 'keyassets.manage', 'keyassets.export', 'events.view', 'events.export', 'events.manage',
  'tasks.view', 'tasks.manage', 'backups.export', 'backups.restore', 'settings.view', 'settings.manage',
  'settings.security', 'settings.appearance', 'debug.view', 'debug.manage',
  'access.users.manage', 'access.roles.manage', 'access.credentials.manage',
];
const mockAuthSession = {
  authenticated: true,
  token: mockAuthToken,
  username: 'admin',
  mustChangePassword: false,
  authKind: 'session',
  user: { id: 'usr_admin', username: 'admin', displayName: 'Administrator', isBuiltinAdmin: true },
  roles: [{ id: 'role_administrator', key: 'administrator', name: 'Administrator' }],
  permissions: mockPermissions,
};
let mockPassword = 'admin';
let mockUsername = 'admin';
let mockPasswordChangeRequired = true;
let mockAccessCredentials: Array<Record<string, unknown>> = [];

/* ── Service access tokens (gateway-auth) mock state ───────────────────── */

type MockServiceToken = {
  id: string;
  note: string;
  domain: string;
  tokenPrefix: string;
  username?: string;
  displayName?: string;
  status: 'active' | 'expired' | 'revoked';
  longTerm: boolean;
  entryAvailable: boolean;
  expiresAt?: string;
  revokedAt?: string;
  lastUsedAt?: string;
  createdAt: string;
  token?: string;
};

const mockServiceTokenEntries = [
  { domain: 'shop.example.test', kind: 'application', label: 'App Storefront' },
  { domain: 'api.example.test', kind: 'application', label: 'API Gateway' },
];

let mockServiceTokens: MockServiceToken[] = [
  {
    id: 'svc_mock_1', note: 'CI pipeline sync', domain: 'shop.example.test', tokenPrefix: 'smk_mockTok1',
    username: 'admin', displayName: 'Administrator', status: 'active', longTerm: true,
    entryAvailable: true, lastUsedAt: '2026-12-30T08:12:00.000Z', createdAt: '2026-12-01T09:00:00.000Z',
  },
  {
    id: 'svc_mock_2', note: 'Temporary dashboard export', domain: 'api.example.test', tokenPrefix: 'smk_mockTok2',
    username: 'admin', displayName: 'Administrator', status: 'revoked', longTerm: false,
    entryAvailable: true, expiresAt: '2027-01-05T00:00:00.000Z', revokedAt: '2026-12-28T10:00:00.000Z',
    createdAt: '2026-12-20T10:00:00.000Z',
  },
];

function publicServiceTokens(): Omit<MockServiceToken, 'token'>[] {
  const nowIso = new Date().toISOString();
  return mockServiceTokens.map(({ token: _token, ...rest }) => ({
    ...rest,
    entryAvailable: mockServiceTokenEntries.some((entry) => entry.domain === rest.domain),
    status: rest.revokedAt ? 'revoked' : (!rest.longTerm && rest.expiresAt && rest.expiresAt <= nowIso ? 'expired' : 'active'),
  }));
}


/* ── Access management canary data (users / roles) ─────────────────────── */

type MockAccessRole = {
  id: string;
  key: string;
  name: string;
  description: string;
  builtin: boolean;
  permissionKeys: string[];
  createdAt: string;
};

type MockAccessUser = {
  id: string;
  username: string;
  displayName: string;
  status: 'active' | 'disabled';
  builtin: boolean;
  mustChangePassword: boolean;
  roles: Array<{ id: string; key?: string; name: string }>;
  lastLoginAt?: string;
  createdAt: string;
};

const mockAccessRoles: MockAccessRole[] = [
  {
    id: 'role_administrator',
    key: 'administrator',
    name: 'Administrator',
    description: 'Built-in administrator',
    builtin: true,
    permissionKeys: [...mockPermissions],
    createdAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'role_operator',
    key: 'operator',
    name: 'Operator',
    description: 'Day-to-day operations across servers and applications',
    builtin: false,
    permissionKeys: mockPermissions.filter(
      (key) =>
        !key.startsWith('access.') &&
        !key.startsWith('settings.security') &&
        (key.endsWith('.view') ||
          ['servers.manage', 'servers.execute', 'applications.edit', 'applications.deploy', 'containers.manage', 'facilities.manage', 'tasks.manage', 'events.manage'].includes(key)),
    ),
    createdAt: '2026-02-10T08:00:00Z',
  },
  {
    id: 'role_auditor',
    key: 'auditor',
    name: 'Auditor',
    description: 'Read-only visibility for audits and reviews',
    builtin: false,
    permissionKeys: mockPermissions.filter((key) => key.endsWith('.view') && !key.startsWith('access.')),
    createdAt: '2026-02-11T08:00:00Z',
  },
];

const mockAccessUserSeeds: Array<[string, string]> = [
  ['alice', 'Alice Zhang'],
  ['bob', 'Bob Li'],
  ['carol', 'Carol Wang'],
  ['david', 'David Chen'],
  ['erin', 'Erin Liu'],
  ['frank', 'Frank Zhao'],
  ['grace', 'Grace Sun'],
  ['henry', 'Henry Zhou'],
  ['iris', 'Iris Wu'],
  ['jack', 'Jack Xu'],
  ['karen', 'Karen Huang'],
  ['leo', 'Leo Lin'],
  ['mia', 'Mia He'],
  ['noah', 'Noah Gao'],
  ['olivia', 'Olivia Luo'],
  ['peter', 'Peter Zheng'],
  ['quinn', 'Quinn Liang'],
  ['rose', 'Rose Xie'],
  ['sam', 'Sam Tang'],
  ['tina', 'Tina Cao'],
  ['uma', 'Uma Deng'],
  ['victor', 'Victor Peng'],
  ['wendy', 'Wendy Zeng'],
  ['zack', 'Zack Fang'],
];

let mockAccessUsers: MockAccessUser[] = [
  {
    id: 'usr_admin',
    username: 'admin',
    displayName: 'Administrator',
    status: 'active',
    builtin: true,
    mustChangePassword: false,
    roles: [{ id: 'role_administrator', key: 'administrator', name: 'Administrator' }],
    lastLoginAt: '2026-12-16T22:15:00Z',
    createdAt: '2026-01-01T00:00:00Z',
  },
  ...mockAccessUserSeeds.map(([username, displayName], index) => {
    const roleIds =
      index % 4 === 3
        ? ['role_operator', 'role_auditor']
        : index % 3 === 0
          ? ['role_auditor']
          : ['role_operator'];
    const createdAt = new Date(Date.UTC(2026, 1, 12, 8, index)).toISOString();
    return {
      id: `usr_${username}`,
      username,
      displayName,
      status: index % 5 === 4 ? ('disabled' as const) : ('active' as const),
      builtin: false,
      mustChangePassword: index % 7 === 0,
      roles: roleIds.map((roleId) => {
        const role = mockAccessRoles.find((item) => item.id === roleId)!;
        return { id: role.id, key: role.key, name: role.name };
      }),
      lastLoginAt: index % 6 === 5 ? undefined : new Date(Date.UTC(2026, 11, 15, 9, index)).toISOString(),
      createdAt,
    };
  }),
];

function mockAccessUsersView(): MockAccessUser[] {
  // The built-in administrator mirrors the current login name so settings
  // that rename the admin stay consistent with access management.
  return mockAccessUsers.map((user) => (user.id === 'usr_admin' ? { ...user, username: mockUsername } : user));
}

function mockAccessRolesView() {
  const users = mockAccessUsersView();
  return mockAccessRoles.map((role) => ({
    ...role,
    userCount: users.filter((user) => user.roles.some((item) => item.id === role.id)).length,
  }));
}

function authValidationEnabled() {
  return import.meta.env.VITE_PANEL_TEST_AUTH === 'true';
}

function authSession() {
  return {
    ...mockAuthSession,
    username: mockUsername,
    user: { ...mockAuthSession.user, username: mockUsername },
    mustChangePassword: authValidationEnabled() ? mockPasswordChangeRequired : false,
  };
}

function systemCertificates(): SystemCertificateDto[] {
  const base: SystemCertificateDto[] = [
    {
      id: 'agent-ca',
      type: 'ca_certificate',
      name: 'Seamark Agent CA',
      commonName: 'Seamark Agent Root CA',
      fingerprint: 'SHA256:3A:8F:42:19:CA:77:ED:0B:20:66:92:31:91:8B:AC',
      notBefore: '2026-01-01T00:00:00.000Z',
      notAfter: '2031-01-01T00:00:00.000Z',
      status: 'valid',
      builtIn: true,
      canReset: true,
    },
    {
      id: 'agent-panel-client',
      type: 'tls_certificate',
      name: 'Seamark Agent client',
      commonName: 'panel-agent-client',
      fingerprint: 'SHA256:9C:12:DE:88:4A:11:07:C4:E2:58:D0:34:91:AB:71',
      notBefore: '2026-01-01T00:00:00.000Z',
      notAfter: '2027-01-01T00:00:00.000Z',
      status: 'valid',
      builtIn: true,
      canReset: true,
    },
  ];
  return base.concat(mockServers.slice(0, 10).map((server, index) => ({
    id: `agent-server:${server.id}`,
    type: 'tls_certificate',
    name: `Agent server certificate - ${server.name}`,
    commonName: `panel-agent-${server.id}`,
    fingerprint: `SHA256:${String(index + 11).padStart(2, '0')}:AF:33:90:51:64:2D:E8:77:${String(index + 31).padStart(2, '0')}:AA:19:42:70:CC`,
    notBefore: '2026-03-01T00:00:00.000Z',
    notAfter: index === 1 ? '2026-08-01T00:00:00.000Z' : '2027-03-01T00:00:00.000Z',
    serverId: server.id,
    serverName: server.name,
    status: index === 1 ? 'expiring' : 'valid',
    builtIn: true,
    canReset: true,
  })));
}

function tlsCertificates(): KeyAssetDto[] {
  const builtIn: KeyAssetDto = {
    id: 'panel-tls',
    type: 'tls_certificate',
    name: 'Panel HTTPS certificate',
    parentAssetId: 'panel-ca',
    algorithm: 'rsa',
    keySize: 2048,
    commonName: 'localhost',
    dnsNames: ['localhost'],
    ipAddresses: ['127.0.0.1', '::1'],
    fingerprint: 'SHA256:PANELTLS',
    notBefore: '2026-01-01T00:00:00.000Z',
    notAfter: '2027-01-01T00:00:00.000Z',
    hasCertificate: true,
    hasPrivateKey: true,
    hasPublicKey: true,
    downloadKinds: ['certificate', 'private_key'],
    childCount: 0,
    referenceCount: 0,
    references: [],
    canReissue: false,
    canRegenerate: false,
    canDelete: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-08-01T02:00:00.000Z',
  };
  return [builtIn, ...mockKeyAssets.filter((asset) => asset.type === 'tls_certificate'
    && asset.hasCertificate
    && asset.hasPrivateKey
    && (!asset.notBefore || asset.notBefore <= '2026-08-01T02:00:00.000Z')
    && (!asset.notAfter || asset.notAfter > '2026-08-01T02:00:00.000Z'))];
}

function json<T>(data: T, status = 200) {
  return new Response(JSON.stringify({ data } satisfies ApiEnvelope<T>), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function error(code: string, message: string, status = 400, details?: unknown) {
  return new Response(JSON.stringify({ error: { code, message, details } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** 服务器代理配置校验错误按契约码返回；其他异常继续抛出。 */
function serverProxyErrorResponse(err: unknown) {
  if (err instanceof MockServerProxyError) return error(err.code, err.message, err.status);
  throw err;
}

/** 备份/恢复 mock 校验错误：返回契约错误码，并可携带 X-Restore-Upload-Id 等响应头。 */
function backupErrorResponse(err: unknown) {
  if (err instanceof MockBackupError) {
    const body = JSON.stringify({ error: { code: err.code, message: err.message } });
    return new Response(body, {
      status: err.status,
      headers: { 'Content-Type': 'application/json', ...(err.headers ?? {}) },
    });
  }
  throw err;
}

/** 解析恢复 preflight/confirm 的请求体：JSON（uploadId/password/confirmOverwrite）或 multipart（file/password/confirmOverwrite）。 */
async function restoreInput(init?: RequestInit): Promise<MockRestoreInput> {
  const headers = new Headers(init?.headers);
  const contentType = (headers.get('Content-Type') ?? headers.get('content-type') ?? '').toLowerCase();
  if (contentType.includes('application/json') || (!contentType && typeof init?.body === 'string')) {
    const input = await body<{ uploadId?: string; password?: string; confirmOverwrite?: boolean | string }>(init);
    return {
      uploadId: typeof input.uploadId === 'string' ? input.uploadId : '',
      password: typeof input.password === 'string' ? input.password : '',
      confirmOverwrite: input.confirmOverwrite === true || input.confirmOverwrite === 'true',
    };
  }
  const form = await formBody(init);
  const fileValue = form.get('file');
  const confirmValue = textField(form, 'confirmOverwrite');
  return {
    file: fileValue instanceof File ? fileValue : null,
    uploadId: textField(form, 'uploadId'),
    password: textField(form, 'password'),
    confirmOverwrite: confirmValue === 'true',
  };
}

function blobResponse(content: BlobPart, filename: string, contentType = 'application/octet-stream') {
  return new Response(content, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${filename.replace(/["\\\r\n]/g, '_')}"`,
    },
  });
}

/**
 * 浏览器 Mock 状态快照键：仅 `installMockApi({ persist: true })` 使用，把备份/恢复相关内存态
 * 写入 `sessionStorage`，用于模拟真实后端在整页导航（还原后跳转 `/maintenance/restore`）后仍然存活。
 * 单元测试默认调用 `installMockApi()`，不持久化且每次完全重置。
 */
const MOCK_STATE_STORAGE_KEY = 'panel.mock.state';
let mockPersistListenersBound = false;
let mockPersistEnabled = false;

interface MockPersistedState {
  version: 1;
  backupSettings: unknown;
  backups: unknown;
  maintenance: unknown;
  appearance?: unknown;
}

export interface InstallMockApiOptions {
  /** 仅浏览器 Mock 模式启用：跨整页导航保留备份/恢复服务端状态（不持久化到 localStorage）。 */
  persist?: boolean;
}

function readPersistedMockState(): MockPersistedState | null {
  try {
    const raw = window.sessionStorage?.getItem(MOCK_STATE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<MockPersistedState>;
    if (parsed?.version !== 1) return null;
    return parsed as MockPersistedState;
  } catch {
    return null;
  }
}

function persistMockState() {
  if (!mockPersistEnabled) return;
  try {
    const state: MockPersistedState = {
      version: 1,
      backupSettings: getMockBackupSettingsSnapshot(),
      backups: getMockBackupsSnapshot(),
      maintenance: getMockMaintenanceSnapshot(),
      appearance: getMockAppearanceSnapshot(),
    };
    window.sessionStorage?.setItem(MOCK_STATE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // sessionStorage 不可用（隐私模式/配额）时退化为纯内存 Mock。
  }
}

function clearPersistedMockState() {
  try {
    window.sessionStorage?.removeItem(MOCK_STATE_STORAGE_KEY);
  } catch {
    // ignore
  }
}

/** 清理 Mock 持久化快照；测试或切换回普通模式时调用。 */
export function clearMockPersistedState() {
  clearPersistedMockState();
}

/* ── SSH access sample data (mock only) ───────────────────────────────── */

interface MockSshAccessSession {
  id: string;
  user: string;
  tty: string;
  sourceHost: string;
  sourceAddress: string;
  kind: string;
  loginAt: string;
  logoutAt?: string;
  logoutOrigin?: string;
  durationSeconds?: number;
  lastSeenAt?: string;
}

interface MockSshAccessAttempt {
  id: string;
  user: string;
  sourceHost: string;
  sourceAddress: string;
  pid: number;
  attemptAt: string;
}

const MOCK_SSH_HOUR = 3600 * 1000;
const MOCK_SSH_DAY = 24 * MOCK_SSH_HOUR;

function mockSshAccessSessions(serverId: string): MockSshAccessSession[] {
  const now = Date.now();
  const seeds: Array<{
    user: string; tty: string; sourceHost: string; sourceAddress: string;
    loginAgo: number; logoutAgo?: number; logoutOrigin?: string;
  }> = [
    { user: 'root', tty: 'pts/0', sourceHost: 'ops-workstation.internal', sourceAddress: '203.0.113.10', loginAgo: 26 * MOCK_SSH_HOUR, logoutAgo: 24 * MOCK_SSH_HOUR, logoutOrigin: 'wtmp' },
    { user: 'deploy', tty: 'pts/1', sourceHost: 'ci-runner.internal', sourceAddress: '198.51.100.24', loginAgo: 2 * MOCK_SSH_HOUR },
    { user: 'ops', tty: 'pts/2', sourceHost: 'jumpbox.example.test', sourceAddress: '192.0.2.18', loginAgo: 5 * MOCK_SSH_HOUR, logoutAgo: 4 * MOCK_SSH_HOUR, logoutOrigin: 'live' },
    { user: 'ubuntu', tty: 'pts/0', sourceHost: 'laptop.example.test', sourceAddress: '192.0.2.44', loginAgo: 3 * MOCK_SSH_DAY, logoutAgo: 3 * MOCK_SSH_DAY - 2 * MOCK_SSH_HOUR, logoutOrigin: 'wtmp' },
    { user: 'auditor', tty: 'pts/3', sourceHost: 'audit.example.test', sourceAddress: '192.0.2.90', loginAgo: 18 * MOCK_SSH_DAY, logoutAgo: 18 * MOCK_SSH_DAY - 40 * 60 * 1000, logoutOrigin: 'wtmp' },
  ];
  return seeds.map((seed, index) => {
    const loginAt = new Date(now - seed.loginAgo);
    const logoutAt = seed.logoutAgo === undefined ? undefined : new Date(now - seed.logoutAgo);
    const session: MockSshAccessSession = {
      id: `ssh-${serverId}-${index + 1}`,
      user: seed.user,
      tty: seed.tty,
      sourceHost: seed.sourceHost,
      sourceAddress: seed.sourceAddress,
      kind: 'ssh',
      loginAt: loginAt.toISOString(),
    };
    if (logoutAt) {
      session.logoutAt = logoutAt.toISOString();
      session.logoutOrigin = seed.logoutOrigin;
      session.durationSeconds = Math.max(0, Math.round((logoutAt.getTime() - loginAt.getTime()) / 1000));
    } else {
      session.lastSeenAt = new Date(now - 30 * 1000).toISOString();
    }
    return session;
  });
}

function mockSshAccessAttempts(serverId: string): MockSshAccessAttempt[] {
  const now = Date.now();
  const seeds: Array<{ user: string; sourceHost: string; sourceAddress: string; pid: number; ago: number }> = [
    { user: 'root', sourceHost: '203.0.113.77', sourceAddress: '203.0.113.77', pid: 28411, ago: 40 * 60 * 1000 },
    { user: 'admin', sourceHost: '198.51.100.61', sourceAddress: '198.51.100.61', pid: 19902, ago: 5 * MOCK_SSH_HOUR },
    { user: 'ubuntu', sourceHost: 'scanner.example.test', sourceAddress: '192.0.2.201', pid: 1337, ago: 30 * MOCK_SSH_HOUR },
    { user: 'deploy', sourceHost: 'ci-runner.internal', sourceAddress: '198.51.100.24', pid: 4412, ago: 3 * MOCK_SSH_DAY },
    { user: 'root', sourceHost: '203.0.113.91', sourceAddress: '203.0.113.91', pid: 9021, ago: 12 * MOCK_SSH_DAY },
  ];
  return seeds.map((seed, index) => ({
    id: `ssh-attempt-${serverId}-${index + 1}`,
    user: seed.user,
    sourceHost: seed.sourceHost,
    sourceAddress: seed.sourceAddress,
    pid: seed.pid,
    attemptAt: new Date(now - seed.ago).toISOString(),
  }));
}

export function installMockApi(options: InstallMockApiOptions = {}) {
  const persist = options.persist === true;
  mockPersistEnabled = persist;
  mockPassword = 'admin';
  mockUsername = 'admin';
  mockPasswordChangeRequired = authValidationEnabled();
  resetMockBackupSettings();
  resetMockBackups();
  resetMockMaintenance();
  resetMockAppearance();
  if (persist) {
    const saved = readPersistedMockState();
    if (saved) {
      const settingsOk = restoreMockBackupSettingsSnapshot(saved.backupSettings);
      const backupsOk = restoreMockBackupsSnapshot(saved.backups);
      const maintenanceOk = restoreMockMaintenanceSnapshot(saved.maintenance);
      // Older snapshots predate the appearance entry; only restore it when present.
      const appearanceOk = saved.appearance === undefined ? true : restoreMockAppearanceSnapshot(saved.appearance);
      if (!settingsOk || !backupsOk || !maintenanceOk || !appearanceOk) {
        resetMockBackupSettings();
        resetMockBackups();
        resetMockMaintenance();
        resetMockAppearance();
        clearPersistedMockState();
      }
    }
    // 首次安装即落一份初始快照：这样即使当前页还没发出 API 请求，刷新后也不会读到旧页面遗留的状态。
    persistMockState();
  } else {
    clearPersistedMockState();
  }
  if (persist && !mockPersistListenersBound) {
    mockPersistListenersBound = true;
    window.addEventListener('pagehide', persistMockState);
    window.addEventListener('beforeunload', persistMockState);
  }
  const mockFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const target = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(target, window.location.origin);
    if (!url.pathname.startsWith('/api/v1/')) return nativeFetch(input, init);

    if (url.pathname === '/api/v1/servers' && method(init) === 'GET') {
      return json(listPage(mockServers, url, (item, q) => includesText(q, item.name, item.host, item.id)));
    }
    if (url.pathname === '/api/v1/servers' && method(init) === 'POST') {
      try {
        return json(createServer(await body<ServerSaveInput>(init)), 201);
      } catch (err) {
        return serverProxyErrorResponse(err);
      }
    }
    if (url.pathname === '/api/v1/servers/probe' && method(init) === 'POST') {
      try {
        return json(probeServer(await body<ServerProbeInput>(init)));
      } catch (err) {
        return serverProxyErrorResponse(err);
      }
    }
    const metricsMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/metrics$/);
    if (metricsMatch && method(init) === 'GET') {
      const range = url.searchParams.get('range') ?? '1h';
      const bucket = Number(url.searchParams.get('bucket') ?? 0);
      const series = mockServerMetrics(decodeURIComponent(metricsMatch[1]), range, Number.isFinite(bucket) && bucket > 0 ? bucket : 0);
      return series ? json(series) : error('server_not_found', 'Server was not found.', 404);
    }
    const serverNetworkProbesMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/network-probes$/);
    if (serverNetworkProbesMatch && method(init) === 'GET') {
      const history = ['1', 'true'].includes(url.searchParams.get('history') ?? '');
      const result = getServerNetworkProbes(decodeURIComponent(serverNetworkProbesMatch[1]), history);
      return result ? json(result) : error('server_not_found', 'Server was not found.', 404);
    }
    const sshAccessMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/ssh-access\/(sessions|attempts)$/);
    if (sshAccessMatch && method(init) === 'GET') {
      const serverId = decodeURIComponent(sshAccessMatch[1]);
      if (!mockServers.some((item) => item.id === serverId)) return error('server_not_found', 'Server was not found.', 404);
      const fromMs = Number(url.searchParams.get('from') || 0) * 1000;
      const toMs = Number(url.searchParams.get('to') || 0) * 1000;
      const userFilter = (url.searchParams.get('user') || '').trim().toLowerCase();
      const sourceFilter = (url.searchParams.get('source') || '').trim().toLowerCase();
      const query = (url.searchParams.get('q') || '').trim().toLowerCase();
      const page = Math.max(1, Math.floor(Number(url.searchParams.get('page') || 1)) || 1);
      const pageSize = Math.max(1, Math.min(200, Math.floor(Number(url.searchParams.get('pageSize') || 20)) || 20));
      const coverage = { state: 'live' as const, lastLiveAt: new Date().toISOString() };
      const matchesCommon = (item: { user: string; sourceHost: string; sourceAddress: string; tty?: string }) => {
        if (userFilter && !item.user.toLowerCase().includes(userFilter)) return false;
        if (sourceFilter && !`${item.sourceHost} ${item.sourceAddress}`.toLowerCase().includes(sourceFilter)) return false;
        if (query && !`${item.user} ${item.sourceHost} ${item.sourceAddress} ${item.tty ?? ''}`.toLowerCase().includes(query)) return false;
        return true;
      };
      if (sshAccessMatch[2] === 'sessions') {
        const stateFilter = url.searchParams.get('state') || 'all';
        const filtered = mockSshAccessSessions(serverId).filter((item) => {
          const at = Date.parse(item.loginAt);
          if (fromMs && at < fromMs) return false;
          if (toMs && at > toMs) return false;
          if (stateFilter === 'open' && item.logoutAt) return false;
          if (stateFilter === 'closed' && !item.logoutAt) return false;
          return matchesCommon(item);
        });
        return json({ items: filtered.slice((page - 1) * pageSize, page * pageSize), total: filtered.length, page, pageSize, coverage });
      }
      const filtered = mockSshAccessAttempts(serverId).filter((item) => {
        const at = Date.parse(item.attemptAt);
        if (fromMs && at < fromMs) return false;
        if (toMs && at > toMs) return false;
        return matchesCommon(item);
      });
      return json({ items: filtered.slice((page - 1) * pageSize, page * pageSize), total: filtered.length, page, pageSize, coverage });
    }
    const serverMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)$/);
    if (serverMatch && method(init) === 'GET') {
      const found = mockServers.find((item) => item.id === decodeURIComponent(serverMatch[1]));
      return found ? json(found) : error('server_not_found', 'Server was not found.', 404);
    }
    if (serverMatch && method(init) === 'PUT') {
      try {
        const saved = updateServer(decodeURIComponent(serverMatch[1]), await body<ServerSaveInput>(init));
        return saved ? json(saved) : error('server_not_found', 'Server was not found.', 404);
      } catch (err) {
        return serverProxyErrorResponse(err);
      }
    }
    if (serverMatch && method(init) === 'DELETE') {
      const serverId = decodeURIComponent(serverMatch[1]);
      const cleanData = url.searchParams.get('cleanData');
      if (cleanData !== null && cleanData !== '' && cleanData !== 'false' && cleanData !== '0' && cleanData !== 'true' && cleanData !== '1') {
        return error('server_delete_invalid', 'cleanData must be true or false.', 400);
      }
      const deleted = deleteServer(serverId);
      if (!deleted) return error('server_not_found', 'Server was not found.', 404);
      pruneServerFromMockApplications(serverId);
      if (cleanData === 'true' || cleanData === '1') {
        return json(accepted('task-server-cleanup-delete'), 202);
      }
      return json(null, 200);
    }
    const serverOperationMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/(test|restart|agent\/deploy)$/);
    if (serverOperationMatch && method(init) === 'POST') {
      const id = decodeURIComponent(serverOperationMatch[1]);
      const op = serverOperationMatch[2];
      if (op === 'test') {
        try {
          const tested = testServer(id);
          return tested ? json(tested) : error('server_not_found', 'Server was not found.', 404);
        } catch (err) {
          return error('server_unreachable', err instanceof Error ? err.message : 'Server is unreachable.', 502);
        }
      }
      if (op === 'agent/deploy' && mockServers.some((item) => item.id === id)) {
        return json({ taskId: acceptedAgentDeployment(id) }, 202);
      }
      return mockServers.some((item) => item.id === id) ? json(accepted(op.replace('/', '-')), 202) : error('server_not_found', 'Server was not found.', 404);
    }
    const ufwMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/ufw$/);
    if (ufwMatch && method(init) === 'GET') {
      try {
        const state = mockUfwState(decodeURIComponent(ufwMatch[1]));
        return state ? json(state) : error('server_not_found', 'Server was not found.', 404);
      } catch (err) {
        return error('server_unreachable', err instanceof Error ? err.message : 'Server is unreachable.', 502);
      }
    }
    const ufwRulesMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/ufw\/rules$/);
    if (ufwRulesMatch && method(init) === 'POST') {
      try {
        const state = mockAddUfwRule(decodeURIComponent(ufwRulesMatch[1]), await body<UfwAllowInput>(init));
        return state ? json(state) : error('server_not_found', 'Server was not found.', 404);
      } catch (err) {
        return error('ufw_not_installed', err instanceof Error ? err.message : 'UFW is not installed.', 409);
      }
    }
    const ufwDeleteMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/ufw\/rules\/(\d+)$/);
    if (ufwDeleteMatch && method(init) === 'DELETE') {
      const state = mockDeleteUfwRule(decodeURIComponent(ufwDeleteMatch[1]), Number(ufwDeleteMatch[2]));
      return state ? json(state) : error('server_not_found', 'Server was not found.', 404);
    }

    if (url.pathname === '/api/v1/credentials' && method(init) === 'GET') {
      const usage = url.searchParams.get('usage')?.trim() ?? '';
      const filtered = usage ? mockCredentials.filter((item) => (item.usages ?? ['ssh']).includes(usage as 'ssh' | 'image_registry')) : mockCredentials;
      return json(listPage(filtered, url, (item, q) => includesText(q, item.name, item.username, item.id)));
    }
    if (url.pathname === '/api/v1/credentials' && method(init) === 'POST') {
      const input = await body<CredentialInput>(init);
      const usages: ('ssh' | 'image_registry')[] = input.usages?.length ? input.usages : ['ssh'];
      return json(createCredential({ id: `cred-${Date.now()}`, name: input.name, type: input.type, username: input.username, usages, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }), 201);
    }
    const credentialSecretMatch = url.pathname.match(/^\/api\/v1\/credentials\/([^/]+)\/secret$/);
    if (credentialSecretMatch && method(init) === 'GET') {
      const cred = mockCredentials.find((item) => item.id === decodeURIComponent(credentialSecretMatch[1]));
      if (!cred) return error('credential_not_found', 'Credential was not found.', 404);
      if (cred.type === 'private_key') {
        return json({
          id: cred.id,
          type: cred.type,
          username: cred.username,
          privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----\nmock-secret-material-${cred.id}\n-----END OPENSSH PRIVATE KEY-----\n`,
          ...(cred.id === 'cred-ci-runner' ? { passphrase: 'mock-passphrase' } : {}),
        });
      }
      return json({ id: cred.id, type: cred.type, username: cred.username, password: `mock-password-${cred.username}` });
    }
    const credentialMatch = url.pathname.match(/^\/api\/v1\/credentials\/([^/]+)$/);
    if (credentialMatch && method(init) === 'GET') {
      const cred = mockCredentials.find((item) => item.id === decodeURIComponent(credentialMatch[1]));
      if (!cred) return error('credential_not_found', 'Credential was not found.', 404);
      return json(cred.type === 'private_key'
        ? { ...cred, keySummary: { algorithm: 'ED25519', bits: 256, fingerprint: 'SHA256:mock-key-fingerprint', comment: 'deploy@example' } }
        : cred);
    }
    if (credentialMatch && method(init) === 'PUT') {
      const input = await body<CredentialInput>(init);
      const usages: ('ssh' | 'image_registry')[] = input.usages?.length ? input.usages : ['ssh'];
      const saved = updateCredential(decodeURIComponent(credentialMatch[1]), { name: input.name, type: input.type, username: input.username, usages, createdAt: '', updatedAt: new Date().toISOString() });
      return saved ? json(saved) : error('credential_not_found', 'Credential was not found.', 404);
    }
    if (credentialMatch && method(init) === 'DELETE') {
      const result = deleteCredential(decodeURIComponent(credentialMatch[1]));
      if (result === 'in_use') return error('credential_in_use', 'Credential is still used by one or more servers.', 409);
      return result === 'deleted' ? json(null) : error('credential_not_found', 'Credential was not found.', 404);
    }

    if (url.pathname === '/api/v1/dns/domains' && method(init) === 'GET') {
      return json(listPage(mockDnsDomains, url, (item, q) => includesText(q, item.name, item.id, item.provider)));
    }
    if (url.pathname === '/api/v1/dns/domains' && method(init) === 'POST') {
      try {
        return json(createDomain(await body<{ name: string; provider: string }>(init)), 201);
      } catch {
        return error('dns_domain_conflict', 'Domain already exists.', 409);
      }
    }
    const domainMatch = url.pathname.match(/^\/api\/v1\/dns\/domains\/([^/]+)$/);
    if (domainMatch && method(init) === 'PUT') {
      const saved = updateDomain(decodeURIComponent(domainMatch[1]), await body<{ name: string; provider: string }>(init));
      return saved ? json(saved) : error('dns_domain_not_found', 'DNS domain was not found.', 404);
    }
    if (domainMatch && method(init) === 'DELETE') {
      try {
        return deleteDomain(decodeURIComponent(domainMatch[1])) ? json(null) : error('dns_domain_not_found', 'DNS domain was not found.', 404);
      } catch {
        return error('dns_domain_in_use', 'Domain has issued certificates and cannot be deleted.', 409);
      }
    }
    const recordsMatch = url.pathname.match(/^\/api\/v1\/dns\/domains\/([^/]+)\/records$/);
    if (recordsMatch && method(init) === 'GET') {
      try {
        const records = listRecords(decodeURIComponent(recordsMatch[1]));
        return records ? json(snapshot(records)) : error('dns_domain_not_found', 'DNS domain was not found.', 404);
      } catch (err) {
        return error('dns_provider_error', err instanceof Error ? err.message : 'DNS provider rejected the request.', 502);
      }
    }
    if (recordsMatch && method(init) === 'POST') {
      const saved = saveRecord(decodeURIComponent(recordsMatch[1]), await body(init));
      return saved ? json(saved, 201) : error('dns_domain_not_found', 'DNS domain was not found.', 404);
    }
    const recordMatch = url.pathname.match(/^\/api\/v1\/dns\/domains\/([^/]+)\/records\/([^/]+)$/);
    if (recordMatch && method(init) === 'PUT') {
      const saved = saveRecord(decodeURIComponent(recordMatch[1]), await body(init), decodeURIComponent(recordMatch[2]));
      return saved ? json(saved) : error('dns_record_not_found', 'DNS record was not found.', 404);
    }
    if (recordMatch && method(init) === 'DELETE') {
      return deleteRecord(decodeURIComponent(recordMatch[1]), decodeURIComponent(recordMatch[2])) ? json(null) : error('dns_record_not_found', 'DNS record was not found.', 404);
    }
    const recordsRefreshMatch = url.pathname.match(/^\/api\/v1\/dns\/domains\/([^/]+)\/records\/refresh$/);
    if (recordsRefreshMatch && method(init) === 'POST') {
      try {
        const result = refreshRecords(decodeURIComponent(recordsRefreshMatch[1]));
        return result ? json(result, 202) : error('dns_domain_not_found', 'DNS domain was not found.', 404);
      } catch (err) {
        return error('dns_provider_error', err instanceof Error ? err.message : 'DNS provider rejected the request.', 502);
      }
    }

    if (url.pathname === '/api/v1/certificates' && method(init) === 'GET') {
      return json(listPage(mockDomainCertificates, url, (item, q) => includesText(q, item.name, item.domain, item.id, ...(item.domains ?? []))));
    }
    if (url.pathname === '/api/v1/certificates' && method(init) === 'POST') {
      const result = issueCertificate(await body(init));
      return result ? json(result, 201) : error('dns_domain_not_found', 'DNS domain was not found.', 404);
    }
    const certOperationMatch = url.pathname.match(/^\/api\/v1\/certificates\/([^/]+)(?:\/renew)?$/);
    if (certOperationMatch && method(init) === 'GET') {
      const found = mockDomainCertificates.find((item) => item.id === decodeURIComponent(certOperationMatch[1]));
      return found ? json(found) : error('certificate_not_found', 'Certificate was not found.', 404);
    }
    if (certOperationMatch && method(init) === 'PUT') {
      const result = reissueCertificate(decodeURIComponent(certOperationMatch[1]), await body(init));
      return result ? json(result, 202) : error('certificate_not_found', 'Certificate was not found.', 404);
    }
    if (certOperationMatch && method(init) === 'POST' && url.pathname.endsWith('/renew')) {
      return renewCertificate(decodeURIComponent(certOperationMatch[1])) ? json({ taskId: completedTask('certificate-renew'), renewed: false }, 202) : error('certificate_not_found', 'Certificate was not found.', 404);
    }
    if (certOperationMatch && method(init) === 'DELETE') {
      return deleteCertificate(decodeURIComponent(certOperationMatch[1])) ? json(null) : error('certificate_not_found', 'Certificate was not found.', 404);
    }

    if (url.pathname === '/api/v1/self-signed-certificates' && method(init) === 'GET') {
      return json(listPage(mockSelfSigned, url, (item, q) => includesText(q, item.name, item.commonName, item.id, item.fingerprint, ...(item.dnsNames ?? []))));
    }
    if (url.pathname === '/api/v1/self-signed-cas' && method(init) === 'POST') return json(createSelfCa(await body(init)), 201);
    if (url.pathname === '/api/v1/self-signed-certificates' && method(init) === 'POST') return json(createSelfLeaf(await body(init)), 201);
    const selfMatch = url.pathname.match(/^\/api\/v1\/self-signed-certificates\/([^/]+)(?:\/renew)?$/);
    if (selfMatch && method(init) === 'POST' && url.pathname.endsWith('/renew')) {
      const renewed = renewSelfSigned(decodeURIComponent(selfMatch[1]));
      return renewed ? json(renewed) : error('self_signed_certificate_not_found', 'Self-signed certificate was not found.', 404);
    }
    if (selfMatch && method(init) === 'DELETE') {
      return deleteSelfSigned(decodeURIComponent(selfMatch[1])) ? json(null) : error('self_signed_certificate_not_found', 'Self-signed certificate was not found.', 404);
    }

    if (url.pathname === '/api/v1/key-assets' && method(init) === 'GET') {
      return json(listPage(mockKeyAssets, url, (item, q) => includesText(q, item.name, item.commonName, item.fingerprint, item.id)));
    }
    if (url.pathname === '/api/v1/key-assets/ca' && method(init) === 'POST') return json(createAsset(await body(init), 'ca_certificate'), 201);
    if (url.pathname === '/api/v1/key-assets/tls' && method(init) === 'GET') return json(tlsCertificates());
    if (url.pathname === '/api/v1/key-assets/tls' && method(init) === 'POST') return json(createAsset(await body(init), 'tls_certificate'), 201);
    if (url.pathname === '/api/v1/key-assets/ssh/generate' && method(init) === 'POST') return json(createAsset(await body(init), 'ssh_key_pair'), 201);
    if (url.pathname === '/api/v1/key-assets/import' && method(init) === 'POST') return json(createAsset(await body(init)), 201);
    if (url.pathname === '/api/v1/key-assets/exports' && method(init) === 'POST') return json({ taskId: completedTask('key-asset-export') }, 202);
    if (url.pathname === '/api/v1/key-assets/system' && method(init) === 'GET') return json(systemCertificates());
    const systemCertificateResetMatch = url.pathname.match(/^\/api\/v1\/key-assets\/system\/(.+)\/reset$/);
    if (systemCertificateResetMatch && method(init) === 'POST') {
      const certificateId = decodeURIComponent(systemCertificateResetMatch[1]);
      return systemCertificates().some((item) => item.id === certificateId)
        ? json({ taskId: `task-agent-cert-reset-${Date.now()}` }, 202)
        : error('system_certificate_not_found', 'System certificate was not found.', 404);
    }
    const assetFileMatch = url.pathname.match(/^\/api\/v1\/key-assets\/([^/]+)\/files\/([^/]+)$/);
    if (assetFileMatch && method(init) === 'GET') {
      const assetId = decodeURIComponent(assetFileMatch[1]);
      const kind = decodeURIComponent(assetFileMatch[2]);
      const asset = mockKeyAssets.find((item) => item.id === assetId);
      return asset ? blobResponse(`mock key asset file\nasset=${assetId}\nkind=${kind}\n`, `${assetId}-${kind}.pem`) : error('key_asset_not_found', 'Key asset was not found.', 404);
    }
    const assetExportDownloadMatch = url.pathname.match(/^\/api\/v1\/key-assets\/exports\/([^/]+)\/download$/);
    if (assetExportDownloadMatch && method(init) === 'GET') {
      const taskId = decodeURIComponent(assetExportDownloadMatch[1]);
      return blobResponse(`mock key asset export\n${taskId}\n`, `${taskId}.panel-key-assets`);
    }
    if (url.pathname === '/api/v1/key-assets/imports/preflight' && method(init) === 'POST') {
      return json({
        planId: 'plan-conflict-demo',
        expiresAt: new Date(Date.now() + 600000).toISOString(),
        summary: { totalAssets: 3, caCount: 1, tlsCount: 1, sshCount: 1, standaloneTlsCount: 0, conflictCount: 2 },
        assets: [
          { assetId: 'asset-ca-platform', type: 'ca_certificate', name: 'Platform CA', standalone: false, conflictTypes: ['id_conflict', 'overwrite_in_use'] },
          { assetId: 'asset-new-tls', type: 'tls_certificate', name: 'Imported TLS', standalone: false, conflictTypes: [] },
        ],
        conflicts: [
          { assetId: 'asset-ca-platform', assetName: 'Platform CA', assetType: 'ca_certificate', conflictType: 'id_conflict', existingAssetId: 'asset-ca-platform', existingAssetName: 'Platform CA' },
          { assetId: 'asset-ca-platform', assetName: 'Platform CA', assetType: 'ca_certificate', conflictType: 'overwrite_in_use', existingAssetId: 'asset-ca-platform', existingAssetName: 'Platform CA', affectedReferences: [{ resourceType: 'application', resourceId: 'app-gateway', resourceName: 'Entrance gateway', relation: 'ca' }] },
        ],
        requiresDangerConfirm: true,
      });
    }
    const importExecuteMatch = url.pathname.match(/^\/api\/v1\/key-assets\/imports\/([^/]+)\/execute$/);
    if (importExecuteMatch && method(init) === 'POST') {
      const input = await body<{ confirmDangerousOverwrite?: boolean }>(init);
      if (!input.confirmDangerousOverwrite) return error('key_asset_import_confirmation_required', 'Overwrite confirmation is required for in-use key assets.', 409);
      return json({ taskId: completedTask('key-asset-import'), operationId: 'key_asset_import' }, 202);
    }
    const assetMatch = url.pathname.match(/^\/api\/v1\/key-assets\/([^/]+)$/);
    if (assetMatch && method(init) === 'GET') {
      const asset = mockKeyAssets.find((item) => item.id === decodeURIComponent(assetMatch[1]));
      return asset ? json(asset) : error('key_asset_not_found', 'Key asset was not found.', 404);
    }
    if (assetMatch && method(init) === 'DELETE') {
      const result = deleteAsset(decodeURIComponent(assetMatch[1]));
      if (result === 'conflict') return error('key_asset_in_use', 'Key asset is in use and cannot be deleted.', 409);
      return result === 'deleted' ? json(null) : error('key_asset_not_found', 'Key asset was not found.', 404);
    }
    const assetOperationMatch = url.pathname.match(/^\/api\/v1\/key-assets\/([^/]+)\/(reissue|regenerate)$/);
    if (assetOperationMatch && method(init) === 'POST') {
      const result = mutateAsset(decodeURIComponent(assetOperationMatch[1]), assetOperationMatch[2] as 'reissue' | 'regenerate');
      return result ? json(result, 202) : error('key_asset_not_found', 'Key asset was not found.', 404);
    }

    if (url.pathname === '/api/v1/applications' && method(init) === 'GET') {
      return json(listPage(mockApplicationSummaries(), url, (item, q) => includesText(q, item.name, item.imageReference, item.namespace, item.id)));
    }
    if (url.pathname === '/api/v1/applications/template-catalog' && method(init) === 'GET') {
      return json({
        variables: [
          { key: 'app.id', category: 'application', specExpression: '{{ .app.id }}', templateExpression: '{{ .app.id }}' },
          { key: 'app.name', category: 'application', specExpression: '{{ .app.name }}', templateExpression: '{{ .app.name }}' },
          ...mockApplications.map((app) => ({
            key: `applications.${app.id}.containerName`,
            category: 'application_reference',
            specExpression: `{{ (index .applications "${app.id}").containerName }}`,
            templateExpression: `{{ (index .applications "${app.id}").containerName }}`,
            resourceId: app.id,
            resourceName: app.name,
          })),
        ],
        panelFiles: [
          ...mockKeyAssets.flatMap((asset) => asset.downloadKinds.map((downloadKind) => {
            const kind = asset.type === 'ssh_key_pair' && downloadKind === 'public_key' ? 'ssh_public_key' : downloadKind;
            return {
              id: `${asset.id}:${kind}`,
              resourceId: asset.id,
              resourceType: 'key_asset',
              name: asset.name,
              kind,
              source: `key_asset:${asset.id}:${kind}`,
            };
          })),
          ...mockDomainCertificates
            .filter((certificate) => certificate.status === 'issued')
            .flatMap((certificate) => ['certificate', 'private_key'].map((kind) => ({
              id: `${certificate.id}:${kind}`,
              resourceId: certificate.id,
              resourceType: 'certificate',
              name: certificate.name,
              kind,
              source: `certificate:${certificate.id}:${kind}`,
            }))),
        ],
      });
    }
    const appMatch = url.pathname.match(/^\/api\/v1\/applications\/([^/]+)$/);
    if (appMatch && method(init) === 'GET') {
      const found = mockApplications.find((item) => item.id === decodeURIComponent(appMatch[1]));
      return found ? json(found) : error('application_not_found', 'Application was not found.', 404);
    }
    if (appMatch && method(init) === 'DELETE') {
	  const app = mockApplications.find((item) => item.id === decodeURIComponent(appMatch[1]));
	  if (app?.hasPersistentData && url.searchParams.get('confirmPersistentDataDeletion') !== 'true') {
		return error('application_persistent_delete_confirmation_required', 'Persistent data deletion requires confirmation.', 409);
	  }
      return deleteApp(decodeURIComponent(appMatch[1])) ? json(null) : error('application_not_found', 'Application was not found.', 404);
    }
    const appFileListMatch = url.pathname.match(/^\/api\/v1\/applications\/([^/]+)\/files$/);
    if (appFileListMatch && method(init) === 'GET') {
      const files = listAppFiles(decodeURIComponent(appFileListMatch[1]));
      return files ? json(files) : error('application_not_found', 'Application was not found.', 404);
    }
    const appFileContentMatch = url.pathname.match(/^\/api\/v1\/applications\/([^/]+)\/files\/([^/]+)\/content$/);
    if (appFileContentMatch && method(init) === 'GET') {
      const file = deployedAppFileContent(decodeURIComponent(appFileContentMatch[1]), decodeURIComponent(appFileContentMatch[2]));
      return file ? blobResponse(file.content, file.name, file.contentType) : error('application_file_not_found', 'Application file was not found.', 404);
    }
    const appRuntimeMatch = url.pathname.match(/^\/api\/v1\/applications\/([^/]+)\/runtime$/);
    if (appRuntimeMatch) {
      const runtime = appRuntime(decodeURIComponent(appRuntimeMatch[1]));
      return runtime ? json(runtime) : error('application_runtime_unavailable', 'Application runtime is unavailable.', 503);
    }
    const appLogsMatch = url.pathname.match(/^\/api\/v1\/applications\/([^/]+)\/logs$/);
    if (appLogsMatch) {
      const instanceId = url.searchParams.get('instanceId') ?? '';
      if (!instanceId) return error('runtime_instance_required', 'Runtime instance is required', 422);
      const appId = decodeURIComponent(appLogsMatch[1]);
      if (!appRuntime(appId)?.instances.some(item => (item.instanceId || item.id) === instanceId)) return error('not_found', 'Application instance was not found.', 404);
      try {
        return json(appLogs(appId, instanceId));
      } catch (err) {
        return error('application_logs_unavailable', err instanceof Error ? err.message : 'Logs are unavailable.', 503);
      }
    }
    const appPersistentMatch = url.pathname.match(/^\/api\/v1\/applications\/([^/]+)\/persistent-data$/);
    if (appPersistentMatch && method(init) === 'GET') {
      const appId = decodeURIComponent(appPersistentMatch[1]);
      const app = mockApplications.find((item) => item.id === appId);
      if (!app) return error('application_not_found', 'Application was not found.', 404);
	  const serverId = url.searchParams.get('serverId') ?? '';
	  if (!(app.persistentServers ?? []).includes(serverId)) return error('application_persistent_server_invalid', 'Select a recorded persistent data node.', 422);
      if (!app.hasPersistentData) return error('application_persistent_data_unavailable', 'Application has no persistent data mount.', 422);
      return blobResponse(`mock persistent archive\napplication=${appId}\npath=${app.persistentPath}\n`, `${appId}-persistent.zip`, 'application/zip');
    }
    if (appPersistentMatch && method(init) === 'POST') {
      const appId = decodeURIComponent(appPersistentMatch[1]);
      const form = await formBody(init);
      if (!(form.get('file') instanceof File)) return error('application_persistent_archive_required', 'Persistent data restore requires a zip archive.', 422);
      const result = restorePersistentData(appId);
      return result ? json(result, 202) : error('application_not_found', 'Application was not found.', 404);
    }
    const appContainerFilesMatch = url.pathname.match(/^\/api\/v1\/applications\/([^/]+)\/container-files(?:\/(preview|content))?$/);
    if (appContainerFilesMatch && method(init) === 'GET') {
      const appId = decodeURIComponent(appContainerFilesMatch[1]);
      const action = appContainerFilesMatch[2] ?? '';
      const instanceId = url.searchParams.get('instanceId') ?? 'inst-1';
      const targetPath = url.searchParams.get('path') || '/';
      const app = mockApplications.find((item) => item.id === appId);
      if (!app) return error('application_not_found', 'Application was not found.', 404);
      if (action === 'preview') {
        return json({
          instanceId,
          serverId: 'srv-1',
          containerName: `panel-${app.name}`,
          path: targetPath,
          name: targetPath.split('/').pop() || 'file.txt',
          size: 24,
          mode: '-rw-r--r--',
          modTime: new Date().toISOString(),
          contentType: 'text/plain; charset=utf-8',
          isBinary: false,
          truncated: false,
          content: `mock content of ${targetPath}\n`,
        });
      }
      if (action === 'content') {
        const name = targetPath.split('/').pop() || 'file.bin';
        return blobResponse(`mock content of ${targetPath}\n`, name, 'application/octet-stream');
      }
      return json({
        instanceId,
        serverId: 'srv-1',
        containerName: `panel-${app.name}`,
        path: targetPath,
        entries: [
          { name: 'etc', path: targetPath === '/' ? '/etc' : `${targetPath}/etc`, type: 'dir', size: 4096, mode: 'drwxr-xr-x', modTime: new Date().toISOString() },
          { name: 'README.txt', path: targetPath === '/' ? '/README.txt' : `${targetPath}/README.txt`, type: 'file', size: 24, mode: '-rw-r--r--', modTime: new Date().toISOString() },
        ],
        truncated: false,
      });
    }
    const appOperationMatch = url.pathname.match(/^\/api\/v1\/applications\/([^/]+)\/(deploy|stop|restart|image\/check|image\/update)$/);
    if (appOperationMatch && method(init) === 'POST') {
      const appId = decodeURIComponent(appOperationMatch[1]);
      if (appOperationMatch[2] === 'image/check') {
        const app = mockApplications.find((item) => item.id === appId);
        return app ? json(app) : error('application_not_found', 'Application was not found.', 404);
      }
      try {
        const result = appOperation(appId, appOperationMatch[2]);
        return result ? json(result, 202) : error('application_not_found', 'Application was not found.', 404);
      } catch (err) {
        const code = err instanceof Error ? err.message : 'application_operation_invalid';
        return error(code, 'Select at least one deployment server before deploying.', 422);
      }
    }

    if (url.pathname === '/api/v1/application-edit-sessions' && method(init) === 'POST') {
      const input = await body<{ applicationId?: string }>(init);
      return json(beginAppSession(input.applicationId), 201);
    }
    const appSessionMatch = url.pathname.match(/^\/api\/v1\/application-edit-sessions\/([^/]+)$/);
    if (appSessionMatch && method(init) === 'GET') {
      const session = appSession(decodeURIComponent(appSessionMatch[1]));
      return session ? json(session) : error('application_edit_session_not_found', 'Application edit session was not found.', 404);
    }
    if (appSessionMatch && method(init) === 'DELETE') return json(null);
    const appSessionDraftMatch = url.pathname.match(/^\/api\/v1\/application-edit-sessions\/([^/]+)\/draft$/);
    if (appSessionDraftMatch && method(init) === 'PATCH') {
      const input = await body<{ draft: ApplicationEditSession['draft'] }>(init);
      const session = patchAppSession(decodeURIComponent(appSessionDraftMatch[1]), input.draft);
      return session ? json(session) : error('application_edit_session_not_found', 'Application edit session was not found.', 404);
    }
    const appSessionFileMatch = url.pathname.match(/^\/api\/v1\/application-edit-sessions\/([^/]+)\/files\/([^/]+)$/);
    if (appSessionFileMatch && method(init) === 'GET') {
      const file = getAppFile(decodeURIComponent(appSessionFileMatch[1]), decodeURIComponent(appSessionFileMatch[2]));
      return file ? json(file) : error('application_edit_session_file_not_found', 'Application edit session file was not found.', 404);
    }
    if (appSessionFileMatch && method(init) === 'PUT') {
      const session = putAppFile(decodeURIComponent(appSessionFileMatch[1]), decodeURIComponent(appSessionFileMatch[2]), await body<{ name: string; kind: string; contentType: string; contentBase64: string }>(init));
      return session ? json(session) : error('application_edit_session_not_found', 'Application edit session was not found.', 404);
    }
    if (appSessionFileMatch && method(init) === 'DELETE') {
      const session = deleteAppFile(decodeURIComponent(appSessionFileMatch[1]), decodeURIComponent(appSessionFileMatch[2]));
      return session ? json(session) : error('application_edit_session_not_found', 'Application edit session was not found.', 404);
    }
    const appSessionFileContentMatch = url.pathname.match(/^\/api\/v1\/application-edit-sessions\/([^/]+)\/files\/([^/]+)\/content$/);
    if (appSessionFileContentMatch && method(init) === 'GET') {
      const file = appFileContent(decodeURIComponent(appSessionFileContentMatch[1]), decodeURIComponent(appSessionFileContentMatch[2]));
      return file ? blobResponse(file.content, file.name, file.contentType) : error('application_edit_session_file_not_found', 'Application edit session file was not found.', 404);
    }
    const appSessionUploadMatch = url.pathname.match(/^\/api\/v1\/application-edit-sessions\/([^/]+)\/uploads\/([^/]+)$/);
    if (appSessionUploadMatch && method(init) === 'PUT') {
      const form = await formBody(init);
      const file = form.get('file');
      const fileName = decodeURIComponent(appSessionUploadMatch[2]);
      if (!(file instanceof File)) return error('application_upload_file_required', 'Upload requires a file.', 422);
      const session = uploadAppFile(decodeURIComponent(appSessionUploadMatch[1]), fileName, {
        name: textField(form, 'name') || file.name.replace(/\.[^.]+$/, ''),
        filename: file.name,
        size: file.size,
        contentType: file.type || 'application/octet-stream',
      });
      return session ? json(session) : error('application_edit_session_not_found', 'Application edit session was not found.', 404);
    }
    const appSessionArchiveMatch = url.pathname.match(/^\/api\/v1\/application-edit-sessions\/([^/]+)\/archives$/);
    if (appSessionArchiveMatch && method(init) === 'POST') {
      const form = await formBody(init);
      const file = form.get('file');
      const name = textField(form, 'name') || (file instanceof File ? file.name : `archive-${Date.now()}`);
      const session = uploadAppArchive(decodeURIComponent(appSessionArchiveMatch[1]), {
        name,
        filename: file instanceof File ? file.name : `${name}.zip`,
        size: file instanceof File ? file.size : 0,
        contentType: file instanceof File ? file.type || 'application/zip' : 'application/zip',
      });
      return session ? json(session) : error('application_edit_session_not_found', 'Application edit session was not found.', 404);
    }
    const appSessionValidateMatch = url.pathname.match(/^\/api\/v1\/application-edit-sessions\/([^/]+)\/(validate|preview)$/);
    if (appSessionValidateMatch && method(init) === 'POST') {
      const session = appSession(decodeURIComponent(appSessionValidateMatch[1]));
      if (!session) return error('application_edit_session_not_found', 'Application edit session was not found.', 404);
      const diagnostics = appDiagnostics(session);
      if (appSessionValidateMatch[2] === 'validate') return json({ valid: !diagnostics.some((item) => item.severity === 'error'), revision: session.revision, diagnostics });
      return json({ revision: session.revision, diagnostics, token: { value: `apreview-${Date.now()}`, action: 'application.commit', subjectVersion: session.baseResourceVersion.value }, expiresAt: '2026-07-21T08:05:00.000Z' });
    }
    const appSessionCommitMatch = url.pathname.match(/^\/api\/v1\/application-edit-sessions\/([^/]+)\/commit$/);
    if (appSessionCommitMatch && method(init) === 'POST') {
      const sessionId = decodeURIComponent(appSessionCommitMatch[1]);
      const session = appSession(sessionId);
      if (session && appDiagnostics(session).some((item) => item.code === 'application_reverse_proxy_client_max_body_size_invalid')) {
        return error('application_reverse_proxy_client_max_body_size_invalid', 'A reverse-proxy request body limit must use nginx size syntax between 1k and 1024m.', 422);
      }
      try {
        const result = commitAppSession(sessionId);
        return result ? json(result) : error('application_edit_session_not_found', 'Application edit session was not found.', 404);
      } catch (err) {
        return error('resource_version_conflict', err instanceof Error ? err.message : 'Application changed while editing.', 409);
      }
    }

    if (url.pathname === '/api/v1/facility-apps/reverse-proxy' && method(init) === 'GET') return json(mockFacility);
    if (url.pathname === '/api/v1/facility-apps/reverse-proxy/security/events') {
      if (method(init) === 'GET') {
        const limit = Number(url.searchParams.get('limit') ?? '');
        return json(listMockSecurityEvents({
          category: url.searchParams.get('category') || undefined,
          serverId: url.searchParams.get('serverId') || undefined,
          includeIgnored: url.searchParams.get('includeIgnored') === 'true',
          ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}),
        }));
      }
      if (method(init) === 'DELETE') {
        clearMockSecurityEvents(url.searchParams.get('category') || undefined);
        return json({ ok: true });
      }
    }
    const securityIgnoreMatch = url.pathname.match(/^\/api\/v1\/facility-apps\/reverse-proxy\/security\/events\/([^/]+)\/ignore$/);
    if (securityIgnoreMatch && method(init) === 'POST') {
      const input = await body<{ ignored?: boolean }>(init);
      const updated = setMockSecurityEventIgnored(decodeURIComponent(securityIgnoreMatch[1]), Boolean(input?.ignored));
      return updated ? json({ ok: true }) : error('proxy_security_event_not_found', 'Security event was not found.', 404);
    }
    if (url.pathname === '/api/v1/facility-apps/reverse-proxy/security/bans') {
      if (method(init) === 'GET') return json(listMockSecurityBans());
      if (method(init) === 'POST') {
        const input = await body<CreateProxyIpBanInput>(init);
        if (!input?.ipCidr?.trim()) return error('proxy_security_ip_invalid', 'IP or CIDR is required.', 422);
        return json(createMockSecurityBan(input), 201);
      }
    }
    const securityBanMatch = url.pathname.match(/^\/api\/v1\/facility-apps\/reverse-proxy\/security\/bans\/([^/]+)$/);
    if (securityBanMatch && method(init) === 'DELETE') {
      const deleted = deleteMockSecurityBan(decodeURIComponent(securityBanMatch[1]));
      return deleted ? json({ ok: true }) : error('proxy_security_ban_not_found', 'Security ban was not found.', 404);
    }
    if (url.pathname === '/api/v1/facility-apps/reverse-proxy/settings' && method(init) === 'PUT') {
      const input = await body<FacilitySettingsSaveInput>(init);
      if (input.httpPortMode !== 'serve' && input.httpPortMode !== 'redirect') {
        return error('facility_http_port_mode_invalid', 'httpPortMode must be serve or redirect.', 422);
      }
      const directives = input.customHttpDirectives ?? [];
      const invalidLine = directives.findIndex((line) => /[{}#\r\n\0]/.test(line) || line.includes(';') && !line.trim().endsWith(';'));
      if (invalidLine >= 0) return error('facility_custom_directives_invalid', 'A custom http directive is invalid.', 422, { line: invalidLine + 1 });
      // 兼容旧客户端缺省：缺省按 0 处理；显式传入时必须为 0..600 的整数。
      const interval = input.imageUpdateIntervalSeconds === undefined || input.imageUpdateIntervalSeconds === null ? 0 : input.imageUpdateIntervalSeconds;
      if (typeof interval !== 'number' || !Number.isInteger(interval) || interval < 0 || interval > 600) {
        return error('facility_image_update_interval_invalid', 'imageUpdateIntervalSeconds must be an integer between 0 and 600.', 422);
      }
      input.imageUpdateIntervalSeconds = interval;
      return json(saveMockFacilitySettings(input));
    }
    if (url.pathname === '/api/v1/facility-apps/reverse-proxy/image/check' && method(init) === 'POST') {
      return json(mockCheckFacilityImage(), 202);
    }
    if (url.pathname === '/api/v1/facility-apps/reverse-proxy/image/update' && method(init) === 'POST') {
      const input = await body<ProxyImageUpdateInput>(init);
      if (!input?.confirm) return error('facility_proxy_image_update_confirmation_required', 'Explicit confirmation is required before updating the entrance proxy image.', 422);
      if (!mockFacility.image) return error('facility_proxy_image_unavailable', 'Entrance proxy image state is unavailable.', 503);
      return json(mockUpdateFacilityImage(), 202);
    }
    if (url.pathname === '/api/v1/facility-apps/reverse-proxy/image/rollback' && method(init) === 'POST') {
      const input = await body<ProxyImageRollbackInput>(init);
      if (!input?.confirm) return error('facility_proxy_image_rollback_confirmation_required', 'Explicit confirmation is required before rolling back the entrance proxy image.', 422);
      if (!mockFacility.image) return error('facility_proxy_image_unavailable', 'Entrance proxy image state is unavailable.', 503);
      const result = mockRollbackFacilityImage(input);
      return result.skipped ? json(result) : json(result, 202);
    }
    if (url.pathname === '/api/v1/facility-apps/reverse-proxy/image/resume' && method(init) === 'POST') {
      if (!mockFacility.image) return error('facility_proxy_image_unavailable', 'Entrance proxy image state is unavailable.', 503);
      return json(mockResumeFacilityImage());
    }
    if (url.pathname === '/api/v1/facility-apps/reverse-proxy/proxy-plane' && method(init) === 'GET') return json(mockProxyPlane);
    if (url.pathname === '/api/v1/facility-apps/reverse-proxy/proxy-plane' && method(init) === 'PUT') {
      const input = await body<ProxyPlaneSaveInput>(init);
      if (!Array.isArray(input.deploymentServers)) return error('facility_proxy_plane_invalid', 'deploymentServers must be an array of server IDs.', 422);
      return json(saveMockProxyPlane({ deploymentServers: input.deploymentServers }));
    }
    if (url.pathname === '/api/v1/facility-apps/reverse-proxy/config-records' && method(init) === 'GET') return json(listMockConfigRecords());
    const configRecordMatch = url.pathname.match(/^\/api\/v1\/facility-apps\/reverse-proxy\/config-records\/([^/]+)$/);
    if (configRecordMatch && method(init) === 'GET') {
      const record = getMockConfigRecord(decodeURIComponent(configRecordMatch[1]));
      return record ? json(record) : error('facility_config_record_not_found', 'Config record was not found.', 404);
    }
    if (configRecordMatch && method(init) === 'DELETE') {
      const version = Number(url.searchParams.get('version') ?? '');
      const result = deleteMockConfigRecord(decodeURIComponent(configRecordMatch[1]), version);
      if (result === 'deleted') return new Response(null, { status: 204 });
      if (result === 'conflict') return error('facility_config_record_conflict', 'Config record changed; reload before deleting.', 409);
      if (result === 'unsupported') return error('facility_config_record_application', 'Application reverse-proxy records cannot be deleted here.', 422);
      return error('facility_config_record_not_found', 'Config record was not found.', 404);
    }
    const configRecordApplyMatch = url.pathname.match(/^\/api\/v1\/facility-apps\/reverse-proxy\/config-records\/([^/]+)\/apply$/);
    if (configRecordApplyMatch && method(init) === 'POST') {
      const recordId = decodeURIComponent(configRecordApplyMatch[1]);
      if (!applyMockConfigRecord(recordId)) return error('facility_config_record_not_found', 'Config record was not found.', 404);
      return json({ record: getMockConfigRecord(recordId), applyNeeded: true }, 202);
    }
    const gatewayAuthMatch = url.pathname.match(/^\/api\/v1\/facility-apps\/reverse-proxy\/config-records\/([^/]+)\/gateway-auth\/(status|invalidate)$/);
    if (gatewayAuthMatch && method(init) === 'GET' && gatewayAuthMatch[2] === 'status') {
      const status = getMockGatewayAuthStatus(decodeURIComponent(gatewayAuthMatch[1]));
      return status ? json(status) : error('facility_config_record_not_found', 'Config record was not found.', 404);
    }
    if (gatewayAuthMatch && method(init) === 'POST' && gatewayAuthMatch[2] === 'invalidate') {
      const record = invalidateMockGatewayAuth(decodeURIComponent(gatewayAuthMatch[1]));
      return record ? json(record) : error('facility_config_record_not_found', 'Config record was not found.', 404);
    }
    if (url.pathname === '/api/v1/facility-apps/reverse-proxy/diagnostics' && method(init) === 'GET') {
      const serverId = url.searchParams.get('serverId') ?? '';
      if (!serverId || [...url.searchParams.keys()].length !== 1) return json({ error: { code: 'server_required', message: 'Server is required' } }, 422);
      if (!mockFacility.deploymentServers.includes(serverId)) return json({ error: { code: 'not_found', message: 'Facility instance not found' } }, 404);
      return json({ serverId, checkedAt: new Date().toISOString(), status: 'sampled', issues: [], truncated: false });
    }
    if (url.pathname === '/api/v1/facility-apps/reverse-proxy/reconcile' && method(init) === 'POST') return json({ config: mockFacility }, 202);
    if (url.pathname === '/api/v1/facility-apps/reverse-proxy/dns-sync' && method(init) === 'POST') {
      const input = init?.body ? await new Response(init.body).json() as { domains?: string[]; takeover?: boolean; confirmTakeover?: boolean } : {};
      if (input.takeover && !input.confirmTakeover) return json({ error: { code: 'facility_dns_takeover_confirmation_required', message: 'Confirm takeover before overwriting existing DNS records' } }, 422);
      return json({ taskId: 'mock-dns-sync' }, 202);
    }
    if (url.pathname === '/api/v1/facility-apps/network-probe' && method(init) === 'GET') return json(getNetworkProbeConfig());
    if (url.pathname === '/api/v1/facility-apps/network-probe' && method(init) === 'PUT') {
      // 参数校验（含 intervalSeconds 合法区间 60..3600；<60 返回 network_probe_interval_invalid 422）
      // 集中在 mocks/networkProbe.ts，与前端契约共用 utils/networkProbe.ts 的规则。
      try {
        return json(saveNetworkProbeConfig(await body<NetworkProbeSaveInput>(init)));
      } catch (err) {
        if (err instanceof MockNetworkProbeError) return error(err.code, err.message, err.status);
        throw err;
      }
    }
    if (url.pathname === '/api/v1/facility-apps/network-probe/results' && method(init) === 'GET') {
      // `view=targets`（或 targets=1/true）返回按目标聚合的全部服务器摘要，
      // 可选 history=1 附带跨源聚合的 24h 历史；其余请求保持按探测源的矩阵视图。
      const view = (url.searchParams.get('view') ?? '').trim().toLowerCase();
      const targetsView = view === 'targets' || ['1', 'true'].includes((url.searchParams.get('targets') ?? '').trim().toLowerCase());
      const history = ['1', 'true'].includes((url.searchParams.get('history') ?? '').trim().toLowerCase());
      return json(targetsView ? getNetworkProbeTargets(history) : getNetworkProbeMatrix());
    }
    if (url.pathname === '/api/v1/facility-apps/metrics' && method(init) === 'GET') return json(getMetricsFacilityConfig());
    if (url.pathname === '/api/v1/facility-apps/metrics' && method(init) === 'PUT') {
      try {
        return json(saveMetricsFacilityConfig(await body<MetricsFacilitySaveInput>(init)));
      } catch (err) {
        if (err instanceof MockMetricsFacilityError) return error(err.code, err.message, err.status);
        throw err;
      }
    }
    if (url.pathname === '/api/v1/facility-apps/storage-share' && method(init) === 'GET') return json(mockStorageShare);
    if (url.pathname === '/api/v1/facility-apps/storage-share' && method(init) === 'PUT') {
      const input = init?.body ? await new Response(init.body).json() as { servers?: Array<{ serverId?: string; root?: string }> } : {};
      return json(saveStorageShare({ servers: (input.servers ?? []).map((item) => ({ serverId: item.serverId ?? '', root: item.root ?? '' })), version: 0 }));
    }
    if (url.pathname === '/api/v1/facility-apps/storage-share/status' && method(init) === 'GET') {
      return json({
        servers: mockStorageShare.servers.map((server) => ({ serverId: server.serverId, root: server.root, agentOnline: true, serverInstalled: true, rootExists: true, exportLive: mockStorageShare.enabled })),
        partitions: [],
      });
    }
    if (url.pathname === '/api/v1/facility-apps/storage-share/reconcile' && method(init) === 'POST') return json({ taskId: 'mock-storage-share-reconcile', config: mockStorageShare }, 202);
    if (url.pathname === '/api/v1/facility-apps/storage-share' && method(init) === 'DELETE') {
      uninstallStorageShare();
      return json(mockStorageShare);
    }
    const storagePartitionDownloadMatch = url.pathname.match(/^\/api\/v1\/facility-apps\/storage-share\/partitions\/([^/]+)\/download$/);
    if (storagePartitionDownloadMatch && method(init) === 'GET') {
      return blobResponse('mock storage partition data', `partition-${decodeURIComponent(storagePartitionDownloadMatch[1])}.tgz`, 'application/gzip');
    }
    const storagePartitionDeleteMatch = url.pathname.match(/^\/api\/v1\/facility-apps\/storage-share\/partitions\/([^/]+)$/);
    if (storagePartitionDeleteMatch && method(init) === 'DELETE') {
      if (!deleteStoragePartition(decodeURIComponent(storagePartitionDeleteMatch[1]))) return error('storage_share_partition', 'Storage share partition is not found.', 404);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/api/v1/facility-apps/reverse-proxy/edit-sessions' && method(init) === 'POST') {
      const input = await body<{ recordId?: string; draft?: FacilityRouteDomain }>(init);
      if (!input.recordId) return error('facility_record_id_required', 'Editing a reverse-proxy config requires recordId.', 422);
      const session = beginFacilitySession(input.recordId, input.draft);
      return session ? json(session, 201) : error('facility_config_record_not_found', 'Config record was not found; a new record requires a draft.', 404);
    }
    const facilitySessionMatch = url.pathname.match(/^\/api\/v1\/facility-apps\/reverse-proxy\/edit-sessions\/([^/]+)$/);
    if (facilitySessionMatch && method(init) === 'GET') {
      const session = facilitySession(decodeURIComponent(facilitySessionMatch[1]));
      return session ? json(session) : error('facility_edit_session_not_found', 'Facility edit session was not found.', 404);
    }
    if (facilitySessionMatch && method(init) === 'DELETE') return json(null);
    const facilityDraftMatch = url.pathname.match(/^\/api\/v1\/facility-apps\/reverse-proxy\/edit-sessions\/([^/]+)\/draft$/);
    if (facilityDraftMatch && method(init) === 'PATCH') {
      const input = await body<{ draft: FacilityRouteDomain }>(init);
      const session = patchFacilitySession(decodeURIComponent(facilityDraftMatch[1]), input.draft);
      return session ? json(session) : error('facility_edit_session_not_found', 'Facility edit session was not found.', 404);
    }
    const facilityAssetMatch = url.pathname.match(/^\/api\/v1\/facility-apps\/reverse-proxy\/edit-sessions\/([^/]+)\/assets\/([^/]+)$/);
    if (facilityAssetMatch && method(init) === 'PUT') {
      const form = await formBody(init);
      const file = form.get('file');
      const assetName = decodeURIComponent(facilityAssetMatch[2]);
      const session = putFacilityAsset(decodeURIComponent(facilityAssetMatch[1]), assetName, {
        name: textField(form, 'name') || (file instanceof File ? file.name.replace(/\.[^.]+$/, '') : assetName),
        kind: textField(form, 'kind') || (file instanceof File && file.name.endsWith('.zip') ? 'uploaded_bundle' : 'uploaded_file'),
        contentMode: textField(form, 'contentMode') === 'text' ? 'text' : 'binary',
        filename: file instanceof File ? file.name : `${assetName}.bin`,
        size: file instanceof File ? file.size : 0,
      });
      return session ? json(session) : error('facility_edit_session_not_found', 'Facility edit session was not found.', 404);
    }
    if (facilityAssetMatch && method(init) === 'DELETE') {
      const session = deleteFacilityAsset(decodeURIComponent(facilityAssetMatch[1]), decodeURIComponent(facilityAssetMatch[2]));
      return session ? json(session) : error('facility_edit_session_not_found', 'Facility edit session was not found.', 404);
    }
    const facilityAssetContentMatch = url.pathname.match(/^\/api\/v1\/facility-apps\/reverse-proxy\/edit-sessions\/([^/]+)\/assets\/([^/]+)\/content$/);
    if (facilityAssetContentMatch && method(init) === 'GET') {
      const asset = facilityAssetContent(decodeURIComponent(facilityAssetContentMatch[1]), decodeURIComponent(facilityAssetContentMatch[2]));
      return asset ? blobResponse(asset.content, asset.name, asset.contentType) : error('facility_edit_asset_not_found', 'Facility edit asset was not found.', 404);
    }
    const facilityStaticAssetContentMatch = url.pathname.match(/^\/api\/v1\/facility-apps\/reverse-proxy\/static-assets\/([^/]+)\/content$/);
    if (facilityStaticAssetContentMatch && method(init) === 'GET') {
      const recordId = url.searchParams.get('recordId') ?? '';
      if (!recordId) return error('facility_record_id_required', 'Downloading a committed static asset requires recordId.', 400);
      const asset = facilityStaticAssetContent(recordId, decodeURIComponent(facilityStaticAssetContentMatch[1]));
      return asset ? blobResponse(asset.content, asset.name, asset.contentType) : error('facility_static_asset_not_found', 'Facility static asset was not found.', 404);
    }
    const facilityValidateMatch = url.pathname.match(/^\/api\/v1\/facility-apps\/reverse-proxy\/edit-sessions\/([^/]+)\/(validate|preview)$/);
    if (facilityValidateMatch && method(init) === 'POST') {
      const session = facilitySession(decodeURIComponent(facilityValidateMatch[1]));
      if (!session) return error('facility_edit_session_not_found', 'Facility edit session was not found.', 404);
      const diagnostics = facilityDiagnostics(session);
      if (facilityValidateMatch[2] === 'validate') return json({ valid: !diagnostics.some((item) => item.severity === 'error'), revision: session.revision, diagnostics });
      return json({ revision: session.revision, diagnostics, token: { value: `fpreview-${Date.now()}`, action: 'facility.reverse_proxy.commit', subjectVersion: session.baseResourceVersion.value }, expiresAt: '2026-07-21T08:05:00.000Z' });
    }
    const facilityCommitMatch = url.pathname.match(/^\/api\/v1\/facility-apps\/reverse-proxy\/edit-sessions\/([^/]+)\/commit$/);
    if (facilityCommitMatch && method(init) === 'POST') {
      const sessionId = decodeURIComponent(facilityCommitMatch[1]);
      const session = facilitySession(sessionId);
      if (session) {
        const diagnostics = facilityDiagnostics(session);
        const bodyLimitError = diagnostics.find((item) => item.code === 'facility_client_max_body_size_invalid');
        if (bodyLimitError) {
          return error('facility_client_max_body_size_invalid', 'The request body limit must use nginx size syntax between 1k and 1024m.', 422);
        }
        const domainConflict = diagnostics.find((item) => item.code === 'facility_domain_duplicate' || item.code === 'facility_domain_owner_conflict');
        if (domainConflict) {
          return error(domainConflict.code, domainConflict.message, 409);
        }
      }
      try {
        const result = commitFacilitySession(sessionId);
        return result ? json(result) : error('facility_edit_session_not_found', 'Facility edit session was not found.', 404);
      } catch (err) {
        const code = err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
          ? err.code
          : 'facility_commit_failed';
        return error(code, err instanceof Error ? err.message : 'Gateway commit failed after preview.', 409);
      }
    }

    const eventsMethod = method(init);
    const eventsResponse = mockEventsRoute(
      url,
      eventsMethod,
      eventsMethod === 'POST' ? await body<Record<string, unknown>>(init) : undefined,
    );
    if (eventsResponse) return eventsResponse;

    // 事件通知长轮询：mock 异步挂起约 1s 后返回空页（模拟长轮询，避免高频忙轮询）。
    if (isNotificationsRoute(url, eventsMethod)) {
      return mockNotificationsRoute(url, init);
    }

    if (url.pathname === '/api/v1/executions' && method(init) === 'GET') {
      const status = url.searchParams.get('status') || '';
      const type = url.searchParams.get('type') || '';
      const serverId = url.searchParams.get('serverId') || '';
      const operationId = url.searchParams.get('operationId') || '';
      const page = Math.max(1, Number(url.searchParams.get('page') || 1));
      const pageSize = Math.max(1, Math.min(100, Number(url.searchParams.get('pageSize') || url.searchParams.get('limit') || 50)));
      let items = mockTasks;
      if (status) items = items.filter((item) => item.status === status);
      if (type) items = items.filter((item) => item.type === type);
      if (serverId) items = items.filter((item) => item.serverId === serverId);
      if (operationId) items = items.filter((item) => item.operationId === operationId);
      const total = items.length;
      const start = (page - 1) * pageSize;
      return json({ items: items.slice(start, start + pageSize), total, page, pageSize });
    }
    const taskMatch = url.pathname.match(/^\/api\/v1\/executions\/([^/]+)$/);
    if (taskMatch && method(init) === 'GET') {
      const found = mockTasks.find((item) => item.id === decodeURIComponent(taskMatch[1]));
      return found ? json(found) : error('task_not_found', 'Task was not found.', 404);
    }
    const taskStepsMatch = url.pathname.match(/^\/api\/v1\/executions\/([^/]+)\/steps$/);
    if (taskStepsMatch && method(init) === 'GET') return json(mockTaskSteps[decodeURIComponent(taskStepsMatch[1])] ?? []);
    const taskLogsMatch = url.pathname.match(/^\/api\/v1\/executions\/([^/]+)\/logs$/);
    if (taskLogsMatch && method(init) === 'GET') {
      const after = Number(url.searchParams.get('after') || 0);
      const logs = (mockTaskLogs[decodeURIComponent(taskLogsMatch[1])] ?? []).filter((item) => item.cursor > after);
      return json({ nextCursor: logs.at(-1)?.cursor ?? after, logs });
    }
    const resolveMatch = url.pathname.match(/^\/api\/v1\/executions\/([^/]+)\/resolve$/);
    if (resolveMatch && method(init) === 'POST') {
      const result = resolveMockExecution(decodeURIComponent(resolveMatch[1]!), await body(init));
      return result ? json(result) : error('execution_verification_invalid', 'Choose a verified outcome and provide the supporting reason for an uncertain execution.', 409);
    }
    const taskOperationMatch = url.pathname.match(/^\/api\/v1\/executions\/([^/]+)\/(retry|run-now)$/);
    if (taskOperationMatch && method(init) === 'POST') {
      const result = taskOperationMatch[2] === 'retry' ? retryTask(decodeURIComponent(taskOperationMatch[1])) : runTaskNow(decodeURIComponent(taskOperationMatch[1]));
      return result ? json(result, 202) : error('task_operation_unavailable', 'Task operation is unavailable for this task.', 422);
    }

    if (url.pathname === '/api/v1/settings/runtime' && method(init) === 'GET') {
      // Mock 协调器没有后台 worker：运行满 8 秒的 GET 视为完成，便于演示摘要刷新。
      return json(settleMockRuntimeAutoUpdate());
    }
    if (url.pathname === '/api/v1/settings/public-branding' && method(init) === 'GET') return json(mockRuntimeSettings.branding);
    if (url.pathname === '/api/v1/settings/appearance' && method(init) === 'GET') return json(mockAppearance);
    if (url.pathname === '/api/v1/settings/appearance' && method(init) === 'PUT') {
      try {
        const saved = saveMockAppearance(await body<AppearanceUpdate>(init));
        persistMockState();
        return json(saved);
      } catch (err) {
        const code = (err as { code?: string }).code ?? 'settings_conflict';
        return error(code, err instanceof Error ? err.message : 'Appearance settings are invalid.', code === 'background_required' ? 422 : 409);
      }
    }
    if (url.pathname === '/api/v1/settings/appearance/background' && method(init) === 'POST') {
      const saved = uploadMockBackground();
      persistMockState();
      return json(saved);
    }
    if (url.pathname === '/api/v1/settings/appearance/background' && method(init) === 'DELETE') {
      const saved = removeMockBackground();
      persistMockState();
      return json(saved);
    }
    if (url.pathname === '/api/v1/settings/appearance/background/content' && method(init) === 'GET') {
      if (!mockAppearance.background.hasImage) return error('background_not_found', 'No background image is configured.', 404);
      return blobResponse(mockBackgroundBlob(), 'background.png', 'image/png');
    }
    if (url.pathname === '/api/v1/settings/public-appearance' && method(init) === 'GET') return json(publicMockAppearance());
    if (url.pathname === '/api/v1/system/version' && method(init) === 'GET') return json({ version: '0.2.0-dev', channel: 'dev', commit: 'mock', repository: 'mock/panel', latestVersion: '', updateAvailable: false });
    if (url.pathname === '/api/v1/settings/runtime/general' && method(init) === 'PUT') {
      try {
        return json(saveRuntimeGeneral(await body<RuntimeGeneralUpdate>(init)));
      } catch (err) {
        return error('settings_conflict', err instanceof Error ? err.message : 'Settings conflict.', 409);
      }
    }
    if (url.pathname === '/api/v1/settings/runtime/security' && method(init) === 'PUT') return json(saveRuntimeSecurity(await body<RuntimeSecurityUpdate>(init)));
    if (url.pathname === '/api/v1/settings/runtime/certificates' && method(init) === 'PUT') return json(saveRuntimeCertificates(await body<RuntimeCertificatesUpdate>(init)));
    if (url.pathname === '/api/v1/settings/runtime/agent' && method(init) === 'PUT') return json(saveRuntimeAgent(await body<RuntimeAgentUpdate>(init)));
    if (url.pathname === '/api/v1/settings/runtime/branding' && method(init) === 'PUT') return json(saveRuntimeBranding(await body<RuntimeBrandingUpdate>(init)));
    if (url.pathname === '/api/v1/settings/runtime/auto-update' && method(init) === 'PUT') return json(saveRuntimeAutoUpdate(await body<RuntimeAutoUpdateUpdate>(init)));
    if (url.pathname === '/api/v1/image-registries' && method(init) === 'GET') {
      return json(listPage(listMockImageRegistries(), url, (item, q) => includesText(q, item.name, item.prefix, item.mirrorEndpoint, item.id)));
    }
    if (url.pathname === '/api/v1/image-registries' && method(init) === 'POST') {
      const input = await body<ImageRegistrySaveInput>(init);
      if (!input.name?.trim()) return error('image_registry_name_required', 'Registry name is required.', 422);
      if (!input.prefix?.trim() || input.prefix.includes('://')) return error('image_registry_prefix_invalid', 'Registry prefix is invalid.', 422);
      return json(createMockImageRegistry(input), 201);
    }
    const registryTestMatch = url.pathname.match(/^\/api\/v1\/image-registries\/([^/]+)\/test$/);
    if (registryTestMatch && method(init) === 'POST') {
      const res = testMockImageRegistry(decodeURIComponent(registryTestMatch[1]));
      return res ? json(res) : error('image_registry_not_found', 'Image registry was not found.', 404);
    }
    const registryMatch = url.pathname.match(/^\/api\/v1\/image-registries\/([^/]+)$/);
    if (registryMatch && method(init) === 'GET') {
      const found = getMockImageRegistry(decodeURIComponent(registryMatch[1]));
      return found ? json(found) : error('image_registry_not_found', 'Image registry was not found.', 404);
    }
    if (registryMatch && method(init) === 'PUT') {
      const saved = updateMockImageRegistry(decodeURIComponent(registryMatch[1]), await body<ImageRegistrySaveInput>(init));
      return saved ? json(saved) : error('image_registry_not_found', 'Image registry was not found.', 404);
    }
    if (registryMatch && method(init) === 'DELETE') {
      const status = deleteMockImageRegistry(decodeURIComponent(registryMatch[1]));
      if (status === 'default') return error('image_registry_default_immutable', 'Default Docker Hub registry cannot be deleted.', 409);
      return status === 'deleted' ? json({ deleted: true }) : error('image_registry_not_found', 'Image registry was not found.', 404);
    }
    if (url.pathname === '/api/v1/settings/runtime/events' && method(init) === 'PUT') {
      try {
        return json(saveRuntimeEvents(await body<RuntimeEventsUpdate>(init)));
      } catch (err) {
        if (err instanceof MockEventsSettingsError) return error(err.code, err.message, 422);
        throw err;
      }
    }
    if (url.pathname === '/api/v1/settings/runtime/webdav' && method(init) === 'PUT') {
      try {
        return json(saveRuntimeWebDAV(await body<RuntimeWebDAVUpdate>(init)));
      } catch (err) {
        if (err instanceof MockWebDAVSettingsError) return error(err.code, err.message, 422);
        throw err;
      }
    }
    if (url.pathname === '/api/v1/settings/runtime/backups' && method(init) === 'PUT') {
      try {
        return json(saveRuntimeBackup(await body<RuntimeBackupUpdate>(init)));
      } catch (err) {
        if (err instanceof MockBackupSettingsError) return error(err.code, err.message, 422);
        throw err;
      }
    }
    if (url.pathname === '/api/v1/settings/runtime/backups/password' && method(init) === 'GET') {
      return json(getMockBackupPasswordInfo());
    }
    if (url.pathname === '/api/v1/settings/runtime/auto-update/run' && method(init) === 'POST') {
      const current = mockRuntimeSettings.autoUpdate;
      if (!current?.appsEnabled && !current?.packagesEnabled) {
        return error('auto_update_disabled', 'Enable applications or package updates before running the coordinator.', 422);
      }
      return json(runRuntimeAutoUpdate(), 202);
    }
    if (url.pathname === '/api/v1/settings/server-variables' && method(init) === 'GET') return json(mockServerVariables);
    if (url.pathname === '/api/v1/settings/server-variables' && method(init) === 'PUT') {
      try {
        const input = await body<{ definitions: typeof mockServerVariables }>(init);
        return json(saveServerVariables(input.definitions ?? []));
      } catch (err) {
        return error('server_variables_invalid', err instanceof Error ? err.message : 'Server variables are invalid.', 422);
      }
    }
    if (url.pathname === '/api/v1/backups/export' && method(init) === 'POST') return json(startExport(), 202);
    if (url.pathname === '/api/v1/backups' && method(init) === 'GET') {
      return json(listMockBackups({ kind: url.searchParams.get('kind'), applicationId: url.searchParams.get('applicationId') }));
    }
    if (url.pathname === '/api/v1/backups/system/run' && method(init) === 'POST') {
      try {
        return json(runMockSystemBackup(), 202);
      } catch (err) {
        return backupErrorResponse(err);
      }
    }
    if (url.pathname === '/api/v1/backups/applications/run' && method(init) === 'POST') {
      try {
        const input = await body<{ applicationId?: string }>(init);
        return json(runMockApplicationsBackup(input.applicationId), 202);
      } catch (err) {
        return backupErrorResponse(err);
      }
    }
    if (url.pathname === '/api/v1/backups/restore/preflight' && method(init) === 'POST') {
      try {
        return json(preflightMockRestore(await restoreInput(init)));
      } catch (err) {
        return backupErrorResponse(err);
      }
    }
    if (url.pathname === '/api/v1/backups/restore/confirm' && method(init) === 'POST') {
      try {
        const { pendingManifest, simulateFailure } = confirmMockRestore(await restoreInput(init));
        beginMockRestorePending(pendingManifest, simulateFailure);
        return json({ pending: true, restartSupported: true });
      } catch (err) {
        return backupErrorResponse(err);
      }
    }
    const backupDownloadMatch = url.pathname.match(/^\/api\/v1\/backups\/([^/]+)\/download$/);
    if (backupDownloadMatch && method(init) === 'GET') {
      const record = getMockBackupRecord(decodeURIComponent(backupDownloadMatch[1]));
      if (!record) return error('backup_not_found', 'Backup archive file no longer exists', 404);
      return blobResponse(`mock backup archive: ${record.filename}`, record.filename);
    }
    const backupRestoreMatch = url.pathname.match(/^\/api\/v1\/backups\/([^/]+)\/restore$/);
    if (backupRestoreMatch && method(init) === 'POST') {
      try {
        const result = restoreMockBackupRecord(decodeURIComponent(backupRestoreMatch[1]), await body<{ confirmOverwrite?: boolean; password?: string }>(init));
        if ('restored' in result) return json(result);
        beginMockRestorePending(result.pendingManifest);
        return json({ pending: true, restartSupported: true });
      } catch (err) {
        return backupErrorResponse(err);
      }
    }
    const backupRecordMatch = url.pathname.match(/^\/api\/v1\/backups\/([^/]+)$/);
    if (backupRecordMatch && method(init) === 'DELETE') {
      try {
        deleteMockBackup(decodeURIComponent(backupRecordMatch[1]));
        return new Response(null, { status: 204 });
      } catch (err) {
        return backupErrorResponse(err);
      }
    }

    if (url.pathname === '/api/v1/auth/login' && method(init) === 'POST') {
      const input = await body<{ username?: string; password?: string }>(init);
      // 有待处理恢复时，登录接口进入独立的维护会话：token 与普通面板会话隔离，
      // 并且只在 restore 待处理期间签发，普通登录行为保持不变。
      if (hasPendingMockRestore()) {
        const username = input.username?.trim() || mockUsername;
        if (authValidationEnabled() && (username !== mockUsername || input.password !== mockPassword)) {
          return error('unauthorized', 'Invalid username or password.', 401);
        }
        return json(issueMockMaintenanceSession(username));
      }
      if (!authValidationEnabled()) {
        mockUsername = input.username?.trim() || mockUsername;
        resetExport();
        return json(authSession());
      }
      if (input.username !== mockUsername || input.password !== mockPassword) return error('unauthorized', 'Invalid username or password.', 401);
      resetExport();
      return json(authSession());
    }
    if (url.pathname === '/api/v1/auth/session' && method(init) === 'GET') {
      if (!authValidationEnabled()) return json(authSession());
      return authorization(init) === `Bearer ${mockAuthToken}` ? json(authSession()) : json({ authenticated: false });
    }
    if (url.pathname === '/api/v1/auth/logout' && method(init) === 'POST') {
      if (mockMaintenanceAuthorized(authorization(init))) logoutMockMaintenance();
      return json({ authenticated: false });
    }
    if (url.pathname === '/api/v1/auth/account' && method(init) === 'POST') {
      const input = await body<{ currentPassword?: string; username?: string; newPassword?: string }>(init);
      if (!authValidationEnabled()) {
        mockUsername = input.username?.trim() || mockUsername;
        mockPasswordChangeRequired = false;
        return json({ authenticated: false, mustRelogin: true });
      }
      if (input.currentPassword !== mockPassword) return error('unauthorized', 'Authentication failed.', 401);
      if (!input.username?.trim()) return error('admin_username_required', 'Username is required.', 422);
      const newPassword = input.newPassword || '';
      if (newPassword.length < 8) return error('admin_password_too_short', 'Password must be at least 8 characters.', 422);
      if (newPassword === input.currentPassword) return error('admin_password_unchanged', 'New password must be different from the current password.', 422);
      mockPassword = newPassword;
      mockUsername = input.username.trim();
      mockPasswordChangeRequired = false;
      return json({ authenticated: false, mustRelogin: true });
    }
    if (url.pathname === '/api/v1/auth/jwt-secret' && method(init) === 'POST') {
      return json({ authenticated: false, mustRelogin: true });
    }
    if (url.pathname === '/api/v1/setup/status' && method(init) === 'GET') return json({ required: false });
    if (url.pathname === '/api/v1/setup' && method(init) === 'POST') return json({ created: true }, 201);
    if (url.pathname === '/api/v1/permissions' && method(init) === 'GET') {
      return json({
        groups: [
          { key: 'overview', labelKey: 'permissions.group.overview', order: 10 },
          { key: 'servers', labelKey: 'permissions.group.servers', order: 20 },
          { key: 'credentials', labelKey: 'permissions.group.credentials', order: 25 },
          { key: 'containers', labelKey: 'permissions.group.containers', order: 30 },
          { key: 'applications', labelKey: 'permissions.group.applications', order: 40 },
          { key: 'facilities', labelKey: 'permissions.group.facilities', order: 50 },
          { key: 'dns', labelKey: 'permissions.group.dns', order: 60 },
          { key: 'certificates', labelKey: 'permissions.group.certificates', order: 70 },
          { key: 'keyassets', labelKey: 'permissions.group.keyassets', order: 80 },
          { key: 'events', labelKey: 'permissions.group.events', order: 90 },
          { key: 'tasks', labelKey: 'permissions.group.tasks', order: 100 },
          { key: 'backups', labelKey: 'permissions.group.backups', order: 110 },
          { key: 'settings', labelKey: 'permissions.group.settings', order: 120 },
          { key: 'debug', labelKey: 'permissions.group.debug', order: 130 },
          { key: 'access', labelKey: 'permissions.group.access', order: 140 },
        ],
        permissions: mockPermissions.map((key) => ({
          key,
          group: key.split('.')[0],
          labelKey: `permissions.${key}.label`,
          descriptionKey: `permissions.${key}.description`,
          risk: 'normal',
          mode: key.endsWith('.view') || key.endsWith('.export') ? 'read' : 'write',
          grantable: !key.startsWith('access.'),
          ui: [],
        })),
      });
    }
    if (url.pathname === '/api/v1/users' && method(init) === 'GET') {
      const { page, pageSize, q } = parseListPage(url);
      const statusParam = url.searchParams.get('status');
      const all = mockAccessUsersView();
      const filtered = all.filter((user) => {
        if (statusParam && user.status !== statusParam) return false;
        if (q && !includesText(q, user.username, user.displayName, user.id, ...user.roles.map((role) => role.name))) return false;
        return true;
      });
      const start = (page - 1) * pageSize;
      return json({ items: filtered.slice(start, start + pageSize), total: filtered.length, page, pageSize });
    }
    if (url.pathname === '/api/v1/users' && method(init) === 'POST') {
      const input = await body<{ username?: string; displayName?: string; password?: string; roleIds?: string[] }>(init);
      const username = (input.username || '').trim();
      if (username.length < 3) return error('username_invalid', 'Username must be at least 3 characters.', 422);
      if (mockAccessUsers.some((user) => user.username.toLowerCase() === username.toLowerCase() || (user.id === 'usr_admin' && mockUsername.toLowerCase() === username.toLowerCase()))) {
        return error('username_taken', 'Username is already in use.', 409);
      }
      if ((input.password || '').length < 8) return error('password_too_short', 'Password must be at least 8 characters.', 422);
      const roles = (input.roleIds || []).map((roleId) => mockAccessRoles.find((role) => role.id === roleId)).filter(Boolean) as MockAccessRole[];
      if (roles.length === 0) return error('roles_required', 'Select at least one role.', 422);
      const now = new Date().toISOString();
      const created: MockAccessUser = {
        id: `usr_${Date.now().toString(36)}`,
        username,
        displayName: (input.displayName || '').trim() || username,
        status: 'active',
        builtin: false,
        mustChangePassword: true,
        roles: roles.map((role) => ({ id: role.id, key: role.key, name: role.name })),
        createdAt: now,
      };
      mockAccessUsers.push(created);
      return json(created, 201);
    }
    const userPasswordMatch = url.pathname.match(/^\/api\/v1\/users\/([^/]+)\/password$/);
    if (userPasswordMatch && method(init) === 'POST') {
      const found = mockAccessUsers.find((user) => user.id === userPasswordMatch[1]);
      if (!found) return error('user_not_found', 'User was not found.', 404);
      const input = await body<{ newPassword?: string }>(init);
      const newPassword = input.newPassword || '';
      if (newPassword.length < 8) return error('password_too_short', 'Password must be at least 8 characters.', 422);
      if (new TextEncoder().encode(newPassword).length > 72) return error('password_too_long', 'Password must be at most 72 bytes.', 422);
      found.mustChangePassword = true;
      return json({ updated: true });
    }
    const userLogoutMatch = url.pathname.match(/^\/api\/v1\/users\/([^/]+)\/logout$/);
    if (userLogoutMatch && method(init) === 'POST') {
      const found = mockAccessUsers.find((user) => user.id === userLogoutMatch[1]);
      if (!found) return error('user_not_found', 'User was not found.', 404);
      return json({ signedOut: true });
    }
    const userMatch = url.pathname.match(/^\/api\/v1\/users\/([^/]+)$/);
    if (userMatch) {
      const found = mockAccessUsers.find((user) => user.id === userMatch[1]);
      if (!found) return error('user_not_found', 'User was not found.', 404);
      if (method(init) === 'PATCH') {
        const input = await body<{ displayName?: string; status?: string; roleIds?: string[] }>(init);
        if (found.builtin) {
          if (input.status !== undefined && input.status !== 'active') return error('builtin_user_protected', 'The built-in administrator cannot be disabled.', 409);
          if (input.roleIds !== undefined) return error('builtin_user_protected', 'The built-in administrator keeps all roles.', 409);
        }
        if (input.displayName !== undefined) found.displayName = input.displayName.trim() || found.username;
        if (input.status === 'active' || input.status === 'disabled') {
          if (!found.builtin) found.status = input.status;
        }
        if (input.roleIds !== undefined && !found.builtin) {
          const roles = input.roleIds.map((roleId) => mockAccessRoles.find((role) => role.id === roleId)).filter(Boolean) as MockAccessRole[];
          if (roles.length === 0) return error('roles_required', 'Select at least one role.', 422);
          found.roles = roles.map((role) => ({ id: role.id, key: role.key, name: role.name }));
        }
        return json(found);
      }
      if (method(init) === 'DELETE') {
        if (found.builtin) return error('builtin_user_protected', 'The built-in administrator cannot be deleted.', 409);
        mockAccessUsers = mockAccessUsers.filter((user) => user.id !== found.id);
        return new Response(null, { status: 204 });
      }
    }
    if (url.pathname === '/api/v1/roles' && method(init) === 'GET') {
      return json({ items: mockAccessRolesView() });
    }
    if (url.pathname === '/api/v1/roles' && method(init) === 'POST') {
      const input = await body<{ name?: string; description?: string; permissionKeys?: string[] }>(init);
      const name = (input.name || '').trim();
      if (!name) return error('role_name_required', 'Role name is required.', 422);
      if (mockAccessRoles.some((role) => role.name.toLowerCase() === name.toLowerCase())) {
        return error('role_name_taken', 'A role with this name already exists.', 409);
      }
      const permissionKeys = [...new Set((input.permissionKeys || []).filter((key) => mockPermissions.includes(key)))];
      const createdAt = new Date().toISOString();
      const created: MockAccessRole = {
        id: `role_${Date.now().toString(36)}`,
        key: `custom_${mockAccessRoles.length + 1}`,
        name,
        description: (input.description || '').trim(),
        builtin: false,
        permissionKeys,
        createdAt,
      };
      mockAccessRoles.push(created);
      return json({ ...created, userCount: 0 }, 201);
    }
    const roleMatch = url.pathname.match(/^\/api\/v1\/roles\/([^/]+)$/);
    if (roleMatch) {
      const found = mockAccessRoles.find((role) => role.id === roleMatch[1]);
      if (!found) return error('role_not_found', 'Role was not found.', 404);
      if (method(init) === 'PATCH') {
        const input = await body<{ name?: string; description?: string; permissionKeys?: string[] }>(init);
        if (found.builtin && (input.name !== undefined || input.permissionKeys !== undefined)) {
          return error('builtin_role_protected', 'The built-in administrator role cannot be renamed or narrowed.', 409);
        }
        const name = (input.name ?? found.name).trim();
        if (!name) return error('role_name_required', 'Role name is required.', 422);
        if (mockAccessRoles.some((role) => role.id !== found.id && role.name.toLowerCase() === name.toLowerCase())) {
          return error('role_name_taken', 'A role with this name already exists.', 409);
        }
        found.name = name;
        if (input.description !== undefined) found.description = input.description.trim();
        if (input.permissionKeys !== undefined && !found.builtin) {
          found.permissionKeys = [...new Set(input.permissionKeys.filter((key) => mockPermissions.includes(key)))];
        }
        // Keep mirrored role names on users in sync.
        for (const user of mockAccessUsers) {
          for (const role of user.roles) {
            if (role.id === found.id) role.name = found.name;
            if (role.id === found.id) role.key = found.key;
          }
        }
        return json({ ...found, userCount: mockAccessUsers.filter((user) => user.roles.some((role) => role.id === found.id)).length });
      }
      if (method(init) === 'DELETE') {
        if (found.builtin) return error('builtin_role_protected', 'The built-in administrator role cannot be deleted.', 409);
        const inUse = mockAccessUsers.filter((user) => user.roles.some((role) => role.id === found.id)).length;
        if (inUse > 0) {
          const zh = typeof document !== 'undefined' && (document.documentElement.lang || '').toLowerCase().startsWith('zh');
          return error('role_in_use', zh ? `该角色仍分配给 ${inUse} 个用户，请先调整这些用户的角色。` : `Role is assigned to ${inUse} user(s).`, 409);
        }
        mockAccessRoles.splice(mockAccessRoles.indexOf(found), 1);
        return new Response(null, { status: 204 });
      }
    }
    if (url.pathname === '/api/v1/gateway-auth/service-tokens/entries' && method(init) === 'GET') {
      return json({ items: mockServiceTokenEntries });
    }
    if (url.pathname === '/api/v1/gateway-auth/service-tokens' && method(init) === 'GET') {
      return json({ items: publicServiceTokens() });
    }
    if (url.pathname === '/api/v1/gateway-auth/service-tokens' && method(init) === 'POST') {
      const input = await body<{ note?: string; domain?: string; longTerm?: boolean; expiresInSeconds?: number }>(init);
      const note = (input.note || '').trim();
      if (note.length > 200) return error('invalid_service_token_note', 'Service token note must be at most 200 characters', 422);
      const domain = (input.domain || '').trim().toLowerCase();
      if (!domain) return error('service_token_entry_required', 'Select a protected entrance', 422);
      if (!mockServiceTokenEntries.some((entry) => entry.domain === domain)) {
        return error('service_token_entry_invalid', 'The selected entrance is not protected by gateway authentication', 422);
      }
      let expiresAt: string | undefined;
      if (!input.longTerm) {
        const seconds = Number(input.expiresInSeconds || 0);
        if (!Number.isFinite(seconds) || seconds < 60 || seconds > 30 * 24 * 60 * 60) {
          return error('invalid_service_token_expiry', 'Service token expiry must be between 60 seconds and 30 days', 422);
        }
        expiresAt = new Date(Date.now() + seconds * 1000).toISOString();
      }
      const token = `smk_mock_${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
      const created: MockServiceToken = {
        id: `svc_mock_${Date.now().toString(36)}`,
        note,
        domain,
        tokenPrefix: token.slice(0, 12),
        username: 'admin',
        displayName: 'Administrator',
        status: 'active',
        longTerm: Boolean(input.longTerm),
        entryAvailable: true,
        ...(expiresAt ? { expiresAt } : {}),
        createdAt: new Date().toISOString(),
        token,
      };
      mockServiceTokens.unshift(created);
      return json(created, 201);
    }
    const serviceTokenMatch = url.pathname.match(/^\/api\/v1\/gateway-auth\/service-tokens\/([^/]+)$/);
    if (serviceTokenMatch && method(init) === 'DELETE') {
      const found = mockServiceTokens.find((item) => item.id === decodeURIComponent(serviceTokenMatch[1]));
      if (!found) return error('not_found', 'Service token was not found.', 404);
      if (!found.revokedAt) {
        found.revokedAt = new Date().toISOString();
        found.status = 'revoked';
      }
      return json({ revoked: true });
    }

    if (url.pathname === '/api/v1/access-credentials' && method(init) === 'GET') {
      return json({
        items: mockAccessCredentials.map(({ token: _token, ...rest }) => rest),
      });
    }
    if (url.pathname === '/api/v1/access-credentials' && method(init) === 'POST') {
      const input = await body<{ note?: string; expiresInSeconds?: number; scope?: 'readonly' | 'readwrite'; allowManagement?: boolean; allowSecrets?: boolean }>(init);
      const token = `pac_mock_token_${mockAccessCredentials.length + 1}`;
      const created = {
        id: `acr_${mockAccessCredentials.length + 1}`,
        note: (input.note || '').trim(),
        tokenPrefix: token.slice(0, 12),
        scope: input.scope || 'readonly',
        allowManagement: Boolean(input.allowManagement),
        allowSecrets: Boolean(input.allowSecrets),
        canRevealToken: true,
        status: 'active' as const,
        expiresAt: new Date(Date.now() + (input.expiresInSeconds || 900) * 1000).toISOString(),
        createdAt: new Date().toISOString(),
        token,
      };
      mockAccessCredentials.unshift(created);
      return json(created, 201);
    }
    const credentialReveal = url.pathname.match(/^\/api\/v1\/access-credentials\/([^/]+)\/token$/);
    if (credentialReveal && method(init) === 'GET') {
      const found = mockAccessCredentials.find((item) => item.id === credentialReveal[1]);
      if (!found || !found.token) return error('credential_token_unavailable', 'Credential token is not available for viewing', 409);
      return json({ token: found.token });
    }
    const credentialDelete = url.pathname.match(/^\/api\/v1\/access-credentials\/([^/]+)$/);
    if (credentialDelete && method(init) === 'DELETE') {
      mockAccessCredentials = mockAccessCredentials.filter((item) => item.id !== credentialDelete[1]);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/api/v1/backups/export/current' && method(init) === 'GET') return json(exportStatus());
    if (url.pathname === '/api/v1/backups/export/start' && method(init) === 'POST') return json(advanceExport(), 202);
    if (url.pathname === '/api/v1/backups/export/password' && method(init) === 'POST') return json(advanceExport(), 202);
    if (url.pathname === '/api/v1/backups/export/exit' && method(init) === 'POST') return json(exportStatus());
    const exportDownloadMatch = url.pathname.match(/^\/api\/v1\/backups\/export\/([^/]+)\/download$/);
    if (exportDownloadMatch && method(init) === 'GET') {
      if (!authorization(init)) return error('unauthorized', 'Maintenance token is required.', 401);
      return blobResponse('mock backup archive', `${decodeURIComponent(exportDownloadMatch[1])}.zip`);
    }
    // 维护恢复接口只接受 restore_running 模式签发的独立维护 token；无/错 token 为 401，
    // 面板侧恢复探测（不带 token）据此判断服务端已进入维护模式并跳转 /maintenance/restore。
    const restoreRoute = ['/api/v1/restore/status', '/api/v1/restore/password', '/api/v1/restore/retry', '/api/v1/restore/clear-pending'].includes(url.pathname);
    if (restoreRoute) {
      if (!mockMaintenanceAuthorized(authorization(init))) {
        return error('unauthorized', 'Authentication failed', 401);
      }
      try {
        if (url.pathname === '/api/v1/restore/status' && method(init) === 'GET') {
          return json(restoreStatus());
        }
        if (url.pathname === '/api/v1/restore/password' && method(init) === 'POST') {
          const input = await body<{ expectedRevision?: number; password?: string }>(init);
          return json(submitMockRestorePassword(input.expectedRevision, input.password ?? ''), 202);
        }
        if (url.pathname === '/api/v1/restore/retry' && method(init) === 'POST') {
          const input = await body<{ expectedRevision?: number }>(init);
          return json(retryMockRestore(input.expectedRevision), 202);
        }
        if (url.pathname === '/api/v1/restore/clear-pending' && method(init) === 'POST') {
          const input = await body<{ expectedRevision?: number }>(init);
          return json(clearMockRestorePending(input.expectedRevision));
        }
      } catch (err) {
        if (err instanceof MockBackupError) {
          // 409 冲突按真实维护应用返回“当前状态”而不是错误信封；前端据此重新加载状态。
          if (err.status === 409) return json(restoreStatus(), 409);
          return backupErrorResponse(err);
        }
        throw err;
      }
    }

    if (url.pathname === '/api/v1/debug/pprof' && method(init) === 'GET') return json(debugPprofStatus());
    if (url.pathname === '/api/v1/debug/pprof' && method(init) === 'PUT') {
      const input = await body<{ enabled?: boolean }>(init);
      return json(setDebugPprof(input.enabled === true));
    }
    if (url.pathname === '/api/v1/debug/runtime' && method(init) === 'GET') return json(debugRuntime());
    if (url.pathname === '/api/v1/debug/tasks' && method(init) === 'GET') return json(debugTasks());
    if (url.pathname === '/api/v1/debug/databases' && method(init) === 'GET') {
      try {
        return json(debugDatabases());
      } catch (err) {
        return error('debug_databases_failed', err instanceof Error ? err.message : 'Unable to collect database diagnostics.', 503);
      }
    }
    if (url.pathname === '/api/v1/debug/clear-runtime-data' && method(init) === 'GET') return json(debugClearRuntimeDataStatus());
    if (url.pathname === '/api/v1/debug/clear-runtime-data' && method(init) === 'POST') {
      const input = await body<Record<string, unknown>>(init);
      if (input.confirmation !== 'CLEAR RUNTIME DATA' || Object.keys(input).some(key => key !== 'confirmation')) return error('clear_runtime_data_confirmation_required', 'Confirm runtime data cleanup.', 422);
      return json(startDebugClearRuntimeData(), 202);
    }

    const packagesMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/packages\/(updates|refresh|upgrade-selected|upgrade-all)$/);
    if (packagesMatch) {
      const serverId = decodeURIComponent(packagesMatch[1]);
      const action = packagesMatch[2];
      try {
        if (action === 'updates' && method(init) === 'GET') {
          const state = mockPackages(serverId);
          return state ? json(state) : error('server_not_found', 'Server was not found.', 404);
        }
        if (action === 'refresh' && method(init) === 'POST') {
          const state = mockRefreshPackages(serverId);
          return state ? json(state, 202) : error('server_not_found', 'Server was not found.', 404);
        }
        if (action === 'upgrade-selected' && method(init) === 'POST') {
          const input = await body<{ packages?: string[] }>(init);
          const acceptedTask = mockUpgradePackages(serverId, input.packages ?? []);
          return acceptedTask ? json(acceptedTask, 202) : error('server_not_found', 'Server was not found.', 404);
        }
        if (action === 'upgrade-all' && method(init) === 'POST') {
          const acceptedTask = mockUpgradePackages(serverId);
          return acceptedTask ? json(acceptedTask, 202) : error('server_not_found', 'Server was not found.', 404);
        }
      } catch (err) {
        return error('server_unreachable', err instanceof Error ? err.message : 'Server is unreachable.', 502);
      }
    }

    const containerListMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/containers$/);
    if (containerListMatch && method(init) === 'GET') {
      try {
        const items = mockContainers(decodeURIComponent(containerListMatch[1]));
        return items ? json(snapshot(items)) : error('server_not_found', 'Server was not found.', 404);
      } catch (err) {
        return error('agent_required', err instanceof Error ? err.message : 'Agent is required.', 422);
      }
    }
    const containerLogsMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/containers\/([^/]+)\/logs$/);
    if (containerLogsMatch && method(init) === 'GET') {
      const logs = mockContainerLogs(decodeURIComponent(containerLogsMatch[1]), decodeURIComponent(containerLogsMatch[2]));
      return logs ? json(logs) : error('container_not_found', 'Container was not found.', 404);
    }
    const containerActionMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/containers\/([^/]+)\/(start|stop|restart)$/);
    if (containerActionMatch && method(init) === 'POST') {
      const result = mockContainerAction(decodeURIComponent(containerActionMatch[1]), decodeURIComponent(containerActionMatch[2]), containerActionMatch[3]);
      return result === 'ok' ? json({}) : error('container_not_found', 'Container was not found.', 404);
    }
    const containerDeleteMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/containers\/([^/]+)$/);
    if (containerDeleteMatch && method(init) === 'DELETE') {
      const result = mockDeleteContainer(decodeURIComponent(containerDeleteMatch[1]), decodeURIComponent(containerDeleteMatch[2]));
      return result === 'ok' ? json({}) : error('container_not_found', 'Container was not found.', 404);
    }

    const imageMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/images$/);
    if (imageMatch && method(init) === 'GET') {
      try {
        const images = mockImages(decodeURIComponent(imageMatch[1]));
        return images ? json({ ...images, stale: false, observedAt: images.observedAt ?? images.lastRefreshedAt ?? new Date().toISOString() }) : error('server_not_found', 'Server was not found.', 404);
      } catch (err) {
        return error('agent_incompatible', err instanceof Error ? err.message : 'Agent is not compatible.', 422);
      }
    }
    const imagePullMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/images\/pull$/);
    if (imagePullMatch && method(init) === 'POST') {
      const input = await body<{ reference: string }>(init);
      const result = mockPullImage(decodeURIComponent(imagePullMatch[1]), input.reference);
      return result ? json(result) : error('server_not_found', 'Server was not found.', 404);
    }
    const imageRefreshMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/images\/refresh$/);
    if (imageRefreshMatch && method(init) === 'POST') return json({ taskId: completedTask('image-refresh') }, 202);
    const imagePruneMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/images\/delete-unused$/);
    if (imagePruneMatch && method(init) === 'POST') {
      const result = mockPruneImages(decodeURIComponent(imagePruneMatch[1]));
      return result ? json(result) : error('server_not_found', 'Server was not found.', 404);
    }
    const imageDeleteMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/images\/([^/]+)$/);
    if (imageDeleteMatch && method(init) === 'DELETE') {
      const result = mockDeleteImage(decodeURIComponent(imageDeleteMatch[1]), decodeURIComponent(imageDeleteMatch[2]));
      if (result === 'in_use') return error('image_in_use', 'Image is in use.', 409);
      return result === 'ok' ? json({}) : error('image_not_found', 'Image was not found.', 404);
    }
    if (url.pathname === '/api/v1/images/upgrade-selected' && method(init) === 'POST') return json(accepted('application-image-upgrade-selected'), 202);
    if (url.pathname === '/api/v1/images/upgrade-all' && method(init) === 'POST') return json(accepted('application-image-upgrade-all'), 202);

    const networkMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/networks$/);
    if (networkMatch && method(init) === 'GET') {
      const items = mockNetworks(decodeURIComponent(networkMatch[1]));
      return items ? json(snapshot(items)) : error('server_not_found', 'Server was not found.', 404);
    }
    const networkRefreshMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/networks\/refresh$/);
    if (networkRefreshMatch && method(init) === 'POST') return json({ taskId: completedTask('network-refresh') }, 202);
    const volumeMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/volumes$/);
    if (volumeMatch && method(init) === 'GET') {
      const items = mockVolumes(decodeURIComponent(volumeMatch[1]));
      return items ? json(snapshot(items)) : error('server_not_found', 'Server was not found.', 404);
    }
    const volumeRefreshMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/volumes\/refresh$/);
    if (volumeRefreshMatch && method(init) === 'POST') return json({ taskId: completedTask('volume-refresh') }, 202);
    const volumePruneMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/volumes\/delete-unused$/);
    if (volumePruneMatch && method(init) === 'POST') {
      const result = mockPruneVolumes(decodeURIComponent(volumePruneMatch[1]));
      return result ? json(result) : error('server_not_found', 'Server was not found.', 404);
    }
    const volumeDeleteMatch = url.pathname.match(/^\/api\/v1\/servers\/([^/]+)\/volumes\/([^/]+)$/);
    if (volumeDeleteMatch && method(init) === 'DELETE') {
      const result = mockDeleteVolume(decodeURIComponent(volumeDeleteMatch[1]), decodeURIComponent(volumeDeleteMatch[2]));
      if (result === 'in_use') return error('volume_in_use', 'Volume is in use.', 409);
      return result === 'ok' ? json({}) : error('volume_not_found', 'Volume was not found.', 404);
    }

    return error('mock_route_not_found', `Mock route not found: ${url.pathname}`, 404, { path: url.pathname });
  };
  if (persist) {
    // 每次 API 响应后落盘快照：`window.location` 整页跳转时模块内存会重建，
    // 由 sessionStorage 中的快照模拟真实服务端状态继续存活（仅浏览器 Mock 模式）。
    window.fetch = async (input, init) => {
      const response = await mockFetch(input, init);
      persistMockState();
      return response;
    };
  } else {
    window.fetch = mockFetch;
  }
}

function parseListPage(url: URL) {
  const rawPage = Number(url.searchParams.get('page') || 1);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const rawPageSize = Number(url.searchParams.get('pageSize') || 50);
  const pageSize = Number.isFinite(rawPageSize) && rawPageSize >= 1 ? Math.min(200, Math.floor(rawPageSize)) : 50;
  const q = (url.searchParams.get('q') || '').trim().toLowerCase();
  return { page, pageSize, q };
}

function includesText(q: string, ...parts: Array<string | undefined | null>) {
  return parts.some((part) => typeof part === 'string' && part.toLowerCase().includes(q));
}

function listPage<T>(items: T[], url: URL, matches?: (item: T, q: string) => boolean) {
  const { page, pageSize, q } = parseListPage(url);
  const filtered = q && matches ? items.filter((item) => matches(item, q)) : [...items];
  const start = (page - 1) * pageSize;
  return {
    items: filtered.slice(start, start + pageSize),
    total: filtered.length,
    page,
    pageSize,
  };
}

function snapshot<T>(items: T[]) {
  return { items, observedAt: new Date().toISOString(), stale: false, refreshing: false };
}


function method(init?: RequestInit) {
  return (init?.method ?? 'GET').toUpperCase();
}

async function body<T>(init?: RequestInit): Promise<T> {
  if (!init?.body || typeof init.body !== 'string') return {} as T;
  return JSON.parse(init.body) as T;
}

async function formBody(init?: RequestInit): Promise<FormData> {
  if (!init?.body) return new FormData();
  if (init.body instanceof FormData) return init.body;
  if (typeof init.body === 'string') {
    const form = new FormData();
    const parsed = JSON.parse(init.body) as Record<string, unknown>;
    Object.entries(parsed).forEach(([key, value]) => {
      if (value !== undefined && value !== null) form.set(key, String(value));
    });
    return form;
  }
  return new FormData();
}

function textField(form: FormData, key: string) {
  const value = form.get(key);
  return typeof value === 'string' ? value : '';
}

function authorization(init?: RequestInit) {
  const headers = new Headers(init?.headers);
  return headers.get('Authorization') || headers.get('authorization') || '';
}
