import type { BackupManifest } from '@/types/settings';
import type { MaintenanceCapabilities, MaintenanceSession, MaintenanceStatus } from '@/types/maintenance';
import { MockBackupError } from './backups';
import { getMockBackupPassword } from './settings';

let exportPhase = 0;

export const maintenanceSession: MaintenanceSession = {
  token: 'panel_maintenance_export_mock_token',
  username: 'admin',
  expiresAt: '2026-07-21T10:00:00.000Z',
};

/** 维护模式独立 token：与普通面板 `panel_mock_admin_token` 完全隔离。 */
const MOCK_RESTORE_TOKEN = 'panel_maint_restore_mock_token';
const RESTORE_POLL_MS = 750;
const RESTORE_APPLY_DELAY_MS = 750;
const RESTORE_COMPLETE_DELAY_MS = 1500;

const emptyCapabilities = (): MaintenanceCapabilities => ({
  canStart: false,
  canSubmitPassword: false,
  canRetry: false,
  canClearPending: false,
  canDownload: false,
  canExit: false,
});

interface RestoreApplyState {
  startedAt: number;
  passwordOk: boolean;
  forceFail: boolean;
}

export interface RestoreState {
  active: boolean;
  token: string | null;
  status: MaintenanceStatus;
  apply: RestoreApplyState | null;
  simulateFailure: boolean;
  failedOnce: boolean;
}

function createRestoreStatus(
  mode: string,
  phase: string,
  progress: number,
  extra: Partial<MaintenanceStatus> = {},
): MaintenanceStatus {
  return prepareRestoreStatus({
    schemaVersion: 1,
    revision: 1,
    mode,
    phase,
    progress,
    capabilities: emptyCapabilities(),
    retryable: false,
    pollAfterMs: 0,
    downloadAvailable: false,
    restartSupported: true,
    ...extra,
  });
}

function prepareRestoreStatus(status: MaintenanceStatus): MaintenanceStatus {
  const capabilities = emptyCapabilities();
  if (status.mode === 'restore_running') {
    if (status.phase === 'password_required') {
      capabilities.canSubmitPassword = true;
      capabilities.canClearPending = true;
    } else if (status.phase === 'failed') {
      capabilities.canRetry = Boolean(status.errorDetail?.retryable);
      capabilities.canClearPending = true;
    }
  }
  return {
    ...status,
    schemaVersion: 1,
    capabilities,
    retryable: Boolean(status.errorDetail?.retryable),
    pollAfterMs: status.phase === 'extracting' || status.phase === 'applying' ? RESTORE_POLL_MS : 0,
  };
}

function idleRestoreState(): RestoreState {
  return {
    active: false,
    token: null,
    status: createRestoreStatus('normal', 'idle', 0),
    apply: null,
    simulateFailure: false,
    failedOnce: false,
  };
}

let restore: RestoreState = idleRestoreState();

function cloneStatus(status: MaintenanceStatus): MaintenanceStatus {
  return JSON.parse(JSON.stringify(status)) as MaintenanceStatus;
}

function transitionRestore(
  phase: MaintenanceStatus['phase'],
  progress: number,
  errorCode = '',
  message = '',
  retryable = false,
) {
  const next: MaintenanceStatus = {
    ...restore.status,
    revision: restore.status.revision === 0 ? 1 : restore.status.revision + 1,
    phase,
    progress,
    error: message || undefined,
    errorDetail: message ? { code: errorCode, message, retryable } : undefined,
  };
  if (phase === 'completed' || phase === 'failed') next.finishedAt = new Date().toISOString();
  else delete next.finishedAt;
  restore.status = prepareRestoreStatus(next);
}

/**
 * 按真实维护应用的 750ms 轮询节奏推进异步恢复流程：
 * extracting → applying → completed / failed；错误密码回到 password_required 并带可重试错误。
 */
