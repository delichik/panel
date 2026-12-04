import type {
  EventCatalogItem,
  EventLevel,
  EventNotifyMinLevel,
  RestoreConfirmResponse,
  RestorePreflightResponse,
  RuntimeAgentUpdate,
  RuntimeAutoUpdateRunResponse,
  RuntimeAutoUpdateSettings,
  RuntimeAutoUpdateUpdate,
  RuntimeBrandingUpdate,
  RuntimeCertificatesUpdate,
  RuntimeEventsUpdate,
  RuntimeGeneralUpdate,
  RuntimeImageRegistryUpdate,
  RuntimeSecurityUpdate,
  RuntimeSettings,
  RuntimeWebDAVUpdate,
  ServerVariableDefinition,
} from '@/types/settings';
import { isImageRegistryScheme, normalizeImageRegistryEndpoint } from '@/utils/imageRegistry';

/** 镜像仓库 mock 校验失败：由 browser.ts 转换成契约错误码响应。 */
export class MockImageRegistryError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'MockImageRegistryError';
  }
}

/** 事件与通知 mock 校验失败：由 browser.ts 转换成契约错误码响应。 */
export class MockEventsSettingsError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'MockEventsSettingsError';
  }
}

/** WebDAV mock 校验失败：由 browser.ts 转换成契约错误码响应。 */
export class MockWebDAVSettingsError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'MockWebDAVSettingsError';
  }
}

export const mockEventCatalog: EventCatalogItem[] = [
  { key: 'server_agent_check', group: 'servers', defaultLevel: 'debug' },
  { key: 'server_info_collect', group: 'servers', defaultLevel: 'info' },
  { key: 'server_restart', group: 'servers', defaultLevel: 'info' },
  { key: 'server_agent_deploy', group: 'servers', defaultLevel: 'info' },
  { key: 'agent_certificate_reset', group: 'servers', defaultLevel: 'info' },
  { key: 'server_cleanup_delete', group: 'servers', defaultLevel: 'info' },
  { key: 'image_refresh', group: 'containers', defaultLevel: 'debug' },
  { key: 'image_unused_cleanup', group: 'containers', defaultLevel: 'debug' },
  { key: 'volume_refresh', group: 'containers', defaultLevel: 'info' },
  { key: 'network_refresh', group: 'containers', defaultLevel: 'info' },
  { key: 'application_image_upgrade_selected', group: 'containers', defaultLevel: 'info' },
  { key: 'application_image_upgrade_all', group: 'containers', defaultLevel: 'info' },
  { key: 'package_refresh', group: 'packages', defaultLevel: 'debug' },
  { key: 'package_upgrade_selected', group: 'packages', defaultLevel: 'info' },
  { key: 'package_upgrade_all', group: 'packages', defaultLevel: 'info' },
  { key: 'package_upgrade_security', group: 'packages', defaultLevel: 'info' },
  { key: 'application_deploy', group: 'applications', defaultLevel: 'info' },
  { key: 'application_stop', group: 'applications', defaultLevel: 'info' },
  { key: 'application_restart', group: 'applications', defaultLevel: 'info' },
  { key: 'application_refresh', group: 'applications', defaultLevel: 'info' },
  { key: 'application_image_check', group: 'applications', defaultLevel: 'info' },
  { key: 'application_image_update', group: 'applications', defaultLevel: 'info' },
  { key: 'application_planning', group: 'applications', defaultLevel: 'info' },
  { key: 'application_disabled', group: 'applications', defaultLevel: 'warn' },
  { key: 'application_execution_evidence', group: 'applications', defaultLevel: 'info' },
  { key: 'application_manual_verification', group: 'applications', defaultLevel: 'info' },
  { key: 'orchestrator_observation_rejected', group: 'applications', defaultLevel: 'warn' },
  { key: 'dns_proxy_records_sync', group: 'facilities', defaultLevel: 'info' },
  { key: 'storage_share_reconcile', group: 'facilities', defaultLevel: 'debug' },
  { key: 'facility_reverse_proxy_image_check', group: 'facilities', defaultLevel: 'info' },
  { key: 'facility_reverse_proxy_image_update', group: 'facilities', defaultLevel: 'info' },
  { key: 'certificate_issue', group: 'certificates', defaultLevel: 'info' },
  { key: 'certificate_reissue', group: 'certificates', defaultLevel: 'info' },
  { key: 'certificate_renew', group: 'certificates', defaultLevel: 'info' },
  { key: 'dns_records_refresh', group: 'certificates', defaultLevel: 'info' },
  { key: 'panel_tls_reconcile', group: 'certificates', defaultLevel: 'debug' },
  { key: 'key_asset_tls_reissue', group: 'certificates', defaultLevel: 'info' },
  { key: 'key_asset_ssh_regenerate', group: 'certificates', defaultLevel: 'info' },
  { key: 'key_asset_export', group: 'certificates', defaultLevel: 'info' },
  { key: 'key_asset_import', group: 'certificates', defaultLevel: 'info' },
  { key: 'auto_update_run', group: 'system', defaultLevel: 'info' },
  { key: 'backup_system_run', group: 'system', defaultLevel: 'info' },
  { key: 'backup_apps_run', group: 'system', defaultLevel: 'info' },
  { key: 'backup_scheduled_run', group: 'system', defaultLevel: 'info' },
];

