import type {
  BackupListResponse,
  BackupManifest,
  BackupRecordItem,
  BackupRunResponse,
  RestorePreflightResponse,
} from '@/types/settings';
import { mockApplications } from './applications';
import { getMockBackupPassword, mockRuntimeSettings, recordMockBackupRun } from './settings';

/**
 * Mock 备份/恢复契约失败：由 browser.ts 转成 `{ error: { code, message } }` 响应。
 * status 对齐真实后端（422 校验、404 不存在、400 归档/密码错误）。
 */
export class MockBackupError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
    readonly headers?: Record<string, string>,
  ) {
    super(message);
    this.name = 'MockBackupError';
  }
}

export interface MockRestoreInput {
  file?: File | null;
  uploadId?: string;
  password?: string;
  confirmOverwrite?: boolean;
}

export interface MockStagedRestoreResult {
  pendingManifest: BackupManifest;
  simulateFailure: boolean;
}

export type MockRestoreRecordResult =
  | { restored: true; kind: 'application' }
  | { pendingManifest: BackupManifest };

interface MockStagedUpload {
  uploadId: string;
  filename: string;
  size: number;
  uploadedAt: number;
  simulateFailure: boolean;
}

const MOCK_PANEL_VERSION = '0.2.0-dev';
const mockServerNames: Record<string, string> = {
  'srv-edge-sgp': 'edge-sgp-01',
  'srv-api-hkg': 'api-hkg-01',
  'srv-api-hkg-02': 'api-hkg-02-canary',
  'srv-observability-ams': 'observability-ams',
  'srv-media-syd': 'media-syd-transcode',
  'srv-gpu-nrt': 'gpu-nrt-render',
  'srv-batch-iad': 'batch-iad-nightly',
  'srv-db-fra': 'db-fra-primary',
  'srv-backup-fra': 'backup-fra-vault',
};

let records: BackupRecordItem[] = [];
let stagedUploads = new Map<string, MockStagedUpload>();
let uploadSeq = 0;
let recordSeq = 0;

function mockSha(seed: string) {
  return Array.from({ length: 64 }, (_, index) => '0123456789abcdef'[(seed.charCodeAt(index % seed.length) + index * 7) % 16]).join('');
}