function advanceRestore(now: number) {
  if (!restore.apply) return;
  const { startedAt, passwordOk, forceFail } = restore.apply;
  const elapsed = now - startedAt;
  if (!passwordOk) {
    if (elapsed >= RESTORE_APPLY_DELAY_MS) {
      restore.apply = null;
      transitionRestore('password_required', 10, 'restore_password_invalid', 'Backup password is invalid', true);
    }
    return;
  }
  if (restore.status.phase === 'extracting' && elapsed >= RESTORE_APPLY_DELAY_MS) {
    transitionRestore('applying', 60);
  }
  if (restore.status.phase === 'applying' && elapsed >= RESTORE_COMPLETE_DELAY_MS) {
    restore.apply = null;
    if (forceFail && !restore.failedOnce) {
      restore.failedOnce = true;
      transitionRestore(
        'failed',
        100,
        'restore_apply_failed',
        'Unable to apply restored data; previous data was restored',
        true,
      );
    } else {
      transitionRestore('completed', 100);
      restore.active = false;
      // 与真实后端一致：还原完成后面板重启，维护会话随维护模式一起结束，旧 token 不再可用。
      restore.token = null;
    }
  }
}

// ── Export maintenance flow（旧备份导出演示，保持不变） ─────────────────────

export function exportStatus(): MaintenanceStatus {
  const phases = ['ready', 'checkpointing', 'archiving', 'password_required', 'encrypting', 'completed'];
  const current = phases[Math.min(exportPhase, phases.length - 1)];
  return exportStatusAt(current);
}

function exportStatusAt(current: string): MaintenanceStatus {
  return createRestoreStatus('backup_exporting', current, current === 'completed' ? 100 : 10 + exportPhase * 18, {
    revision: exportPhase + 1,
    exportId: 'export-maintenance-demo',
    downloadAvailable: current === 'completed',
    pollAfterMs: 1500,
    startedAt: '2026-07-21T07:45:00.000Z',
    capabilities: {
      canStart: current === 'ready',
      canSubmitPassword: current === 'password_required',
      canRetry: false,
      canClearPending: false,
      canDownload: current === 'completed',
      canExit: current === 'completed',
    },
    manifest: {
      formatVersion: 1,
      panelVersion: 'alpha',
      createdAt: '2026-07-21T07:40:00.000Z',
      encrypted: true,
      includes: ['app', 'logs'],
      files: [{ path: 'app.db', size: 42000, sha256: 'abc123' }],
    },
  });
}

export function advanceExport() {
  exportPhase += 1;
  return exportStatus();
}

export function resetExport() {
  exportPhase = 0;
}

// ── Restore maintenance flow ───────────────────────────────────────────────

/** 是否有待处理的恢复：普通登录保持原行为，仅在存在 pending restore 时签发维护会话。 */
export function hasPendingMockRestore() {
  return restore.active;
}

export function issueMockMaintenanceSession(username: string): MaintenanceSession {
  restore.token = MOCK_RESTORE_TOKEN;
  return {
    token: MOCK_RESTORE_TOKEN,
    username,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  };
}

export function revokeMockMaintenanceSession() {
  restore.token = null;
}

export function mockMaintenanceAuthorized(authHeader: string) {
  return restore.token !== null && authHeader === `Bearer ${restore.token}`;
}

/** 开始一次待应用恢复（由记录恢复或上传确认触发）。 */
export function beginMockRestorePending(manifest: BackupManifest, simulateFailure = false) {
  restore = {
    active: true,
    token: null,
    apply: null,
    simulateFailure: Boolean(simulateFailure),
    failedOnce: false,
    status: prepareRestoreStatus({
      schemaVersion: 1,
      revision: 1,
      mode: 'restore_running',
      phase: 'password_required',
      progress: 10,
      startedAt: new Date().toISOString(),
      capabilities: emptyCapabilities(),
      retryable: false,
      pollAfterMs: 0,
      downloadAvailable: false,
      restartSupported: true,
      manifest,
    }),
  };
}

/** GET /restore/status：先按当前时间推进异步阶段，再返回快照。 */
export function restoreStatus(): MaintenanceStatus {
  advanceRestore(Date.now());
  return cloneStatus(restore.status);
}

