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

const toastPush = vi.fn();
const errorDialogPush = vi.fn();

const mountOptions = {
  global: {
    provide: {
      [toastKey as symbol]: { push: toastPush, remove: vi.fn() },
      [errorDialogKey as symbol]: { push: errorDialogPush, dismiss: vi.fn() },
    },
  },
};

vi.mock('@/api/settings', () => ({
  settingsApi: {
    updateWebDAV: vi.fn(),
  },
}));

function enableAutoSaveTimers() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
}

async function advanceAutoSave(ms = 500) {
  await vi.advanceTimersByTimeAsync(ms);
  await flushPromises();
}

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
    vi.useRealTimers();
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

    // InfoBar renders body text via default slot (not ignored :message attribute).
    expect(view.text()).toContain('HTTP Basic Auth');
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

  it('auto-saves service config and mount toggles after 500ms without a section Save button, and saves password explicitly', async () => {
    enableAutoSaveTimers();
    const updatedPassword = makeRuntime({
      enabled: true,
      endpoint: '/webdav/',
      username: 'nas-user',
      passwordConfigured: true,
      mounts: [{ id: 'backups', path: '/webdav/backups/', readOnly: true, enabled: true }],
    });
    const updatedMount = makeRuntime({
      enabled: true,
      endpoint: '/webdav/',
      username: 'nas-user',
      passwordConfigured: true,
      mounts: [{ id: 'backups', path: '/webdav/backups/', readOnly: true, enabled: false }],
    });
    vi.mocked(settingsApi.updateWebDAV)
      .mockResolvedValueOnce(updatedPassword)
      .mockResolvedValueOnce(updatedMount);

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

    // No generic section Save button; password row keeps explicit Save password action.
    expect(view.findAll('button').some((btn) => btn.text() === 'Save')).toBe(false);

    // Toggling enabled before password is configured blocks auto-save locally as invalid.
    const switches = view.findAll('[role="switch"]');
    await switches[0]!.trigger('click');
    await advanceAutoSave();
    expect(settingsApi.updateWebDAV).not.toHaveBeenCalled();
    expect(view.find('[data-autosave-status]').attributes('data-autosave-state')).toBe('invalid');

    const inputs = view.findAll('input');
    await inputs[0]!.setValue('nas-user');
    await inputs[1]!.setValue('super-strong-pass');

    const savePasswordBtn = view.findAll('button').find((btn) => btn.text() === useI18n().t('settingsPage.savePassword'))!;
    await savePasswordBtn.trigger('click');
    await flushPromises();

    expect(settingsApi.updateWebDAV).toHaveBeenCalledWith({
      password: 'super-strong-pass',
      enabled: true,
      username: 'nas-user',
    });
    expect(view.emitted('updated')?.[0]).toEqual([updatedPassword]);

    // Sync props to reflect persisted passwordConfigured=true, then toggle backups mount.
    await view.setProps({ webdavSettings: updatedPassword.webdav });
    vi.mocked(settingsApi.updateWebDAV).mockClear();
    toastPush.mockClear();

    await switches[1]!.trigger('click');
    expect(settingsApi.updateWebDAV).not.toHaveBeenCalled();
    await advanceAutoSave();

    expect(settingsApi.updateWebDAV).toHaveBeenCalledWith({
      mounts: [{ id: 'backups', enabled: false }],
    });
    expect(toastPush).not.toHaveBeenCalled();
  });
});