export let mockRuntimeSettings: RuntimeSettings = {
  listenAddress: '0.0.0.0:8080',
  appDatabase: 'data/app.db',
  metricsDatabase: 'data/metrics.db',
  dataRoot: 'data',
  containerReportIntervalSeconds: 30,
  tokenExpiration: '1d',
  language: 'zh-CN',
  logLevel: 'info',
  remoteCommandTimeoutSeconds: 45,
  branding: { loginTitle: 'Seamark', loginSubtitle: 'Demo operations control plane' },
  certificates: { email: 'ops.com', dnsPropagationDelaySeconds: 30 },
  panel: { domain: 'localhost', tlsCertificateId: '' },
  agent: { downloadBaseUrl: '', downloadVerifyTls: false, transferTimeoutSeconds: 120 },
  autoUpdate: {
    appsEnabled: false,
    packagesEnabled: false,
    packagesMode: 'security',
    scheduleTime: '04:00',
    lastRunAt: '2026-08-01T04:00:00.000Z',
    lastAutoRunAt: '2026-08-01T04:00:00.000Z',
    lastRunStatus: 'completed',
    lastRunSummary: 'Mock coordinator completed: 1 application updated, 0 software packages upgraded.',
    lastRunTaskId: 'task-auto-update-1',
  },
  imageRegistry: { endpoint: '', scheme: 'https' },
  webdav: {
    enabled: false,
    endpoint: '/webdav/',
    username: 'webdav',
    passwordConfigured: false,
    mounts: [{ id: 'backups', path: '/webdav/backups/', readOnly: true, enabled: true }],
  },
  events: {
    notifyMinLevel: 'info',
    levelOverrides: {},
    catalog: mockEventCatalog,
  },
  reconcileTraceEnabled: false,
  jwtSecretConfigured: true,
};

export let mockServerVariables: ServerVariableDefinition[] = [
  { name: 'Public address', key: 'PUBLIC_ADDRESS', required: true },
  { name: 'Availability zone', key: 'AVAILABILITY_ZONE', required: false },
  { name: 'Region code', key: 'REGION_CODE', required: false },
  { name: 'Maintenance window', key: 'MAINTENANCE_WINDOW', required: false },
  { name: 'GPU class', key: 'GPU_CLASS', required: false },
  { name: 'Backup tier', key: 'BACKUP_TIER', required: false },
];

/**
 * 分区保存 mock：每个函数只合入本分区字段，返回完整 RuntimeSettings，
 * 与真实后端“当前内存快照 + 本分区字段”的语义一致。
 */
export function saveRuntimeGeneral(input: RuntimeGeneralUpdate) {
  if (input.logLevel === 'debug' && input.containerReportIntervalSeconds === 13) {
    throw new Error('Runtime settings changed on the server. Refresh and apply this section again.');
  }
  mockRuntimeSettings = { ...mockRuntimeSettings, ...input };
  return mockRuntimeSettings;
}

export function saveRuntimeSecurity(input: RuntimeSecurityUpdate) {
  mockRuntimeSettings = { ...mockRuntimeSettings, ...input };
  return mockRuntimeSettings;
}

export function saveRuntimeCertificates(input: RuntimeCertificatesUpdate) {
  mockRuntimeSettings = {
    ...mockRuntimeSettings,
    panel: { ...mockRuntimeSettings.panel, ...input.panel },
    certificates: { ...mockRuntimeSettings.certificates, ...input.certificates },
  };
  return mockRuntimeSettings;
}

export function saveRuntimeAgent(input: RuntimeAgentUpdate) {
  mockRuntimeSettings = { ...mockRuntimeSettings, agent: { ...mockRuntimeSettings.agent, ...input } };
  return mockRuntimeSettings;
}

export function saveRuntimeBranding(input: RuntimeBrandingUpdate) {
  mockRuntimeSettings = { ...mockRuntimeSettings, branding: { ...mockRuntimeSettings.branding, ...input } };
  return mockRuntimeSettings;
}

