// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installMockApi } from './browser';

const nativeFetch = globalThis.fetch;
const MAINTENANCE_STORAGE_KEY = 'panel.maintenance.restore.token';

async function jsonOf(response: Response | Promise<Response>) {
  return (await response).json();
}

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

describe('backup and restore mock routes', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_PANEL_TEST_AUTH', 'true');
    sessionStorage.clear();
    installMockApi();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    sessionStorage.clear();
    globalThis.fetch = nativeFetch;
  });

  async function configurePassword(password = 'backup-secret-1') {
    const response = await fetch('/api/v1/settings/runtime/backups', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    expect(response.status).toBe(200);
    return jsonOf(response);
  }

  async function performMaintenanceLogin(username = 'admin', password = 'admin') {
    const response = await fetch('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    return { response, envelope: await jsonOf(response) };
  }

  it('lists seeded records with kind/application filters and totals', async () => {
    const all = await jsonOf(fetch('/api/v1/backups'));
    expect(all.data.items.length).toBeGreaterThanOrEqual(4);
    expect(all.data.items.some((item: { kind: string }) => item.kind === 'system')).toBe(true);
    expect(all.data.items.some((item: { kind: string }) => item.kind === 'application' && item.applicationName)).toBe(true);
    expect(all.data.totalBytes).toBe(
      all.data.items.reduce((sum: number, item: { sizeBytes: number }) => sum + item.sizeBytes, 0),
    );

    const system = await jsonOf(fetch('/api/v1/backups?kind=system'));
    expect(system.data.items.length).toBeGreaterThan(0);
    expect(system.data.items.every((item: { kind: string }) => item.kind === 'system')).toBe(true);

    const appOnly = await jsonOf(fetch('/api/v1/backups?kind=application&applicationId=app-storefront'));
    expect(appOnly.data.items.length).toBeGreaterThan(0);
    expect(appOnly.data.items.every((item: { applicationId: string }) => item.applicationId === 'app-storefront')).toBe(true);
  });

  it('validates backup password settings before running backups', async () => {
    const tooShort = await fetch('/api/v1/settings/runtime/backups', {
      method: 'PUT',
      body: JSON.stringify({ password: '123' }),
    });
    expect(tooShort.status).toBe(422);
    expect((await tooShort.json()).error.code).toBe('invalid_backup_password');

    const badSchedule = await fetch('/api/v1/settings/runtime/backups', {
      method: 'PUT',
      body: JSON.stringify({ scheduleTime: '25:00' }),
    });
    expect(badSchedule.status).toBe(422);
    expect((await badSchedule.json()).error.code).toBe('invalid_backup_schedule_time');

    const noPasswordRun = await fetch('/api/v1/backups/system/run', { method: 'POST', body: '{}' });
    expect(noPasswordRun.status).toBe(422);
    expect((await noPasswordRun.json()).error.code).toBe('backup_password_required');

    const configured = await configurePassword();
    expect(configured.data.backup.passwordConfigured).toBe(true);

    const revealed = await jsonOf(fetch('/api/v1/settings/runtime/backups/password'));
    expect(revealed.data).toEqual({ configured: true, password: 'backup-secret-1' });
  });

  it('runs system and application backups, records runs, and downloads/deletes records', async () => {
    const before = await jsonOf(fetch('/api/v1/backups?kind=system'));
    await configurePassword();

    const started = await fetch('/api/v1/backups/system/run', { method: 'POST', body: '{}' });
    expect(started.status).toBe(202);
    const { data: runResult } = await started.json();
    expect(runResult.taskId).toContain('task-backup-system-');

    const after = await jsonOf(fetch('/api/v1/backups?kind=system'));
    expect(after.data.items.length).toBe(before.data.items.length + 1);
    const created = after.data.items.find((item: { filename: string }) => item.filename.startsWith('system-') && item.id.includes('bk-system-')) as {
      id: string;
      filename: string;
      trigger: string;
    };
    expect(created).toBeTruthy();

    const runtime = await jsonOf(fetch('/api/v1/settings/runtime'));
    expect(runtime.data.backup.lastRunStatus).toBe('completed');
    expect(runtime.data.backup.lastRunTaskId).toBe(runResult.taskId);

    // appsEnabled=false 时整体应用备份被拒绝；开启后成功，且只备份有持久化目录的应用。
    const disabledRun = await fetch('/api/v1/backups/applications/run', { method: 'POST', body: JSON.stringify({}) });
    expect(disabledRun.status).toBe(422);
    expect((await disabledRun.json()).error.code).toBe('backup_apps_disabled');

    const enabled = await fetch('/api/v1/settings/runtime/backups', {
      method: 'PUT',
      body: JSON.stringify({ appsEnabled: true }),
    });
    expect(enabled.status).toBe(200);
    const appRun = await fetch('/api/v1/backups/applications/run', { method: 'POST', body: JSON.stringify({}) });
    expect(appRun.status).toBe(202);
    const appRecords = await jsonOf(fetch('/api/v1/backups?kind=application'));
    expect(appRecords.data.items.some((item: { applicationId: string }) => item.applicationId === 'app-storefront')).toBe(true);
    expect(appRecords.data.items.every((item: { applicationId: string }) => item.applicationId !== 'app-worker')).toBe(true);

    // 下载返回附件与文件名；不存在的记录 404；删除后列表移除且再删除 404。
    const download = await fetch(`/api/v1/backups/${encodeURIComponent(created.id)}/download`);
    expect(download.status).toBe(200);
    expect(download.headers.get('Content-Disposition')).toContain(created.filename);

    const missing = await fetch('/api/v1/backups/missing-id/download');
    expect(missing.status).toBe(404);

    const removed = await fetch(`/api/v1/backups/${encodeURIComponent(created.id)}`, { method: 'DELETE' });
    expect(removed.status).toBe(204);
    const afterDelete = await jsonOf(fetch('/api/v1/backups?kind=system'));
    expect(afterDelete.data.items.some((item: { id: string }) => item.id === created.id)).toBe(false);
    expect((await fetch(`/api/v1/backups/${encodeURIComponent(created.id)}`, { method: 'DELETE' })).status).toBe(404);
  });

  it('restores an application backup only with confirmation and the configured password', async () => {
    const list = await jsonOf(fetch('/api/v1/backups?kind=application'));
    const appRecord = list.data.items.find((item: { applicationId: string }) => item.applicationId === 'app-internal-docs');
    expect(appRecord).toBeTruthy();

    const noConfirm = await fetch(`/api/v1/backups/${appRecord.id}/restore`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(noConfirm.status).toBe(400);
    expect((await noConfirm.json()).error.code).toBe('restore_confirmation_required');

    await configurePassword();
    const wrongPassword = await fetch(`/api/v1/backups/${appRecord.id}/restore`, {
      method: 'POST',
      body: JSON.stringify({ confirmOverwrite: true, password: 'wrong-password' }),
    });
    expect(wrongPassword.status).toBe(400);
    expect((await wrongPassword.json()).error.code).toBe('restore_password_invalid');

    // 留空密码时后端使用已配置的统一备份密码。
    const restored = await fetch(`/api/v1/backups/${appRecord.id}/restore`, {
      method: 'POST',
      body: JSON.stringify({ confirmOverwrite: true }),
    });
    expect(restored.status).toBe(200);
    expect((await restored.json()).data).toEqual({ restored: true, kind: 'application' });
  });

  it('runs the system-record restore maintenance flow with an isolated session token', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-02T10:00:00.000Z'));
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    await configurePassword('backup-secret-1');
    const list = await jsonOf(fetch('/api/v1/backups?kind=system'));
    const systemRecord = list.data.items[0];

    const wrong = await fetch(`/api/v1/backups/${systemRecord.id}/restore`, {
      method: 'POST',
      body: JSON.stringify({ confirmOverwrite: true, password: 'nope' }),
    });
    expect(wrong.status).toBe(400);
    expect((await wrong.json()).error.code).toBe('restore_password_invalid');

    const started = await fetch(`/api/v1/backups/${systemRecord.id}/restore`, {
      method: 'POST',
      body: JSON.stringify({ confirmOverwrite: true, password: 'backup-secret-1' }),
    });
    expect(started.status).toBe(200);
    expect((await started.json()).data).toEqual({ pending: true, restartSupported: true });

    // 面板侧探测无 token → 401，触发跳转维护页；普通会话 token 不能用于维护接口。
    expect((await fetch('/api/v1/restore/status')).status).toBe(401);
    // AUTH 模式下未携带普通会话 token，/auth/session 仍按普通会话返回未认证（不泄露维护 token）。
    const normalSession = await fetch('/api/v1/auth/session');
    expect((await normalSession.json()).data.authenticated).toBe(false);

    const wrongLogin = await performMaintenanceLogin('admin', 'wrong');
    expect(wrongLogin.response.status).toBe(401);

    const login = await performMaintenanceLogin();
    expect(login.response.status).toBe(200);
    const maintenanceToken = login.envelope.data.token as string;
    expect(maintenanceToken).toContain('panel_maint_restore_');
    expect(maintenanceToken).not.toBe('panel_mock_admin_token');

    const unauthorized = await fetch('/api/v1/restore/status', { headers: auth('panel_mock_admin_token') });
    expect(unauthorized.status).toBe(401);

    const statusResponse = await fetch('/api/v1/restore/status', { headers: auth(maintenanceToken) });
    expect(statusResponse.status).toBe(200);
    const status = (await statusResponse.json()).data;
    expect(status).toMatchObject({
      mode: 'restore_running',
      phase: 'password_required',
      progress: 10,
      pollAfterMs: 0,
      capabilities: { canSubmitPassword: true, canClearPending: true },
    });
    expect(status.manifest.panelVersion).toBe('0.2.0-dev');

    // 1) 错误密码：异步进入 extracting 后回到 password_required，带 invalid 错误，可重试。
    const wrongSubmit = await fetch('/api/v1/restore/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...auth(maintenanceToken) },
      body: JSON.stringify({ expectedRevision: status.revision, password: 'bad-password' }),
    });
    expect(wrongSubmit.status).toBe(202);
    expect((await wrongSubmit.json()).data.phase).toBe('extracting');
    vi.advanceTimersByTime(800);
    const afterWrong = (await jsonOf(fetch('/api/v1/restore/status', { headers: auth(maintenanceToken) }))).data;
    expect(afterWrong.phase).toBe('password_required');
    expect(afterWrong.errorDetail).toMatchObject({ code: 'restore_password_invalid', retryable: true });
    expect(afterWrong.capabilities.canSubmitPassword).toBe(true);

    // 2) 过期 revision 提交 → 409（响应体为当前状态），且不推进流程。
    const staleSubmit = await fetch('/api/v1/restore/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...auth(maintenanceToken) },
      body: JSON.stringify({ expectedRevision: status.revision, password: 'backup-secret-1' }),
    });
    expect(staleSubmit.status).toBe(409);
    expect((await staleSubmit.json()).data.phase).toBe('password_required');

    // 3) 正确密码：extracting → applying → completed。
    const goodSubmit = await fetch('/api/v1/restore/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...auth(maintenanceToken) },
      body: JSON.stringify({ expectedRevision: afterWrong.revision, password: 'backup-secret-1' }),
    });
    expect(goodSubmit.status).toBe(202);
    const extracting = (await goodSubmit.json()).data;
    expect(extracting).toMatchObject({ phase: 'extracting', progress: 15, pollAfterMs: 750 });

    vi.advanceTimersByTime(800);
    const applying = (await jsonOf(fetch('/api/v1/restore/status', { headers: auth(maintenanceToken) }))).data;
    expect(applying).toMatchObject({ phase: 'applying', progress: 60 });

    vi.advanceTimersByTime(800);
    const completed = (await jsonOf(fetch('/api/v1/restore/status', { headers: auth(maintenanceToken) }))).data;
    expect(completed).toMatchObject({ phase: 'completed', progress: 100, finishedAt: expect.any(String) });
    expect(completed.capabilities).toMatchObject({ canSubmitPassword: false, canRetry: false, canClearPending: false });

    // 维护应用完成后面板恢复可探测；之后普通登录重新签发给面板会话。
    expect((await fetch('/api/v1/settings/public-branding')).status).toBe(200);
    const logout = await fetch('/api/v1/auth/logout', { method: 'POST', headers: auth(maintenanceToken) });
    expect(logout.status).toBe(200);
    expect((await fetch('/api/v1/restore/status', { headers: auth(maintenanceToken) })).status).toBe(401);

    const normalLogin = await performMaintenanceLogin();
    expect(normalLogin.envelope.data.token).toBe('panel_mock_admin_token');
    expect(normalLogin.envelope.data.authenticated).toBe(true);
  });

  it('supports upload preflight/password retry, confirm, and clearing a pending restore', async () => {
    await configurePassword('backup-secret-1');
    const file = new File(['mock-encrypted-archive'], 'system-manual.panel-backup', { type: 'application/octet-stream' });

    const noFile = await fetch('/api/v1/backups/restore/preflight', { method: 'POST', body: new FormData() });
    expect(noFile.status).toBe(400);
    expect((await noFile.json()).error.code).toBe('restore_archive_required');

    const form = new FormData();
    form.set('file', file);
    const noPassword = await fetch('/api/v1/backups/restore/preflight', { method: 'POST', body: form });
    expect(noPassword.status).toBe(400);
    const noPasswordEnvelope = await noPassword.json();
    expect(noPasswordEnvelope.error.code).toBe('restore_password_required');
    const uploadId = noPassword.headers.get('X-Restore-Upload-Id');
    expect(uploadId).toBeTruthy();

    // 第一次 preflight 失败后重新选择同一文件再传；密码正确后成功并返回 uploadId 与 manifest。
    const uploadForm = new FormData();
    uploadForm.set('file', file);
    uploadForm.set('password', 'backup-secret-1');
    const preflightResponse = await fetch('/api/v1/backups/restore/preflight', { method: 'POST', body: uploadForm });
    expect(preflightResponse.status).toBe(200);
    const preflight = (await preflightResponse.json()).data;
    expect(preflight).toMatchObject({ encrypted: true, passwordRequired: false });
    expect(preflight.manifest.files.length).toBeGreaterThan(0);
    expect(preflight.uploadId).toBeTruthy();

    // 用 uploadId 复查密码（错误密码复用暂存上传，不丢失 uploadId）。
    const wrongRecheck = await fetch('/api/v1/backups/restore/preflight', {
      method: 'POST',
      body: JSON.stringify({ uploadId: preflight.uploadId, password: 'bad-password' }),
    });
    expect(wrongRecheck.status).toBe(400);
    expect((await wrongRecheck.json()).error.code).toBe('restore_password_invalid');
    expect(wrongRecheck.headers.get('X-Restore-Upload-Id')).toBe(preflight.uploadId);

    const goodRecheck = await fetch('/api/v1/backups/restore/preflight', {
      method: 'POST',
      body: JSON.stringify({ uploadId: preflight.uploadId, password: 'backup-secret-1' }),
    });
    expect(goodRecheck.status).toBe(200);
    expect((await goodRecheck.json()).data.uploadId).toBe(preflight.uploadId);

    // 确认：缺确认 → 400；确认并指定 uploadId → 生成待恢复。
    const missingConfirm = await fetch('/api/v1/backups/restore/confirm', {
      method: 'POST',
      body: JSON.stringify({ uploadId: preflight.uploadId, password: 'backup-secret-1' }),
    });
    expect(missingConfirm.status).toBe(400);
    expect((await missingConfirm.json()).error.code).toBe('restore_confirmation_required');

    const confirmed = await fetch('/api/v1/backups/restore/confirm', {
      method: 'POST',
      body: JSON.stringify({ uploadId: preflight.uploadId, password: 'backup-secret-1', confirmOverwrite: true }),
    });
    expect(confirmed.status).toBe(200);
    expect((await confirmed.json()).data).toEqual({ pending: true, restartSupported: true });

    const expiredConfirm = await fetch('/api/v1/backups/restore/confirm', {
      method: 'POST',
      body: JSON.stringify({ uploadId: preflight.uploadId, password: 'backup-secret-1', confirmOverwrite: true }),
    });
    expect(expiredConfirm.status).toBe(400);
    expect((await expiredConfirm.json()).error.code).toBe('restore_upload_expired');

    const login = await performMaintenanceLogin();
    const token = login.envelope.data.token as string;
    const status = (await jsonOf(fetch('/api/v1/restore/status', { headers: auth(token) }))).data;
    expect(status).toMatchObject({ mode: 'restore_running', phase: 'password_required' });

    // 维护用户可清除待处理恢复 → completed，面板恢复可用。
    const cleared = await fetch('/api/v1/restore/clear-pending', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...auth(token) },
      body: JSON.stringify({ expectedRevision: status.revision }),
    });
    expect(cleared.status).toBe(200);
    const clearedStatus = (await cleared.json()).data;
    expect(clearedStatus).toMatchObject({ phase: 'completed', progress: 100 });
    expect((await fetch('/api/v1/settings/public-branding')).status).toBe(200);
  });

  it('simulates a retryable apply failure for restore-fail uploads and recovers on retry', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-02T11:00:00.000Z'));
    await configurePassword('backup-secret-1');
    const file = new File(['mock-encrypted-archive'], 'restore-fail.panel-backup', { type: 'application/octet-stream' });

    const form = new FormData();
    form.set('file', file);
    form.set('password', 'backup-secret-1');
    const preflight = (await jsonOf(fetch('/api/v1/backups/restore/preflight', { method: 'POST', body: form }))).data;
    expect(preflight.uploadId).toBeTruthy();

    const confirmed = await fetch('/api/v1/backups/restore/confirm', {
      method: 'POST',
      body: JSON.stringify({ uploadId: preflight.uploadId, password: 'backup-secret-1', confirmOverwrite: true }),
    });
    expect(confirmed.status).toBe(200);

    const login = await performMaintenanceLogin();
    const token = login.envelope.data.token as string;
    const initial = (await jsonOf(fetch('/api/v1/restore/status', { headers: auth(token) }))).data;

    const submitted = await fetch('/api/v1/restore/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...auth(token) },
      body: JSON.stringify({ expectedRevision: initial.revision, password: 'backup-secret-1' }),
    });
    expect(submitted.status).toBe(202);

    vi.advanceTimersByTime(800);
    const applying = (await jsonOf(fetch('/api/v1/restore/status', { headers: auth(token) }))).data;
    expect(applying.phase).toBe('applying');

    vi.advanceTimersByTime(800);
    const failed = (await jsonOf(fetch('/api/v1/restore/status', { headers: auth(token) }))).data;
    expect(failed).toMatchObject({
      phase: 'failed',
      progress: 100,
      error: 'Unable to apply restored data; previous data was restored',
      errorDetail: { code: 'restore_apply_failed', retryable: true },
      capabilities: { canRetry: true, canClearPending: true },
    });

    // 重试 → 回到 password_required（加密归档）；再次提交正确密码后成功完成。
    const retried = await fetch('/api/v1/restore/retry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...auth(token) },
      body: JSON.stringify({ expectedRevision: failed.revision }),
    });
    expect(retried.status).toBe(202);
    const retryStatus = (await retried.json()).data;
    expect(retryStatus).toMatchObject({ phase: 'password_required', progress: 10 });
    expect(retryStatus.errorDetail).toBeUndefined();

    const wrongStageRetry = await fetch('/api/v1/restore/retry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...auth(token) },
      body: JSON.stringify({ expectedRevision: retryStatus.revision }),
    });
    expect(wrongStageRetry.status).toBe(409);
    expect((await wrongStageRetry.json()).data.phase).toBe('password_required');

    const resubmitted = await fetch('/api/v1/restore/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...auth(token) },
      body: JSON.stringify({ expectedRevision: retryStatus.revision, password: 'backup-secret-1' }),
    });
    expect(resubmitted.status).toBe(202);
    vi.advanceTimersByTime(800);
    expect((await jsonOf(fetch('/api/v1/restore/status', { headers: auth(token) }))).data.phase).toBe('applying');
    vi.advanceTimersByTime(800);
    expect((await jsonOf(fetch('/api/v1/restore/status', { headers: auth(token) }))).data.phase).toBe('completed');
  });

  it('accepts multipart confirm and resets restore state on reinstall', async () => {
    await configurePassword('backup-secret-1');
    const file = new File(['mock-encrypted-archive'], 'system-multipart.panel-backup', { type: 'application/octet-stream' });

    const preflightForm = new FormData();
    preflightForm.set('file', file);
    preflightForm.set('password', 'backup-secret-1');
    const preflight = (await jsonOf(fetch('/api/v1/backups/restore/preflight', { method: 'POST', body: preflightForm }))).data;

    const missing = new FormData();
    missing.set('file', file);
    missing.set('password', 'backup-secret-1');
    expect((await fetch('/api/v1/backups/restore/confirm', { method: 'POST', body: missing })).status).toBe(400);

    const confirmForm = new FormData();
    confirmForm.set('file', file);
    confirmForm.set('password', 'backup-secret-1');
    confirmForm.set('confirmOverwrite', 'true');
    const confirmed = await fetch('/api/v1/backups/restore/confirm', { method: 'POST', body: confirmForm });
    expect(confirmed.status).toBe(200);
    expect((await confirmed.json()).data).toEqual({ pending: true, restartSupported: true });

    // 重新安装 Mock（等价于页面刷新/重启）：全部备份与维护状态回到初始态。
    installMockApi();
    expect((await fetch('/api/v1/restore/status')).status).toBe(401);
    const fresh = await performMaintenanceLogin();
    expect(fresh.envelope.data.token).toBe('panel_mock_admin_token');
    const records = await jsonOf(fetch('/api/v1/backups'));
    expect(records.data.items.some((item: { filename: string }) => item.filename === 'system-20260801-030000-a1b2c3d4.panel-backup')).toBe(true);
  });

  it('keeps mock backup and maintenance state across page reloads only with persist enabled', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-02T12:00:00.000Z'));
    sessionStorage.clear();

    // 浏览器 Mock 模式（main.tsx）以 persist: true 安装：状态写入 sessionStorage 快照。
    installMockApi({ persist: true });
    await configurePassword('backup-secret-1');
    const before = await jsonOf(fetch('/api/v1/backups?kind=system'));
    const systemRecord = before.data.items[0];
    const started = await fetch(`/api/v1/backups/${encodeURIComponent(systemRecord.id)}/restore`, {
      method: 'POST',
      body: JSON.stringify({ confirmOverwrite: true }),
    });
    expect(started.status).toBe(200);
    expect((await started.json()).data).toEqual({ pending: true, restartSupported: true });
    expect(sessionStorage.getItem('panel.mock.state')).toBeTruthy();

    // 模拟整页导航到 /maintenance/restore：模块内存全部重建，再次 install 时从快照恢复“服务端”状态。
    installMockApi({ persist: true });
    expect((await jsonOf(fetch('/api/v1/settings/runtime/backups/password'))).data).toEqual({
      configured: true,
      password: 'backup-secret-1',
    });
    const afterReload = await jsonOf(fetch('/api/v1/backups?kind=system'));
    expect(afterReload.data.items.map((item: { id: string }) => item.id)).toEqual(
      before.data.items.map((item: { id: string }) => item.id),
    );

    // 未带维护 token 的探测仍是 401；维护登录签发隔离 token，可读到待恢复状态。
    expect((await fetch('/api/v1/restore/status')).status).toBe(401);
    const login = await performMaintenanceLogin();
    expect(login.response.status).toBe(200);
    const maintenanceToken = login.envelope.data.token as string;
    expect(maintenanceToken).toContain('panel_maint_restore_');
    const status = (await jsonOf(fetch('/api/v1/restore/status', { headers: auth(maintenanceToken) }))).data;
    expect(status).toMatchObject({ mode: 'restore_running', phase: 'password_required' });

    // 提交还原密码后，即使再次整页刷新/重装，应用进度也不会丢失。
    const submitted = await fetch('/api/v1/restore/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...auth(maintenanceToken) },
      body: JSON.stringify({ expectedRevision: status.revision, password: 'backup-secret-1' }),
    });
    expect(submitted.status).toBe(202);
    vi.advanceTimersByTime(800);
    installMockApi({ persist: true });
    const applying = (await jsonOf(fetch('/api/v1/restore/status', { headers: auth(maintenanceToken) }))).data;
    expect(applying.phase).toBe('applying');
    vi.advanceTimersByTime(800);
    const completed = (await jsonOf(fetch('/api/v1/restore/status', { headers: auth(maintenanceToken) }))).data;
    expect(completed).toMatchObject({ phase: 'completed', progress: 100 });
    // 与真实后端一致：还原完成即面板重启，维护模式结束，旧维护 token 不再可用。
    expect((await fetch('/api/v1/restore/status', { headers: auth(maintenanceToken) })).status).toBe(401);

    // 正常流程：完成后普通登录重新签发给面板会话。
    const normalLogin = await performMaintenanceLogin();
    expect(normalLogin.envelope.data.token).toBe('panel_mock_admin_token');

    // 默认 installMockApi()（单元测试/非持久化）会清除快照并完全重置。
    installMockApi();
    expect(sessionStorage.getItem('panel.mock.state')).toBeNull();
    expect((await fetch('/api/v1/restore/status')).status).toBe(401);
    expect((await jsonOf(fetch('/api/v1/settings/runtime/backups/password'))).data).toEqual({ configured: false, password: '' });
  });
});