function requireRestoreRevision(expectedRevision: number | undefined) {
  if (!restore.active) {
    throw new MockBackupError('restore_not_pending', 'No restore is pending', 409);
  }
  if (typeof expectedRevision === 'number' && expectedRevision !== restore.status.revision) {
    throw new MockBackupError('restore_revision_conflict', 'Restore state changed; reload the restore status.', 409);
  }
}

/** POST /restore/password：校验 revision/阶段后异步应用；错误密码会在下一次状态查询暴露。 */
export function submitMockRestorePassword(expectedRevision: number | undefined, password: string): MaintenanceStatus {
  advanceRestore(Date.now());
  requireRestoreRevision(expectedRevision);
  if (restore.status.phase !== 'password_required') {
    throw new MockBackupError('restore_phase_conflict', 'Restore is not waiting for a password.', 409);
  }
  const configured = getMockBackupPassword();
  const passwordOk = configured !== '' && password === configured;
  transitionRestore('extracting', 15);
  restore.apply = { startedAt: Date.now(), passwordOk, forceFail: restore.simulateFailure };
  return cloneStatus(restore.status);
}

/** POST /restore/retry：失败且可重试时回到等待密码；否则 409。 */
export function retryMockRestore(expectedRevision?: number): MaintenanceStatus {
  advanceRestore(Date.now());
  requireRestoreRevision(expectedRevision);
  if (restore.status.phase !== 'failed' || !restore.status.errorDetail?.retryable) {
    throw new MockBackupError('restore_retry_conflict', 'Restore cannot be retried in its current state.', 409);
  }
  restore.apply = null;
  transitionRestore('password_required', 10);
  return cloneStatus(restore.status);
}

/** POST /restore/clear-pending：清除待处理恢复并完成维护页流程。 */
export function clearMockRestorePending(expectedRevision?: number): MaintenanceStatus {
  advanceRestore(Date.now());
  requireRestoreRevision(expectedRevision);
  if (restore.status.phase !== 'password_required' && restore.status.phase !== 'failed') {
    throw new MockBackupError('restore_clear_conflict', 'Restore cannot be cleared in its current state.', 409);
  }
  restore.apply = null;
  restore.active = false;
  transitionRestore('completed', 100);
  restore.token = null;
  return cloneStatus(restore.status);
}

/** 释放维护登录 token（退出登录）；待恢复状态本身保留。 */
export function logoutMockMaintenance() {
  restore.token = null;
}

/** 重置全部维护模式内存态（export 与 restore）。 */
export function resetMockMaintenance() {
  exportPhase = 0;
  restore = idleRestoreState();
}

/** 维护/恢复快照（仅浏览器 Mock 模式用于模拟服务端跨页面存活）。 */
export interface MockMaintenanceSnapshot {
  exportPhase: number;
  restore: RestoreState;
}

export function getMockMaintenanceSnapshot(): MockMaintenanceSnapshot {
  return {
    exportPhase,
    restore: JSON.parse(JSON.stringify(restore)) as RestoreState,
  };
}

/** 从快照恢复维护状态；结构非法时返回 false 交由调用方回退到初始态。 */
export function restoreMockMaintenanceSnapshot(input: unknown): boolean {
  if (!input || typeof input !== 'object') return false;
  const raw = input as { exportPhase?: unknown; restore?: unknown };
  const candidate = raw.restore as Partial<RestoreState> | undefined;
  if (
    !candidate ||
    typeof candidate !== 'object' ||
    typeof candidate.active !== 'boolean' ||
    !candidate.status ||
    typeof candidate.status !== 'object' ||
    typeof candidate.status.phase !== 'string'
  ) {
    return false;
  }
  exportPhase =
    typeof raw.exportPhase === 'number' && Number.isFinite(raw.exportPhase) && raw.exportPhase >= 0 ? Math.floor(raw.exportPhase) : 0;
  restore = JSON.parse(JSON.stringify(candidate)) as RestoreState;
  return true;
}
