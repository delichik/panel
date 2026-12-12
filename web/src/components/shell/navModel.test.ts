import { describe, expect, it } from 'vitest';
import { activeNavKey, navGroups, visibleNavGroups } from './navModel';

describe('navModel system and observability entries', () => {
  it('exposes system group with events, logs, backups, webdav, access, and settings entries', () => {
    const systemGroup = navGroups.find((group) => group.key === 'system');
    expect(systemGroup?.titleKey).toBe('layout.nav.system');
    expect(systemGroup?.items.some((item) => item.key === 'credentials' && item.permission === 'credentials.view')).toBe(true);
    const items = navGroups.flatMap((group) => group.items);
    expect(items.find(item => item.key === 'events')).toMatchObject({ titleKey: 'routes.events.title', to: '/events' });
    expect(items.find(item => item.key === 'logs')).toMatchObject({ titleKey: 'routes.logs.title', to: '/logs' });
    expect(items.find(item => item.key === 'credentials')).toMatchObject({ titleKey: 'routes.credentials.title', to: '/credentials' });
    expect(items.find(item => item.key === 'backups')).toMatchObject({ titleKey: 'routes.backups.title', to: '/backups' });
    expect(items.find(item => item.key === 'webdav')).toMatchObject({ titleKey: 'routes.webdav.title', to: '/webdav' });
    expect(items.find(item => item.key === 'registries')).toMatchObject({ titleKey: 'routes.registries.title', to: '/applications/registries', permission: 'registries.view' });
    expect(items.some(item => ['operations', 'tasks'].includes(item.key))).toBe(false);
    expect(activeNavKey('/applications/registries')).toBe('registries');
    expect(activeNavKey('/events')).toBe('events');
    expect(activeNavKey('/logs')).toBe('logs');
    expect(activeNavKey('/backups')).toBe('backups');
    expect(activeNavKey('/webdav')).toBe('webdav');
  });

  it('shows backups when any of backups.export, backups.restore, or settings.manage is granted', () => {
    for (const perm of ['backups.export', 'backups.restore', 'settings.manage']) {
      const visible = visibleNavGroups((key) => key === perm).flatMap((group) => group.items);
      expect(visible.some((item) => item.key === 'backups')).toBe(true);
    }
    const denied = visibleNavGroups((key) => key === 'events.view').flatMap((group) => group.items);
    expect(denied.some((item) => item.key === 'backups')).toBe(false);
    expect(denied.some((item) => item.key === 'webdav')).toBe(false);
  });
});
