// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearMockPersistedState, installMockApi } from './browser';

const nativeFetch = globalThis.fetch;
const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

describe('round 3 mock routes', () => {
  beforeEach(() => {
    installMockApi();
  });

  afterEach(() => {
    globalThis.fetch = nativeFetch;
    clearMockPersistedState();
    window.sessionStorage.clear();
  });

  it('serves credential secret material for password and private-key credentials', async () => {
    const password = await fetch('/api/v1/credentials/cred-ops-password/secret');
    expect(password.status).toBe(200);
    expect((await password.json()).data).toMatchObject({
      id: 'cred-ops-password',
      type: 'password',
      username: 'ops',
      password: 'mock-password-ops',
    });

    const key = await fetch('/api/v1/credentials/cred-ci-runner/secret');
    const keyBody = await key.json();
    expect(key.status).toBe(200);
    expect(keyBody.data.privateKey).toContain('BEGIN OPENSSH PRIVATE KEY');
    expect(keyBody.data.passphrase).toBe('mock-passphrase');

    expect((await fetch('/api/v1/credentials/missing-credential/secret')).status).toBe(404);
  });

  it('paginates and filters SSH access sessions and attempts', async () => {
    const sessions = await fetch('/api/v1/servers/srv-edge-sgp/ssh-access/sessions?state=all&page=1&pageSize=2');
    const sessionBody = await sessions.json();
    expect(sessions.status).toBe(200);
    expect(sessionBody.data).toMatchObject({ total: 5, page: 1, pageSize: 2, coverage: { state: 'live' } });
    expect(sessionBody.data.items).toHaveLength(2);

    const open = await fetch('/api/v1/servers/srv-edge-sgp/ssh-access/sessions?state=open&pageSize=50');
    const openBody = await open.json();
    expect(openBody.data.items.length).toBeGreaterThan(0);
    expect(openBody.data.items.every((item: { logoutAt?: string }) => !item.logoutAt)).toBe(true);

    const attempts = await fetch('/api/v1/servers/srv-edge-sgp/ssh-access/attempts?user=root&pageSize=50');
    const attemptBody = await attempts.json();
    expect(attempts.status).toBe(200);
    expect(attemptBody.data.items.length).toBeGreaterThan(0);
    expect(attemptBody.data.items.every((item: { user: string }) => item.user === 'root')).toBe(true);
    expect(attemptBody.data.coverage.state).toBe('live');

    expect((await fetch('/api/v1/servers/missing-server/ssh-access/sessions')).status).toBe(404);
  });

  it('lists, creates and revokes gateway service access tokens', async () => {
    const entriesResponse = await fetch('/api/v1/gateway-auth/service-tokens/entries');
    const entriesBody = await entriesResponse.json();
    expect(entriesResponse.status).toBe(200);
    expect(entriesBody.data.items.length).toBeGreaterThan(0);

    const listResponse = await fetch('/api/v1/gateway-auth/service-tokens');
    const listBody = await listResponse.json();
    expect(listResponse.status).toBe(200);
    expect(listBody.data.items[0]).toMatchObject({ domain: 'shop.example.test', status: 'active' });
    expect(listBody.data.items[0].token).toBeUndefined();

    const unknownEntry = await fetch('/api/v1/gateway-auth/service-tokens', jsonInit('POST', { domain: 'unknown.example.test', longTerm: true }));
    expect(unknownEntry.status).toBe(422);
    const badExpiry = await fetch('/api/v1/gateway-auth/service-tokens', jsonInit('POST', { domain: 'api.example.test', longTerm: false, expiresInSeconds: 30 }));
    expect(badExpiry.status).toBe(422);

    const createdResponse = await fetch('/api/v1/gateway-auth/service-tokens', jsonInit('POST', { note: 'deploy hook', domain: 'api.example.test', longTerm: false, expiresInSeconds: 3600 }));
    expect(createdResponse.status).toBe(201);
    const created = (await createdResponse.json()).data;
    expect(created.token.startsWith('smk_')).toBe(true);
    expect(created).toMatchObject({ note: 'deploy hook', domain: 'api.example.test', status: 'active', longTerm: false, entryAvailable: true });

    const revokeResponse = await fetch(`/api/v1/gateway-auth/service-tokens/${created.id}`, { method: 'DELETE' });
    expect(revokeResponse.status).toBe(200);
    expect((await revokeResponse.json()).data).toEqual({ revoked: true });
    const after = await (await fetch('/api/v1/gateway-auth/service-tokens')).json();
    expect(after.data.items.find((item: { id: string }) => item.id === created.id).status).toBe('revoked');
    expect((await fetch('/api/v1/gateway-auth/service-tokens/missing-token', { method: 'DELETE' })).status).toBe(404);
  });

  it('keeps a touched appearance choice across mock reinstalls when persistence is enabled', async () => {
    clearMockPersistedState();
    window.sessionStorage.clear();
    installMockApi({ persist: true });
    const put = await fetch('/api/v1/settings/appearance', jsonInit('PUT', { themeMode: 'light', mica: false, accent: 'teal' }));
    expect(put.status).toBe(200);
    expect((await put.json()).data).toMatchObject({ themeMode: 'light', mica: false, accent: 'teal' });

    // Simulate a full page reload: reinstall resets memory, then restores the snapshot.
    installMockApi({ persist: true });
    const got = await (await fetch('/api/v1/settings/appearance')).json();
    expect(got.data).toMatchObject({ themeMode: 'light', mica: false, accent: 'teal' });
  });

  it('localizes the role-in-use mock error for the Chinese UI', async () => {
    document.documentElement.lang = 'zh-CN';
    const roles = await (await fetch('/api/v1/roles')).json();
    const inUse = roles.data.items.find((role: { userCount: number; builtin: boolean }) => role.userCount > 0 && !role.builtin);
    expect(inUse).toBeTruthy();
    const response = await fetch(`/api/v1/roles/${inUse.id}`, { method: 'DELETE' });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error.code).toBe('role_in_use');
    expect(body.error.message).toContain('该角色');
  });
});