/** 自动更新分区：只合入四个可编辑字段，保留只读 lastRun 投影。 */
export function saveRuntimeAutoUpdate(input: RuntimeAutoUpdateUpdate): RuntimeSettings {
  const current: RuntimeAutoUpdateSettings = mockRuntimeSettings.autoUpdate ?? {
    appsEnabled: false,
    packagesEnabled: false,
    packagesMode: 'security',
    scheduleTime: '04:00',
  };
  mockRuntimeSettings = { ...mockRuntimeSettings, autoUpdate: { ...current, ...input } };
  return mockRuntimeSettings;
}

/**
 * 镜像仓库分区：指针语义，省略字段保留当前值，显式空串 endpoint 表示官方仓库。
 * endpoint 必须是裸 host[:port]，scheme 只能是 http/https；失败整笔不生效。
 */
export function saveRuntimeImageRegistry(input: RuntimeImageRegistryUpdate): RuntimeSettings {
  const current = mockRuntimeSettings.imageRegistry ?? { endpoint: '', scheme: 'https' };
  let endpoint = current.endpoint;
  let scheme = current.scheme;
  if (input.endpoint !== undefined) {
    const normalized = normalizeImageRegistryEndpoint(input.endpoint);
    if (normalized === null) {
      throw new MockImageRegistryError('invalid_image_registry_endpoint', 'Image registry endpoint must be a bare host or host:port with port 1-65535.');
    }
    endpoint = normalized;
  }
  if (input.scheme !== undefined) {
    if (!isImageRegistryScheme(input.scheme)) {
      throw new MockImageRegistryError('invalid_image_registry_scheme', 'Image registry scheme must be http or https.');
    }
    scheme = input.scheme;
  }
  mockRuntimeSettings = { ...mockRuntimeSettings, imageRegistry: { endpoint, scheme } };
  return mockRuntimeSettings;
}

const VALID_EVENT_LEVELS = new Set<string>(['debug', 'info', 'warn', 'error']);
const VALID_NOTIFY_MIN_LEVELS = new Set<string>(['debug', 'info', 'warn', 'error', 'off']);

/** 事件与通知分区：指针语义，省略保留现值，空 map 清空覆盖，与默认相同项自动裁剪。 */
export function saveRuntimeEvents(input: RuntimeEventsUpdate): RuntimeSettings {
  const current = mockRuntimeSettings.events ?? {
    notifyMinLevel: 'info' as EventNotifyMinLevel,
    levelOverrides: {} as Record<string, EventLevel>,
    catalog: mockEventCatalog,
  };
  let notifyMinLevel: EventNotifyMinLevel = current.notifyMinLevel;
  if (input.notifyMinLevel !== undefined) {
    const raw = String(input.notifyMinLevel).trim().toLowerCase();
    const normalized = raw === 'warning' ? 'warn' : raw;
    if (!VALID_NOTIFY_MIN_LEVELS.has(normalized)) {
      throw new MockEventsSettingsError('invalid_event_notify_min_level', 'Notification minimum level must be debug, info, warn, error, or off.');
    }
    notifyMinLevel = normalized as EventNotifyMinLevel;
  }
  let levelOverrides: Record<string, EventLevel> = { ...current.levelOverrides };
  if (input.levelOverrides !== undefined) {
    const catalogByKey = new Map(mockEventCatalog.map((item) => [item.key, item]));
    const cleaned: Record<string, EventLevel> = {};
    for (const [key, rawValue] of Object.entries(input.levelOverrides)) {
      const def = catalogByKey.get(key);
      if (!def) {
        throw new MockEventsSettingsError('invalid_event_type', `Unknown event type: ${key}`);
      }
      const trimmed = String(rawValue ?? '').trim().toLowerCase();
      if (!trimmed) continue;
      const normalized = trimmed === 'warning' ? 'warn' : trimmed;
      if (!VALID_EVENT_LEVELS.has(normalized)) {
        throw new MockEventsSettingsError('invalid_event_level', `Invalid event level: ${rawValue}`);
      }
      if (normalized !== def.defaultLevel) {
        cleaned[def.key] = normalized as EventLevel;
      }
    }
    levelOverrides = cleaned;
  }
  mockRuntimeSettings = {
    ...mockRuntimeSettings,
    events: {
      notifyMinLevel,
      levelOverrides,
      catalog: mockEventCatalog,
    },
  };
  return mockRuntimeSettings;
}

