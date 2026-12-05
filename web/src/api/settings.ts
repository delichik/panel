import { apiClient, fetchJson } from './client';
import { fetchDownload, type DownloadResult } from './download';
import type {
  BackupListResponse,
  BackupRunResponse,
  RestoreConfirmResponse,
  RestorePreflightResponse,
  RuntimeAgentUpdate,
  RuntimeAutoUpdateRunResponse,
  RuntimeAutoUpdateUpdate,
  RuntimeBackupUpdate,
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

async function multipart<T>(path: string, form: FormData): Promise<T> {
  return fetchJson<T>(`/api/v1${path}`, { method: 'POST', body: form });
}

export const settingsApi = {
  publicBranding() {
    return apiClient.get<RuntimeSettings['branding']>('/settings/public-branding', { skipAuth: true });
  },
  runtime() {
    return apiClient.get<RuntimeSettings>('/settings/runtime');
  },
  updateGeneral(input: RuntimeGeneralUpdate) {
    return apiClient.put<RuntimeSettings>('/settings/runtime/general', input);
  },
  updateSecurity(input: RuntimeSecurityUpdate) {
    return apiClient.put<RuntimeSettings>('/settings/runtime/security', input);
  },
  updateCertificates(input: RuntimeCertificatesUpdate) {
    return apiClient.put<RuntimeSettings>('/settings/runtime/certificates', input);
  },
  updateAgent(input: RuntimeAgentUpdate) {
    return apiClient.put<RuntimeSettings>('/settings/runtime/agent', input);
  },
  updateBranding(input: RuntimeBrandingUpdate) {
    return apiClient.put<RuntimeSettings>('/settings/runtime/branding', input);
  },
  updateAutoUpdate(input: RuntimeAutoUpdateUpdate) {
    return apiClient.put<RuntimeSettings>('/settings/runtime/auto-update', input);
  },
  updateBackup(input: RuntimeBackupUpdate) {
    return apiClient.put<RuntimeSettings>('/settings/runtime/backups', input);
  },
  updateWebDAV(input: RuntimeWebDAVUpdate) {
    return apiClient.put<RuntimeSettings>('/settings/runtime/webdav', input);
  },
  updateImageRegistry(input: RuntimeImageRegistryUpdate) {
    return apiClient.put<RuntimeSettings>('/settings/runtime/image-registry', input);
  },
  /** 事件与通知分区：PUT /settings/runtime/events（指针语义，省略=保留）。 */
  updateEvents(input: RuntimeEventsUpdate) {
    return apiClient.put<RuntimeSettings>('/settings/runtime/events', input);
  },
  /**
   * 手动立即运行一次自动更新：POST /settings/runtime/auto-update/run。
   * 返回 202 {taskId}；省略输入时后端使用当前已保存设置。
   */
  runAutoUpdate(input?: Partial<RuntimeAutoUpdateUpdate>) {
    return apiClient.post<RuntimeAutoUpdateRunResponse>('/settings/runtime/auto-update/run', input ?? {});
  },
  async updateLanguage(language: 'en' | 'zh-CN') {
    const current = await apiClient.get<RuntimeSettings>('/settings/runtime');
    const input: RuntimeGeneralUpdate = {
      containerReportIntervalSeconds: current.containerReportIntervalSeconds,
      language,
      logLevel: current.logLevel,
      reconcileTraceEnabled: current.reconcileTraceEnabled,
    };
    return apiClient.put<RuntimeSettings>('/settings/runtime/general', input);
  },
  serverVariables() {
    return apiClient.get<ServerVariableDefinition[]>('/settings/server-variables');
  },
  updateServerVariables(definitions: ServerVariableDefinition[]) {
    return apiClient.put<ServerVariableDefinition[]>('/settings/server-variables', { definitions });
  },
  listBackups(params?: { kind?: 'system' | 'application'; applicationId?: string }) {
    const search = new URLSearchParams();
    if (params?.kind) search.set('kind', params.kind);
    if (params?.applicationId) search.set('applicationId', params.applicationId);
    const qs = search.toString();
    return apiClient.get<BackupListResponse>(`/backups${qs ? `?${qs}` : ''}`);
  },
  runSystemBackup() {
    return apiClient.post<BackupRunResponse>('/backups/system/run', {});
  },
  runApplicationsBackup(applicationId?: string) {
    return apiClient.post<BackupRunResponse>('/backups/applications/run', applicationId ? { applicationId } : {});
  },
  downloadBackup(id: string, fallbackFilename: string): Promise<DownloadResult> {
    return fetchDownload(`/api/v1/backups/${encodeURIComponent(id)}/download`, {}, fallbackFilename);
  },
  deleteBackup(id: string) {
    return apiClient.delete<void>(`/backups/${encodeURIComponent(id)}`);
  },
  restoreBackupRecord(id: string, input: { confirmOverwrite: boolean; password?: string }) {
    return apiClient.post<RestoreConfirmResponse & { restored?: boolean; kind?: string }>(
      `/backups/${encodeURIComponent(id)}/restore`,
      input,
    );
  },
  preflightRestore(file: File, password = '') {
    const form = new FormData();
    form.set('file', file);
    if (password) form.set('password', password);
    return multipart<RestorePreflightResponse>('/backups/restore/preflight', form);
  },
  preflightRestoreByUploadId(uploadId: string, password = '') {
    return apiClient.post<RestorePreflightResponse>('/backups/restore/preflight', { uploadId, password });
  },
  confirmRestoreByUploadId(uploadId: string, password: string, confirmOverwrite: boolean) {
    return apiClient.post<RestoreConfirmResponse>('/backups/restore/confirm', {
      uploadId,
      password,
      confirmOverwrite,
    });
  },
  confirmRestore(file: File, password: string, confirmOverwrite: boolean) {
    const form = new FormData();
    form.set('file', file);
    form.set('password', password);
    form.set('confirmOverwrite', String(confirmOverwrite));
    return multipart<RestoreConfirmResponse>('/backups/restore/confirm', form);
  },
};
