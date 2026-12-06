// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settingsApi } from '@/api/settings';
import { errorDialogKey } from '@/components/ui/errorDialog';
import { toastKey } from '@/components/ui/toast';
import { useI18n } from '@/i18n';
import type { RuntimeBackupSettings, RuntimeSettings } from '@/types/settings';
import BackupSettingsSection from './components/BackupSettingsSection.vue';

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
    listBackups: vi.fn(),
    updateBackup: vi.fn(),
    runSystemBackup: vi.fn(),
    runApplicationsBackup: vi.fn(),
    downloadBackup: vi.fn(),
    deleteBackup: vi.fn(),
    restoreBackupRecord: vi.fn(),
    preflightRestore: vi.fn(),
    preflightRestoreByUploadId: vi.fn(),
    confirmRestore: vi.fn(),
    confirmRestoreByUploadId: vi.fn(),
  },
}));

function enableAutoSaveTimers() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
}

async function advanceAutoSave(ms = 500) {
  await vi.advanceTimersByTimeAsync(ms);
  await flushPromises();
}

function makeRuntime(backup: RuntimeBackupSettings): RuntimeSettings {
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
    backup,
    jwtSecretConfigured: true,
  };
}

describe('BackupSettingsSection', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    useI18n().setLocale('en');
    vi.clearAllMocks();
    vi.mocked(settingsApi.listBackups).mockResolvedValue({ items: [], totalBytes: 0 });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('auto-saves backup policy changes after 500ms without a section Save button and shows AutoSaveStatus', async () => {
    enableAutoSaveTimers();
    const updated = makeRuntime({
      systemEnabled: true,
      appsEnabled: false,
      scheduleTime: '03:00',
      retentionCount: 14,
      includeMetrics: false,
      includeLogs: false,
      passwordConfigured: true,
    });
    vi.mocked(settingsApi.updateBackup).mockResolvedValue(updated);

    const view = mount(BackupSettingsSection, {
      ...mountOptions,
      props: {
        backupSettings: {
          systemEnabled: false,
          appsEnabled: false,
          scheduleTime: '03:00',
          retentionCount: 7,
          includeMetrics: false,
          includeLogs: false,
          passwordConfigured: true,
        },
      },
    });
    await flushPromises();

    expect(view.findAll('button').some((btn) => btn.text() === 'Save')).toBe(false);

    const switches = view.findAll('[role="switch"]');
    await switches[0]!.trigger('click');
    const retention = view.find<HTMLInputElement>('[role="spinbutton"]');
    await retention.setValue('14');
    await retention.trigger('change');

    expect(settingsApi.updateBackup).not.toHaveBeenCalled();
    await advanceAutoSave();

    expect(settingsApi.updateBackup).toHaveBeenCalledWith(expect.objectContaining({
      systemEnabled: true,
      appsEnabled: false,
      retentionCount: 14,
      includeMetrics: false,
      includeLogs: false,
    }));
    expect(view.find('[data-autosave-status]').attributes('data-autosave-state')).toBe('saved');
    expect(toastPush).not.toHaveBeenCalled();
  });

  it('shows repository load failure in-place without opening the global error dialog', async () => {
    vi.mocked(settingsApi.listBackups).mockRejectedValueOnce(new Error('disk offline'));

    const view = mount(BackupSettingsSection, {
      ...mountOptions,
      props: {
        backupSettings: {
          systemEnabled: false,
          appsEnabled: false,
          scheduleTime: '03:00',
          retentionCount: 7,
          includeMetrics: false,
          includeLogs: false,
          passwordConfigured: false,
        },
      },
    });
    await flushPromises();

    expect(errorDialogPush).not.toHaveBeenCalled();
    expect(view.text()).toContain('disk offline');
    // Warning InfoBar renders its hint copy in default slot.
    expect(view.text()).toContain('encryption password');
  });
});
