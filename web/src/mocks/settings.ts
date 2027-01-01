import type {
  EventCatalogItem,
  EventLevel,
  EventNotifyMinLevel,
  RuntimeAgentUpdate,
  RuntimeAutoUpdateRunResponse,
  RuntimeAutoUpdateSettings,
  RuntimeAutoUpdateUpdate,
  RuntimeBackupSettings,
  RuntimeBackupUpdate,
  RuntimeBrandingUpdate,
  RuntimeCertificatesUpdate,
  RuntimeEventsUpdate,
  RuntimeGeneralUpdate,
  RuntimeSecurityUpdate,
  RuntimeSettings,
  RuntimeWebDAVUpdate,
  ServerVariableDefinition,
} from '@/types/settings';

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

/** 备份设置 mock 校验失败：由 browser.ts 转换成契约错误码响应。 */
export class MockBackupSettingsError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'MockBackupSettingsError';
  }
}

export const mockEventCatalog: EventCatalogItem[] = [
  { key: 'server_agent_check', group: 'servers', defaultLevel: 'debug' },
  { key: 'server_info_collect', group: 'servers', defaultLevel: 'debug' },
  { key: 'server_restart', group: 'servers', defaultLevel: 'warn' },
  { key: 'server_agent_deploy', group: 'servers', defaultLevel: 'info' },
  { key: 'agent_certificate_reset', group: 'servers', defaultLevel: 'debug' },
  { key: 'server_cleanup_delete', group: 'servers', defaultLevel: 'warn' },
  { key: 'image_refresh', group: 'containers', defaultLevel: 'debug' },
  { key: 'image_unused_cleanup', group: 'containers', defaultLevel: 'debug' },
  { key: 'volume_refresh', group: 'containers', defaultLevel: 'debug' },
  { key: 'network_refresh', group: 'containers', defaultLevel: 'debug' },
  { key: 'application_image_upgrade', group: 'containers', defaultLevel: 'warn' },
  { key: 'package_refresh', group: 'packages', defaultLevel: 'debug' },
  { key: 'package_upgrade', group: 'packages', defaultLevel: 'warn' },
  { key: 'application_deploy', group: 'applications', defaultLevel: 'info' },
  { key: 'application_image_check', group: 'applications', defaultLevel: 'debug' },
  { key: 'application_planning', group: 'applications', defaultLevel: 'info' },
  { key: 'application_disabled', group: 'applications', defaultLevel: 'error' },
  { key: 'application_execution_evidence', group: 'applications', defaultLevel: 'debug' },
  { key: 'application_manual_verification', group: 'applications', defaultLevel: 'debug' },
  { key: 'orchestrator_observation_rejected', group: 'applications', defaultLevel: 'error' },
  { key: 'dns_proxy_records_sync', group: 'facilities', defaultLevel: 'info' },
  { key: 'storage_share_reconcile', group: 'facilities', defaultLevel: 'debug' },
  { key: 'facility_reverse_proxy_image_check', group: 'facilities', defaultLevel: 'debug' },
  { key: 'facility_reverse_proxy_image_update', group: 'facilities', defaultLevel: 'info' },
  { key: 'certificate_issue', group: 'certificates', defaultLevel: 'info' },
  { key: 'dns_records_refresh', group: 'certificates', defaultLevel: 'debug' },
  { key: 'panel_tls_reconcile', group: 'certificates', defaultLevel: 'debug' },
  { key: 'key_asset_tls_reissue', group: 'certificates', defaultLevel: 'info' },
  { key: 'key_asset_ssh_regenerate', group: 'certificates', defaultLevel: 'info' },
  { key: 'key_asset_export', group: 'certificates', defaultLevel: 'warn' },
  { key: 'key_asset_import', group: 'certificates', defaultLevel: 'warn' },
  { key: 'auto_update_run', group: 'system', defaultLevel: 'debug' },
  { key: 'backup_run', group: 'system', defaultLevel: 'warn' },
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
  certificates: { email: 'ops@example.com', dnsPropagationDelaySeconds: 30 },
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
  backup: {
    systemEnabled: false,
    appsEnabled: false,
    scheduleTime: '03:00',
    retentionCount: 7,
    includeMetrics: false,
    includeLogs: false,
    passwordConfigured: false,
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

export function defaultMockBackupSettings(): RuntimeBackupSettings {
  return {
    systemEnabled: false,
    appsEnabled: false,
    scheduleTime: '03:00',
    retentionCount: 7,
    includeMetrics: false,
    includeLogs: false,
    passwordConfigured: false,
  };
}

let mockBackupPassword = '';

export function getMockBackupPassword() {
  return mockBackupPassword;
}

export function getMockBackupPasswordInfo() {
  return { configured: mockBackupPassword !== '', password: mockBackupPassword };
}

/**
 * 备份分区：指针语义，省略字段保留现值；密码非空时校验长度并更新统一加密密码。
 * 与真实后端一致，开启定时备份不要求先配置密码，只有实际执行备份才校验密码。
 */
export function saveRuntimeBackup(input: RuntimeBackupUpdate): RuntimeSettings {
  const current = mockRuntimeSettings.backup ?? defaultMockBackupSettings();
  const next: RuntimeBackupSettings = { ...current };
  let nextPassword = mockBackupPassword;
  if (input.systemEnabled !== undefined) next.systemEnabled = Boolean(input.systemEnabled);
  if (input.appsEnabled !== undefined) next.appsEnabled = Boolean(input.appsEnabled);
  if (input.scheduleTime !== undefined) {
    const trimmed = String(input.scheduleTime).trim();
    if (trimmed !== '') next.scheduleTime = trimmed;
  }
  if (input.retentionCount !== undefined) next.retentionCount = Number(input.retentionCount);
  if (input.includeMetrics !== undefined) next.includeMetrics = Boolean(input.includeMetrics);
  if (input.includeLogs !== undefined) next.includeLogs = Boolean(input.includeLogs);
  if (input.password !== undefined) {
    const password = String(input.password);
    if (password.trim() !== '') {
      if (password.length < 6) {
        throw new MockBackupSettingsError('invalid_backup_password', 'Backup encryption password must be at least 6 characters');
      }
      nextPassword = password;
    }
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(next.scheduleTime.trim())) {
    throw new MockBackupSettingsError('invalid_backup_schedule_time', 'Backup schedule time must use HH:MM (00:00-23:59)');
  }
  if (!Number.isInteger(next.retentionCount) || next.retentionCount < 1 || next.retentionCount > 365) {
    throw new MockBackupSettingsError('invalid_backup_retention_count', 'Backup retention count must be between 1 and 365');
  }
  mockBackupPassword = nextPassword;
  mockRuntimeSettings = {
    ...mockRuntimeSettings,
    backup: { ...next, passwordConfigured: mockBackupPassword !== '' },
  };
  return mockRuntimeSettings;
}

/** 备份任务完成后的运行态投影（仅 Mock 内存态，不参与任何持久化）。 */
export function recordMockBackupRun(taskId: string, at: Date, summary: string) {
  const current = mockRuntimeSettings.backup ?? defaultMockBackupSettings();
  mockRuntimeSettings = {
    ...mockRuntimeSettings,
    backup: {
      ...current,
      lastRunAt: at.toISOString(),
      lastRunStatus: 'completed',
      lastRunTaskId: taskId,
      lastRunSummary: summary,
    },
  };
  return mockRuntimeSettings.backup;
}

/** 恢复 Mock 初始态：清空备份密码与备份分区，保留其他运行时分区。 */
export function resetMockBackupSettings() {
  mockBackupPassword = '';
  mockRuntimeSettings = { ...mockRuntimeSettings, backup: defaultMockBackupSettings() };
}

/** 备份 Mock 的状态快照（仅浏览器 Mock 模式用于模拟服务端跨页面存活，不参与真实持久化）。 */
export interface MockBackupSettingsSnapshot {
  password: string;
  backup: RuntimeBackupSettings;
}

export function getMockBackupSettingsSnapshot(): MockBackupSettingsSnapshot {
  return {
    password: mockBackupPassword,
    backup: { ...(mockRuntimeSettings.backup ?? defaultMockBackupSettings()) },
  };
}

/** 从快照恢复备份密码与备份分区；数据非法时返回 false 交由调用方回退到初始态。 */
export function restoreMockBackupSettingsSnapshot(input: unknown): boolean {
  if (!input || typeof input !== 'object') return false;
  const raw = input as { password?: unknown; backup?: unknown };
  if (!raw.backup || typeof raw.backup !== 'object') return false;
  const patch = raw.backup as Partial<RuntimeBackupSettings>;
  mockBackupPassword = typeof raw.password === 'string' ? raw.password : '';
  mockRuntimeSettings = {
    ...mockRuntimeSettings,
    backup: {
      ...defaultMockBackupSettings(),
      ...patch,
      passwordConfigured: mockBackupPassword !== '',
    },
  };
  return true;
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
