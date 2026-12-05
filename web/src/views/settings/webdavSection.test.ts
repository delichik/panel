// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settingsApi } from '@/api/settings';
import { errorDialogKey } from '@/components/ui/errorDialog';
import { toastKey } from '@/components/ui/toast';
import { useI18n } from '@/i18n';
import type { RuntimeSettings, RuntimeWebDAVSettings } from '@/types/settings';
import WebDAVSettingsSection from './components/WebDAVSettingsSection.vue';

const mountOptions = {
  global: {
    provide: {
      [toastKey as symbol]: { push: vi.fn(), remove: vi.fn() },
      [errorDialogKey as symbol]: { push: vi.fn(), dismiss: vi.fn() },
    },
  },
};

vi.mock('@/api/settings', () => ({
  settingsApi: {
    updateWebDAV: vi.fn(),
  },
}));

function makeRuntime(webdav: RuntimeWebDAVSettings): RuntimeSettings {
  return {
    listenAddress: '127.0.0.1:8443',
    appDatabase: 'data/app.db',
    metricsDatabase: 'data/metrics.db',
    dataRoot: 'data',
    containerReportIntervalSeconds: 30,
    tokenExpiration: '1d',
    language: 'en',
    logLevel: 'info',
    remoteCommandTimeoutSeconds: 45,
    reconcileTraceEnabled: false,
    branding: { loginTitle: 'Seamark', loginSubtitle: '' },
    certificates: { email: '', dnsPropagationDelaySeconds: 30 },
    panel: { domain: 'localhost', tlsCertificateId: '' },
    agent: { downloadBaseUrl: '', downloadVerifyTls: false, transferTimeoutSeconds: 120 },
    webdav,
    jwtSecretConfigured: true,
  };
}

describe('WebDAVSettingsSection', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    useI18n().setLocale('en');
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('disables direct browser open buttons when WebDAV is disabled and enables them when active', async () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    const view = mount(WebDAVSettingsSection, {
      ...mountOptions,
      props: {
        webdavSettings: {
          enabled: false,
          endpoint: '/webdav/',
          username: 'webdav',
          passwordConfigured: false,
          mounts: [{ id: 'backups', path: '/webdav/backups/', readOnly: true, enabled: true }],
        },
      },
    });

    expect(view.find('[data-testid="webdav-open-root"]').attributes('disabled')).toBeDefined();
    expect(view.find('[data-testid="webdav-open-mount-backups"]').attributes('disabled')).toBeDefined();

    await view.setProps({
      webdavSettings: {
        enabled: true,
        endpoint: '/webdav/',
        username: 'webdav',
        passwordConfigured: true,
        mounts: [{ id: 'backups', path: '/webdav/backups/', readOnly: true, enabled: true }],
      },
    });

    const openRoot = view.find('[data-testid="webdav-open-root"]');
    const openBackups = view.find('[data-testid="webdav-open-mount-backups"]');
    expect(openRoot.attributes('disabled')).toBeUndefined();
    expect(openBackups.attributes('disabled')).toBeUndefined();

    await openRoot.trigger('click');
    await openBackups.trigger('click');
    expect(openSpy).toHaveBeenNthCalledWith(1, `${window.location.origin}/webdav/`, '_blank', 'noopener,noreferrer');
    expect(openSpy).toHaveBeenNthCalledWith(2, `${window.location.origin}/webdav/backups/`, '_blank', 'noopener,noreferrer');
  });

  it('submits credentials to PUT /settings/runtime/webdav and toggles mounts independently', async () => {
    const updated = makeRuntime({
      enabled: true,
      endpoint: '/webdav/',
      username: 'nas-user',
      passwordConfigured: true,
      mounts: [{ id: 'backups', path: '/webdav/backups/', readOnly: true, enabled: false }],
    });
    vi.mocked(settingsApi.updateWebDAV).mockResolvedValue(updated);

    const view = mount(WebDAVSettingsSection, {
      ...mountOptions,
      props: {
        webdavSettings: {
          enabled: false,
          endpoint: '/webdav/',
          username: 'webdav',
          passwordConfigured: false,
          mounts: [{ id: 'backups', path: '/webdav/backups/', readOnly: true, enabled: true }],
        },
      },
    });

    const switches = view.findAll('[role="switch"]');
    await switches[0]!.trigger('click');

    const inputs = view.findAll('input');
    await inputs[0]!.setValue('nas-user');
    await inputs[1]!.setValue('super-strong-pass');

    const saveButton = view.findAll('button').find((btn) => btn.text() === 'Save')!;
    await saveButton.trigger('click');
    await flushPromises();

    expect(settingsApi.updateWebDAV).toHaveBeenCalledWith({
      enabled: true,
      username: 'nas-user',
      password: 'super-strong-pass',
    });
    expect(view.emitted('updated')?.[0]).toEqual([updated]);

    // Toggling the backups mount calls updateWebDAV with mounts payload only.
    vi.mocked(settingsApi.updateWebDAV).mockClear();
    await switches[1]!.trigger('click');
    await flushPromises();

    expect(settingsApi.updateWebDAV).toHaveBeenCalledWith({
      mounts: [{ id: 'backups', enabled: false }],
    });
  });
});
