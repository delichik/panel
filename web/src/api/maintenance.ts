import { fetchJson } from './client';
import type { MaintenanceSession, MaintenanceStatus } from '@/types/maintenance';

const TOKEN_KEY = 'panel.maintenance.restore.token';

function token() {
  return sessionStorage.getItem(TOKEN_KEY) || '';
}

function headers(json = false): HeadersInit {
  return {
    Accept: 'application/json',
    ...(json ? { 'Content-Type': 'application/json' } : {}),
    ...(token() ? { Authorization: `Bearer ${token()}` } : {}),
  };
}

/**
 * Restore maintenance requests use their own isolated maintenance session token
 * so a 401 never signs out the normal panel session.
 */
async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  return fetchJson<T>(`/api/v1${path}`, {
    method,
    headers: headers(body !== undefined),
    body,
    triggerUnauthorized: false,
  });
}

export const maintenanceApi = {
  storedToken() {
    return token();
  },
  async login(username: string, password: string) {
    const session = await request<MaintenanceSession>('POST', '/auth/login', { username, password });
    sessionStorage.setItem(TOKEN_KEY, session.token);
    return session;
  },
  async logout() {
    try {
      if (token()) await request<void>('POST', '/auth/logout');
    } finally {
      sessionStorage.removeItem(TOKEN_KEY);
    }
  },
  restoreStatus() {
    return request<MaintenanceStatus>('GET', '/restore/status');
  },
  submitRestorePassword(status: MaintenanceStatus, password: string) {
    return request<MaintenanceStatus>('POST', '/restore/password', {
      expectedRevision: status.revision,
      clientOperationId: `restore-password-${Date.now()}`,
      password,
    });
  },
  retryRestore(status: MaintenanceStatus) {
    return request<MaintenanceStatus>('POST', '/restore/retry', {
      expectedRevision: status.revision,
      clientOperationId: `restore-retry-${Date.now()}`,
    });
  },
  clearRestorePending(status: MaintenanceStatus) {
    return request<MaintenanceStatus>('POST', '/restore/clear-pending', {
      expectedRevision: status.revision,
      clientOperationId: `restore-clear-${Date.now()}`,
    });
  },
};