/** WebDAV 分区：指针语义，省略保留现值，启用前校验用户名与密码。 */
export function saveRuntimeWebDAV(input: RuntimeWebDAVUpdate): RuntimeSettings {
  const current = mockRuntimeSettings.webdav ?? {
    enabled: false,
    endpoint: '/webdav/',
    username: 'webdav',
    passwordConfigured: false,
    mounts: [{ id: 'backups', path: '/webdav/backups/', readOnly: true, enabled: true }],
  };
  let enabled = current.enabled;
  let username = current.username;
  let passwordConfigured = current.passwordConfigured;
  const mounts = current.mounts.map((m) => ({ ...m }));

  if (input.enabled !== undefined) enabled = Boolean(input.enabled);
  if (input.username !== undefined) username = input.username.trim();
  if (input.password !== undefined && input.password.trim() !== '') {
    if (input.password.length < 8) {
      throw new MockWebDAVSettingsError('invalid_webdav_password', 'WebDAV password must be at least 8 characters');
    }
    passwordConfigured = true;
  }
  if (input.mounts !== undefined) {
    for (const upd of input.mounts) {
      const target = mounts.find((m) => m.id === upd.id);
      if (!target) {
        throw new MockWebDAVSettingsError('invalid_webdav_mount', 'Unknown WebDAV mount source');
      }
      target.enabled = Boolean(upd.enabled);
    }
  }
  if (enabled) {
    if (!username) {
      throw new MockWebDAVSettingsError('invalid_webdav_username', 'WebDAV username is required when WebDAV is enabled');
    }
    if (!passwordConfigured) {
      throw new MockWebDAVSettingsError('webdav_password_required', 'WebDAV password must be configured before enabling WebDAV');
    }
  }

  mockRuntimeSettings = {
    ...mockRuntimeSettings,
    webdav: {
      enabled,
      endpoint: current.endpoint || '/webdav/',
      username,
      passwordConfigured,
      mounts,
    },
  };
  return mockRuntimeSettings;
}

/**
 * POST /settings/runtime/auto-update/run：已有 running 任务时幂等返回其 taskId，
 * 否则标记 running 并返回新的 taskId（真实任务由协调器异步结束）。
 */
export function runRuntimeAutoUpdate(): RuntimeAutoUpdateRunResponse {
  const current: RuntimeAutoUpdateSettings = mockRuntimeSettings.autoUpdate ?? {
    appsEnabled: false,
    packagesEnabled: false,
    packagesMode: 'security',
    scheduleTime: '04:00',
  };
  if (current.lastRunStatus === 'running' && current.lastRunTaskId) {
    return { taskId: current.lastRunTaskId };
  }
  const taskId = `task-auto-update-manual-${Date.now()}`;
  mockRuntimeSettings = {
    ...mockRuntimeSettings,
    autoUpdate: {
      ...current,
      lastRunAt: new Date().toISOString(),
      lastRunStatus: 'running',
      lastRunSummary: '',
      lastRunTaskId: taskId,
    },
  };
  return { taskId };
}

/**
 * Mock 没有真实协调器：手动运行启动约 8 秒后写回完成状态与摘要，
 * 让本地 Mock 模式也能验证“运行中 → 完成 → 显示摘要”的刷新链路。
 */
const mockAutoUpdateRunDurationMs = 8000;

export function settleMockRuntimeAutoUpdate(now = Date.now()) {
  const current = mockRuntimeSettings.autoUpdate;
  if (!current || current.lastRunStatus !== 'running') return mockRuntimeSettings;
  const startedAt = current.lastRunAt ? Date.parse(current.lastRunAt) : Number.NaN;
  if (Number.isNaN(startedAt) || now - startedAt < mockAutoUpdateRunDurationMs) return mockRuntimeSettings;
  mockRuntimeSettings = {
    ...mockRuntimeSettings,
    autoUpdate: {
      ...current,
      lastRunStatus: 'completed',
      lastRunSummary: 'Mock coordinator completed: checked 2 applications and upgraded 1 software package.',
    },
  };
  return mockRuntimeSettings;
}

export function saveServerVariables(definitions: ServerVariableDefinition[]) {
  const keys = new Set<string>();
  for (const definition of definitions) {
    if (keys.has(definition.key)) throw new Error('Server variable keys must be unique.');
    keys.add(definition.key);
  }
  mockServerVariables = definitions;
  return mockServerVariables;
}

export function startExport() {
  return { exportId: `export-${Date.now()}`, restartSupported: true };
}

export function restorePreflight(): RestorePreflightResponse {
  return {
    encrypted: true,
    passwordRequired: true,
    manifest: { formatVersion: 1, panelVersion: 'alpha', createdAt: '2026-08-01T07:40:00.000Z', encrypted: true, includes: ['app', 'logs', 'metrics'], files: [{ path: 'app.db', size: 42000, sha256: 'abc123' }] },
  };
}

export function confirmRestore(): RestoreConfirmResponse {
  return { pending: true, restartSupported: true };
}