function compactStamp(at: Date) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${at.getUTCFullYear()}${pad(at.getUTCMonth() + 1)}${pad(at.getUTCDate())}-${pad(at.getUTCHours())}${pad(at.getUTCMinutes())}${pad(at.getUTCSeconds())}`;
}

/** 预置记录：覆盖 system/application、manual/scheduled，便于列表与筛选直接可见。 */
function seedRecords(): BackupRecordItem[] {
  const systemFiles = 3;
  const appFiles = 2;
  return [
    {
      id: 'bk-system-20260801-030000',
      kind: 'system',
      filename: 'system-20260801-030000-a1b2c3d4.panel-backup',
      relativePath: 'system/system-20260801-030000-a1b2c3d4.panel-backup',
      sizeBytes: 18874368,
      sha256: mockSha('system-20260801-0300'),
      panelVersion: MOCK_PANEL_VERSION,
      formatVersion: 2,
      encrypted: true,
      includes: ['dataRoot', 'appDatabase', 'logDatabase'],
      fileCount: systemFiles,
      trigger: 'scheduled',
      createdAt: '2026-08-01T03:00:00.000Z',
    },
    {
      id: 'bk-system-20260731-142500',
      kind: 'system',
      filename: 'system-20260731-142500-5e6f7a8b.panel-backup',
      relativePath: 'system/system-20260731-142500-5e6f7a8b.panel-backup',
      sizeBytes: 16777216,
      sha256: mockSha('system-20260731-1425'),
      panelVersion: MOCK_PANEL_VERSION,
      formatVersion: 2,
      encrypted: true,
      includes: ['dataRoot', 'appDatabase'],
      fileCount: 2,
      trigger: 'manual',
      createdAt: '2026-07-31T14:25:00.000Z',
    },
    {
      id: 'bk-app-app-internal-docs-20260801-023000',
      kind: 'application',
      applicationId: 'app-internal-docs',
      applicationName: 'internal-docs',
      serverId: 'srv-observability-ams',
      serverName: 'observability-ams',
      filename: 'internal-docs-20260801-023000-9f8e7d6c.app-backup',
      relativePath: 'apps/internal-docs-6f5e4d3c/internal-docs-20260801-023000-9f8e7d6c.app-backup',
      sizeBytes: 2457600,
      sha256: mockSha('app-internal-docs-20260801'),
      panelVersion: MOCK_PANEL_VERSION,
      formatVersion: 2,
      encrypted: true,
      includes: ['applicationPersistent'],
      fileCount: appFiles,
      trigger: 'scheduled',
      createdAt: '2026-08-01T02:30:00.000Z',
    },
    {
      id: 'bk-app-app-storefront-20260731-180000',
      kind: 'application',
      applicationId: 'app-storefront',
      applicationName: 'storefront',
      serverId: 'srv-edge-sgp',
      serverName: 'edge-sgp-01',
      filename: 'storefront-20260731-180000-2c3d4e5f.app-backup',
      relativePath: 'apps/storefront-1a2b3c4d/storefront-20260731-180000-2c3d4e5f.app-backup',
      sizeBytes: 3670016,
      sha256: mockSha('app-storefront-20260731'),
      panelVersion: MOCK_PANEL_VERSION,
      formatVersion: 2,
      encrypted: true,
      includes: ['applicationPersistent'],
      fileCount: appFiles,
      trigger: 'manual',
      createdAt: '2026-07-31T18:00:00.000Z',
    },
  ];
}

function cloneRecord(record: BackupRecordItem): BackupRecordItem {
  return { ...record, includes: [...record.includes] };
}

function systemManifestFiles(record: Pick<BackupRecordItem, 'sha256'>) {
  return [
    { path: 'app.db', size: 42000, sha256: record.sha256.slice(0, 32) },
    { path: 'logs.db', size: 12000, sha256: record.sha256.slice(16, 48) },
    { path: 'metrics.db', size: 18000, sha256: record.sha256.slice(32, 64) },
  ];
}

function manifestFromRecord(record: BackupRecordItem): BackupManifest {
  return {
    formatVersion: record.formatVersion,
    kind: record.kind,
    panelVersion: record.panelVersion,
    createdAt: record.createdAt,
    encrypted: record.encrypted,
    includes: [...record.includes],
    files:
      record.kind === 'application'
        ? [{ path: 'persistent/data.tar', size: 64000, sha256: record.sha256.slice(0, 32) }]
        : systemManifestFiles(record),
    ...(record.applicationId ? { applicationId: record.applicationId } : {}),
    ...(record.applicationName ? { applicationName: record.applicationName } : {}),
    ...(record.serverId ? { serverId: record.serverId } : {}),
  };
}

function manifestFromUpload(staged: MockStagedUpload): BackupManifest {
  return {
    formatVersion: 2,
    kind: 'system',
    panelVersion: MOCK_PANEL_VERSION,
    createdAt: new Date(staged.uploadedAt).toISOString(),
    encrypted: true,
    includes: ['dataRoot', 'appDatabase', 'logDatabase'],
    files: systemManifestFiles({ sha256: mockSha(staged.uploadId) }),
  };
}

/** 重置全部备份记录、暂存上传与序号；供 installMockApi 在每个测试/应用启动时调用。 */
export function resetMockBackups() {
  records = seedRecords();
  stagedUploads = new Map();
  uploadSeq = 0;
  recordSeq = 0;
}

/** 备份记录快照（仅浏览器 Mock 模式用于模拟服务端跨页面存活）。 */
export interface MockBackupsSnapshot {
  records: BackupRecordItem[];
  recordSeq: number;
}

export function getMockBackupsSnapshot(): MockBackupsSnapshot {
  return { records: records.map(cloneRecord), recordSeq };
}

/** 从快照恢复备份记录与序号；结构非法时返回 false。 */
export function restoreMockBackupsSnapshot(input: unknown): boolean {
  if (!input || typeof input !== 'object') return false;
  const raw = input as { records?: unknown; recordSeq?: unknown };
  if (!Array.isArray(raw.records)) return false;
  const restored = raw.records.filter(
    (item): item is BackupRecordItem =>
      Boolean(item) && typeof item === 'object' && typeof (item as BackupRecordItem).id === 'string' && typeof (item as BackupRecordItem).filename === 'string',
  );
  if (restored.length !== raw.records.length) return false;
  records = restored.map(cloneRecord);
  recordSeq = typeof raw.recordSeq === 'number' && Number.isFinite(raw.recordSeq) && raw.recordSeq >= 0 ? raw.recordSeq : 0;
  stagedUploads = new Map();
  uploadSeq = 0;
  return true;
}

export function listMockBackups(params?: { kind?: string | null; applicationId?: string | null }): BackupListResponse {
  const kind = (params?.kind ?? '').trim();
  const applicationId = (params?.applicationId ?? '').trim();
  const items = records
    .filter((item) => (kind ? item.kind === kind : true))
    .filter((item) => (applicationId ? item.applicationId === applicationId : true))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .map(cloneRecord);
  return { items, totalBytes: items.reduce((sum, item) => sum + item.sizeBytes, 0) };
}

export function getMockBackupRecord(id: string): BackupRecordItem | undefined {
  const found = records.find((item) => item.id === id);
  return found ? cloneRecord(found) : undefined;
}

export function deleteMockBackup(id: string) {
  const index = records.findIndex((item) => item.id === id);
  if (index < 0) throw new MockBackupError('backup_not_found', 'Backup record not found', 404);
  records.splice(index, 1);
}

function requireBackupPassword() {
  if (getMockBackupPassword() === '') {
    throw new MockBackupError('backup_password_required', 'Configure a backup encryption password before running backups', 422);
  }
}

function createSystemRecord(at: Date): BackupRecordItem {
  const stamp = compactStamp(at);
  const seed = `system-${stamp}-${recordSeq}`;
  const shortId = mockSha(seed).slice(0, 8);
  const backupConfig = mockRuntimeSettings.backup;
  const includes = [
    'dataRoot',
    'appDatabase',
    ...(backupConfig?.includeLogs ? ['logDatabase'] : []),
    ...(backupConfig?.includeMetrics ? ['metricsDatabase'] : []),
  ];
  const filename = `system-${stamp}-${shortId}.panel-backup`;
  const record: BackupRecordItem = {
    id: `bk-system-${stamp}-${shortId}-${++recordSeq}`,
    kind: 'system',
    filename,
    relativePath: `system/${filename}`,
    sizeBytes: 18_874_368 + recordSeq * 1024,
    sha256: mockSha(seed),
    panelVersion: MOCK_PANEL_VERSION,
    formatVersion: 2,
    encrypted: true,
    includes,
    fileCount: includes.length,
    trigger: 'manual',
    createdAt: at.toISOString(),
  };
  records.unshift(record);
  return record;
}

function createApplicationRecords(at: Date, applicationId?: string): BackupRecordItem[] {
  const appId = (applicationId ?? '').trim();
  if (appId !== '') {
    const app = mockApplications.find((item) => item.id === appId);
    if (!app) throw new MockBackupError('application_not_found', 'Application was not found.', 404);
    if (!app.persistentPath || app.persistentPath.trim() === '') {
      throw new MockBackupError('application_no_persistent_data', 'Application does not have a persistent data mount', 422);
    }
  }
  const targets = mockApplications.filter(
    (app) => (appId === '' || app.id === appId) && Boolean(app.persistentPath && app.persistentPath.trim() !== ''),
  );
  const stamp = compactStamp(at);
  const created: BackupRecordItem[] = [];
  for (const app of targets) {
    const servers = app.persistentServers?.length ? app.persistentServers : app.deploymentServers;
    const serverId = servers[0] ?? '';
    if (!serverId) continue;
    const serverName = mockServerNames[serverId] ?? serverId;
    const slug = app.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'application';
    const shortId = mockSha(`${app.id}-${stamp}-${recordSeq}`).slice(0, 8);
    const folderHash = mockSha(app.id).slice(0, 8);
    const filename = `${slug}-${stamp}-${shortId}.app-backup`;
    const record: BackupRecordItem = {
      id: `bk-app-${app.id}-${stamp}-${shortId}-${++recordSeq}`,
      kind: 'application',
      applicationId: app.id,
      applicationName: app.name,
      serverId,
      serverName,
      filename,
      relativePath: `apps/${slug}-${folderHash}/${filename}`,
      sizeBytes: 2_457_600 + recordSeq * 4096,
      sha256: mockSha(`${app.id}-${stamp}-${recordSeq}`),
      panelVersion: MOCK_PANEL_VERSION,
      formatVersion: 2,
      encrypted: true,
      includes: ['applicationPersistent'],
      fileCount: 2,
      trigger: 'manual',
      createdAt: at.toISOString(),
    };
    records.unshift(record);
    created.push(record);
  }
  return created;
}

/** POST /backups/system/run：校验已配置密码后生成一条系统备份记录。 */
export function runMockSystemBackup(): BackupRunResponse {
  requireBackupPassword();
  const at = new Date();
  const taskId = `task-backup-system-${Date.now()}`;
  const record = createSystemRecord(at);
  recordMockBackupRun(taskId, at, `Mock system backup completed: ${record.filename} (${record.sizeBytes} bytes).`);
  return { taskId };
}

/**
 * POST /backups/applications/run：无 applicationId 时备份全部有持久化目录的应用，
 * 并要求运行时设置已开启 `appsEnabled`（与真实后端一致）；指定 id 时允许单应用备份。
 */
export function runMockApplicationsBackup(applicationId?: string): BackupRunResponse {
  requireBackupPassword();
  const appId = (applicationId ?? '').trim();
  if (appId === '' && !mockRuntimeSettings.backup?.appsEnabled) {
    throw new MockBackupError('backup_apps_disabled', 'Application data backup is disabled in settings', 422);
  }
  const at = new Date();
  const taskId = `task-backup-apps-${Date.now()}`;
  const created = createApplicationRecords(at, appId === '' ? undefined : appId);
  recordMockBackupRun(
    taskId,
    at,
    `Mock application backup completed: ${created.length} application${created.length === 1 ? '' : 's'} backed up.`,
  );
  return { taskId };
}

/**
 * 密码校验：归档本身加密，密码必须等于当前统一的备份密码。
 * - 记录恢复（`fallbackToConfigured=true`）留空时回退到已配置密码（与真实后端 SavePendingRestoreFromRecord 一致）。
 * - 上传 preflight/confirm 必须显式提供密码；空密码 → required，不自动回退。
 */
function validateArchivePassword(password: string | undefined, fallbackToConfigured: boolean) {
  const configured = getMockBackupPassword();
  let candidate = (password ?? '').trim();
  if (candidate === '' && fallbackToConfigured && configured !== '') candidate = configured;
  if (candidate === '') throw new MockBackupError('restore_password_required', 'Backup password is required', 400);
  if (configured === '' || candidate !== configured) {
    throw new MockBackupError('restore_password_invalid', 'Backup password is invalid', 400);
  }
}

function stageUpload(file: File): MockStagedUpload {
  const staged: MockStagedUpload = {
    uploadId: `upload-${++uploadSeq}-${Date.now().toString(36)}`,
    filename: file.name || 'backup.panel-backup',
    size: file.size,
    uploadedAt: Date.now(),
    simulateFailure: /restore-fail/i.test(file.name || ''),
  };
  stagedUploads.set(staged.uploadId, staged);
  return staged;
}

function resolveStagedUpload(input: MockRestoreInput): MockStagedUpload {
  const uploadId = (input.uploadId ?? '').trim();
  if (uploadId !== '') {
    if (uploadId.length > 64 || uploadId.includes('/') || uploadId.includes('\\') || uploadId.includes('..')) {
      throw new MockBackupError('restore_upload_invalid', 'Uploaded backup reference is invalid or expired', 400);
    }
    const found = stagedUploads.get(uploadId);
    if (!found) throw new MockBackupError('restore_upload_expired', 'Uploaded backup has expired; please upload again', 400);
    return found;
  }
  if (!input.file) throw new MockBackupError('restore_archive_required', 'Backup archive is required', 400);
  return stageUpload(input.file);
}

/**
 * POST /backups/restore/preflight：multipart 首次上传或 JSON/带 uploadId 的密码重试。
 * 密码错误时保留暂存上传并通过 `X-Restore-Upload-Id` 响应头返回引用。
 */
export function preflightMockRestore(input: MockRestoreInput): RestorePreflightResponse {
  const staged = resolveStagedUpload(input);
  try {
    validateArchivePassword(input.password, false);
  } catch (err) {
    if (err instanceof MockBackupError) {
      throw new MockBackupError(err.code, err.message, err.status, { 'X-Restore-Upload-Id': staged.uploadId });
    }
    throw err;
  }
  return {
    manifest: manifestFromUpload(staged),
    encrypted: true,
    passwordRequired: false,
    uploadId: staged.uploadId,
  };
}

/** POST /backups/restore/confirm（JSON uploadId 或 multipart file）：校验确认与密码后生成待恢复。 */
export function confirmMockRestore(input: MockRestoreInput): MockStagedRestoreResult {
  if (!input.confirmOverwrite) {
    throw new MockBackupError('restore_confirmation_required', 'Restore overwrite confirmation is required', 400);
  }
  const staged = resolveStagedUpload(input);
  validateArchivePassword(input.password, false);
  stagedUploads.delete(staged.uploadId);
  return { pendingManifest: manifestFromUpload(staged), simulateFailure: staged.simulateFailure };
}

/** POST /backups/{id}/restore：应用记录直接恢复；系统记录返回待恢复 manifest 交由维护模式处理。 */
export function restoreMockBackupRecord(id: string, input: { confirmOverwrite?: boolean; password?: string }): MockRestoreRecordResult {
  if (!input.confirmOverwrite) {
    throw new MockBackupError('restore_confirmation_required', 'Restore overwrite confirmation is required', 400);
  }
  const record = records.find((item) => item.id === id);
  if (!record) throw new MockBackupError('backup_not_found', 'Backup record not found', 404);
  validateArchivePassword(input.password, true);
  if (record.kind === 'application') return { restored: true, kind: 'application' };
  return { pendingManifest: manifestFromRecord(record) };
}
