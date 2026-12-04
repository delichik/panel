<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { ApiError } from '@/api/client';
import { settingsApi } from '@/api/settings';
import { saveBlobDownload } from '@/api/download';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import { useSuccessToast } from '@/components/ui/toast';
import { useErrorDialog } from '@/components/ui/errorDialog';
import Badge from '@/components/ui/Badge.vue';
import Button from '@/components/ui/Button.vue';
import Checkbox from '@/components/ui/Checkbox.vue';
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import FileUploadButton from '@/components/ui/FileUploadButton.vue';
import Input from '@/components/ui/Input.vue';
import Switch from '@/components/ui/Switch.vue';
import InfoBar from '@/components/patterns/InfoBar.vue';
import SettingsCard from '@/components/patterns/SettingsCard.vue';
import SettingsSection from '@/components/patterns/SettingsSection.vue';
import { ClipboardList, DatabaseBackup, Download, RefreshCcw, RotateCcw, Trash2, UploadCloud } from '@/icons';
import type { BackupRecordItem, RestorePreflightResponse, RuntimeBackupSettings, RuntimeSettings } from '@/types/settings';
import { formatDateTime, localTimeOfDayToUtc, utcTimeOfDayToLocal } from '@/utils/datetime';

function resolveApiErrorMessage(err: unknown, fallback: string) {
  return err instanceof Error && err.message ? err.message : fallback;
}

const props = defineProps<{
  backupSettings?: RuntimeBackupSettings;
}>();

const emit = defineEmits<{
  (e: 'updated', settings: RuntimeSettings): void;
}>();

const { t } = useI18n();
const session = useSessionStore();
const notifySuccess = useSuccessToast();
const notifyError = useErrorDialog();

const canManageSettings = computed(() => !session.ready || session.can('settings.manage'));
const canExportBackups = computed(() => !session.ready || session.can('backups.export'));
const canRestoreBackups = computed(() => !session.ready || session.can('backups.restore'));

const form = reactive({
  systemEnabled: false,
  appsEnabled: false,
  scheduleTimeLocal: '03:00',
  retentionCount: '7',
  includeMetrics: false,
  includeLogs: false,
  passwordInput: '',
  webdavEnabled: false,
  webdavUsername: 'backup',
  webdavPasswordInput: '',
});

const savingConfig = ref(false);
const savingPassword = ref(false);
const savingWebDAV = ref(false);
const runningSystem = ref(false);
const runningApps = ref(false);

const records = ref<BackupRecordItem[]>([]);
const totalBytes = ref(0);
const loadingRecords = ref(false);
const kindFilter = ref<'all' | 'system' | 'application'>('all');
const busyRecordId = ref<string | null>(null);

const deleteTarget = ref<BackupRecordItem | null>(null);
const restoreRecordTarget = ref<BackupRecordItem | null>(null);
const restoreRecordPassword = ref('');
const restoreRecordConfirm = ref(false);
const restoringRecord = ref(false);

const uploadFile = ref<File | null>(null);
const uploadId = ref('');
const uploadPassword = ref('');
const uploadPreflight = ref<RestorePreflightResponse | null>(null);
const uploadConfirm = ref(false);
const uploadPreflighting = ref(false);
const uploadConfirming = ref(false);
const uploadNeedsPassword = ref(false);
const uploadConfirmDialogOpen = ref(false);

const restoreRestarting = ref(false);
const restorePendingManual = ref(false);
let restoreProbeTimer: number | null = null;

const passwordConfigured = computed(() => Boolean(props.backupSettings?.passwordConfigured));
const webdavPasswordConfigured = computed(() => Boolean(props.backupSettings?.webdavPasswordConfigured));
const webdavUrl = computed(() => {
  if (typeof window === 'undefined') return '/webdav/backups/';
  return `${window.location.origin}/webdav/backups/`;
});

const filteredRecords = computed(() => {
  if (kindFilter.value === 'all') return records.value;
  return records.value.filter((item) => item.kind === kindFilter.value);
});

function syncFromProps(cfg?: RuntimeBackupSettings) {
  if (!cfg) return;
  form.systemEnabled = Boolean(cfg.systemEnabled);
  form.appsEnabled = Boolean(cfg.appsEnabled);
  form.scheduleTimeLocal = utcTimeOfDayToLocal(cfg.scheduleTime || '03:00');
  form.retentionCount = String(cfg.retentionCount || 7);
  form.includeMetrics = Boolean(cfg.includeMetrics);
  form.includeLogs = Boolean(cfg.includeLogs);
  form.webdavEnabled = Boolean(cfg.webdavEnabled);
  form.webdavUsername = cfg.webdavUsername || 'backup';
}

watch(
  () => props.backupSettings,
  (next) => syncFromProps(next),
  { immediate: true, deep: true },
);

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

async function loadBackups() {
  if (!canExportBackups.value) return;
  loadingRecords.value = true;
  try {
    const resp = await settingsApi.listBackups();
    records.value = resp.items ?? [];
    totalBytes.value = resp.totalBytes ?? 0;
  } catch (err) {
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupLoadFailed')));
  } finally {
    loadingRecords.value = false;
  }
}

async function savePolicy() {
  if (!canManageSettings.value) return;
  const retention = Number.parseInt(form.retentionCount, 10);
  if (Number.isNaN(retention) || retention < 1 || retention > 365) {
    notifyError(t('settingsPage.backupRetentionInvalid'));
    return;
  }
  savingConfig.value = true;
  try {
    const updated = await settingsApi.updateBackup({
      systemEnabled: form.systemEnabled,
      appsEnabled: form.appsEnabled,
      scheduleTime: localTimeOfDayToUtc(form.scheduleTimeLocal || '03:00'),
      retentionCount: retention,
      includeMetrics: form.includeMetrics,
      includeLogs: form.includeLogs,
    });
    emit('updated', updated);
    notifySuccess(t('settingsPage.backupPolicySaved'));
  } catch (err) {
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupSaveFailed')));
  } finally {
    savingConfig.value = false;
  }
}

async function savePassword() {
  if (!canManageSettings.value || !form.passwordInput.trim()) return;
  savingPassword.value = true;
  try {
    const updated = await settingsApi.updateBackup({
      password: form.passwordInput,
    });
    form.passwordInput = '';
    emit('updated', updated);
    notifySuccess(t('settingsPage.backupPasswordSaved'));
  } catch (err) {
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupSaveFailed')));
  } finally {
    savingPassword.value = false;
  }
}

async function saveWebDAV() {
  if (!canManageSettings.value) return;
  savingWebDAV.value = true;
  try {
    const updated = await settingsApi.updateBackup({
      webdavEnabled: form.webdavEnabled,
      webdavUsername: form.webdavUsername.trim(),
      ...(form.webdavPasswordInput.trim() ? { webdavPassword: form.webdavPasswordInput } : {}),
    });
    form.webdavPasswordInput = '';
    emit('updated', updated);
    notifySuccess(t('settingsPage.backupWebDAVSaved'));
  } catch (err) {
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupSaveFailed')));
  } finally {
    savingWebDAV.value = false;
  }
}

function generateWebDAVPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^*';
  const arr = new Uint32Array(20);
  crypto.getRandomValues(arr);
  form.webdavPasswordInput = Array.from(arr, (n) => chars[n % chars.length]).join('');
}

async function copyText(text: string, message: string) {
  try {
    await navigator.clipboard.writeText(text);
    notifySuccess(message);
  } catch {
    notifyError(t('common.copyFailed'));
  }
}

async function runSystemBackupNow() {
  runningSystem.value = true;
  try {
    await settingsApi.runSystemBackup();
    notifySuccess(t('settingsPage.backupTaskStarted'));
    window.setTimeout(() => void loadBackups(), 2500);
  } catch (err) {
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupRunFailed')));
  } finally {
    runningSystem.value = false;
  }
}

async function runAppsBackupNow() {
  runningApps.value = true;
  try {
    await settingsApi.runApplicationsBackup();
    notifySuccess(t('settingsPage.backupAppsTaskStarted'));
    window.setTimeout(() => void loadBackups(), 3000);
  } catch (err) {
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupRunFailed')));
  } finally {
    runningApps.value = false;
  }
}

async function downloadRecord(item: BackupRecordItem) {
  busyRecordId.value = item.id;
  try {
    const result = await settingsApi.downloadBackup(item.id, item.filename);
    saveBlobDownload(result);
  } catch (err) {
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupDownloadFailed')));
  } finally {
    busyRecordId.value = null;
  }
}

async function confirmDeleteRecord() {
  if (!deleteTarget.value) return;
  const target = deleteTarget.value;
  busyRecordId.value = target.id;
  try {
    await settingsApi.deleteBackup(target.id);
    deleteTarget.value = null;
    notifySuccess(t('settingsPage.backupDeleted'));
    await loadBackups();
  } catch (err) {
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupDeleteFailed')));
  } finally {
    busyRecordId.value = null;
  }
}

function openRestoreRecordDialog(item: BackupRecordItem) {
  restoreRecordTarget.value = item;
  restoreRecordPassword.value = '';
  restoreRecordConfirm.value = false;
}

async function executeRestoreRecord() {
  if (!restoreRecordTarget.value || !restoreRecordConfirm.value) return;
  const target = restoreRecordTarget.value;
  restoringRecord.value = true;
  try {
    const res = await settingsApi.restoreBackupRecord(target.id, {
      confirmOverwrite: true,
      ...(restoreRecordPassword.value.trim() ? { password: restoreRecordPassword.value } : {}),
    });
    restoreRecordTarget.value = null;
    if (target.kind === 'application') {
      notifySuccess(t('settingsPage.backupAppRestored'));
      return;
    }
    handleSystemRestoreStarted(Boolean(res.restartSupported));
  } catch (err) {
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupRestoreFailed')));
  } finally {
    restoringRecord.value = false;
  }
}

function handleSystemRestoreStarted(restartSupported: boolean) {
  if (restartSupported) {
    restoreRestarting.value = true;
    restorePendingManual.value = false;
    startRestoreMaintenanceProbe();
  } else {
    restoreRestarting.value = false;
    restorePendingManual.value = true;
  }
}

function startRestoreMaintenanceProbe() {
  if (restoreProbeTimer !== null) {
    window.clearTimeout(restoreProbeTimer);
  }
  const probe = async () => {
    try {
      const res = await fetch('/api/v1/restore/status', { cache: 'no-store' });
      // 401 means RestoreApp is up and waiting for maintenance login.
      if (res.status === 401 || res.ok) {
        window.location.href = '/maintenance/restore';
        return;
      }
    } catch {
      // Restarting into RestoreApp.
    }
    restoreProbeTimer = window.setTimeout(probe, 1500);
  };
  restoreProbeTimer = window.setTimeout(probe, 1800);
}

async function handleUploadRestoreFile(value: File | File[]) {
  const file = Array.isArray(value) ? value[0] : value;
  if (!file) return;
  uploadFile.value = file;
  uploadId.value = '';
  uploadPreflight.value = null;
  uploadConfirm.value = false;
  uploadNeedsPassword.value = false;
  uploadPreflighting.value = true;
  try {
    const resp = await settingsApi.preflightRestore(file, uploadPassword.value);
    uploadPreflight.value = resp;
    uploadId.value = resp.uploadId || '';
  } catch (err) {
    if (err instanceof ApiError && (err.code === 'restore_password_required' || err.code === 'restore_password_invalid')) {
      uploadNeedsPassword.value = true;
    }
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupPreflightFailed')));
  } finally {
    uploadPreflighting.value = false;
  }
}

async function recheckUploadPreflight() {
  if (!uploadFile.value) return;
  uploadPreflighting.value = true;
  try {
    const resp = uploadId.value
      ? await settingsApi.preflightRestoreByUploadId(uploadId.value, uploadPassword.value)
      : await settingsApi.preflightRestore(uploadFile.value, uploadPassword.value);
    uploadPreflight.value = resp;
    uploadId.value = resp.uploadId || uploadId.value;
    uploadNeedsPassword.value = false;
  } catch (err) {
    if (err instanceof ApiError && (err.code === 'restore_password_required' || err.code === 'restore_password_invalid')) {
      uploadNeedsPassword.value = true;
    }
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupPreflightFailed')));
  } finally {
    uploadPreflighting.value = false;
  }
}

async function confirmUploadRestore() {
  if (!uploadPreflight.value || !uploadConfirm.value) return;
  uploadConfirming.value = true;
  try {
    const resp = uploadId.value
      ? await settingsApi.confirmRestoreByUploadId(uploadId.value, uploadPassword.value, true)
      : await settingsApi.confirmRestore(uploadFile.value!, uploadPassword.value, true);
    uploadConfirmDialogOpen.value = false;
    handleSystemRestoreStarted(Boolean(resp.restartSupported));
  } catch (err) {
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupRestoreFailed')));
  } finally {
    uploadConfirming.value = false;
  }
}

onMounted(() => {
  void loadBackups();
});

onBeforeUnmount(() => {
  if (restoreProbeTimer !== null) {
    window.clearTimeout(restoreProbeTimer);
    restoreProbeTimer = null;
  }
});
</script>

<template>
  <div class="grid gap-6">
    <InfoBar
      v-if="!passwordConfigured"
      tone="warning"
      :title="t('settingsPage.backupPasswordMissingTitle')"
      :message="t('settingsPage.backupPasswordMissingHint')"
    />

    <InfoBar
      v-if="restoreRestarting || restorePendingManual"
      tone="warning"
      :title="restoreRestarting ? t('settingsPage.restartingHint') : t('settingsPage.pendingHint')"
    />

    <!-- 1. Encryption password & Backup policy -->
    <SettingsSection v-if="canManageSettings" :title="t('settingsPage.backupPolicyTitle')" :description="t('settingsPage.backupPolicyDescription')">
      <SettingsCard :title="t('settingsPage.backupEncryptionPassword')" :description="t('settingsPage.backupEncryptionPasswordHint')">
        <template #control>
          <div class="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
            <Badge :tone="passwordConfigured ? 'success' : 'warning'">
              {{ passwordConfigured ? t('settingsPage.configured') : t('settingsPage.notConfigured') }}
            </Badge>
            <Input
              v-model="form.passwordInput"
              class="w-full sm:w-56"
              type="password"
              autocomplete="new-password"
              :placeholder="passwordConfigured ? t('settingsPage.backupPasswordReplacePlaceholder') : t('settingsPage.backupPasswordPlaceholder')"
            />
            <Button variant="primary" :loading="savingPassword" :disabled="!form.passwordInput.trim()" @click="savePassword">
              {{ t('settingsPage.savePassword') }}
            </Button>
          </div>
        </template>
      </SettingsCard>

      <SettingsCard :title="t('settingsPage.backupSystemScheduled')" :description="t('settingsPage.backupSystemScheduledHint')">
        <template #control>
          <Switch v-model="form.systemEnabled" :label="t('settingsPage.backupSystemScheduled')" />
        </template>
      </SettingsCard>

      <SettingsCard :title="t('settingsPage.backupAppsEnabled')" :description="t('settingsPage.backupAppsEnabledHint')">
        <template #control>
          <Switch v-model="form.appsEnabled" :label="t('settingsPage.backupAppsEnabled')" />
        </template>
      </SettingsCard>

      <SettingsCard :title="t('settingsPage.backupScheduleTime')" :description="t('settingsPage.backupScheduleTimeHint')">
        <template #control>
          <Input v-model="form.scheduleTimeLocal" type="time" class="w-full sm:w-36" />
        </template>
      </SettingsCard>

      <SettingsCard :title="t('settingsPage.backupRetentionCount')" :description="t('settingsPage.backupRetentionCountHint')">
        <template #control>
          <Input v-model="form.retentionCount" type="number" min="1" max="365" class="w-full sm:w-28" />
        </template>
      </SettingsCard>

      <SettingsCard :title="t('settingsPage.backupIncludeMetrics')" :description="t('settingsPage.backupIncludeMetricsHint')">
        <template #control>
          <Switch v-model="form.includeMetrics" :label="t('settingsPage.backupIncludeMetrics')" />
        </template>
      </SettingsCard>

      <SettingsCard :title="t('settingsPage.backupIncludeLogs')" :description="t('settingsPage.backupIncludeLogsHint')">
        <template #control>
          <Switch v-model="form.includeLogs" :label="t('settingsPage.backupIncludeLogs')" />
        </template>
      </SettingsCard>

      <template #footer>
        <div class="flex w-full flex-wrap items-center justify-between gap-2">
          <span v-if="backupSettings?.lastRunAt" class="text-caption text-muted-foreground">
            {{ t('settingsPage.backupLastRun', { time: formatDateTime(backupSettings.lastRunAt), status: backupSettings.lastRunStatus || '-' }) }}
            <template v-if="backupSettings.lastRunSummary"> · {{ backupSettings.lastRunSummary }}</template>
          </span>
          <Button variant="primary" :loading="savingConfig" @click="savePolicy">
            {{ t('common.save') }}
          </Button>
        </div>
      </template>
    </SettingsSection>

    <!-- 2. Read-only WebDAV pull -->
    <SettingsSection v-if="canManageSettings" :title="t('settingsPage.backupWebDAVTitle')" :description="t('settingsPage.backupWebDAVDescription')">
      <SettingsCard :title="t('settingsPage.backupWebDAVEnabled')" :description="t('settingsPage.backupWebDAVEnabledHint')">
        <template #control>
          <Switch v-model="form.webdavEnabled" :label="t('settingsPage.backupWebDAVEnabled')" />
        </template>
      </SettingsCard>

      <SettingsCard :title="t('settingsPage.backupWebDAVEndpoint')" :description="t('settingsPage.backupWebDAVEndpointHint')">
        <template #control>
          <div class="flex w-full items-center gap-2 sm:w-auto">
            <code class="truncate rounded-control border border-divider bg-surface-subtle px-2.5 py-1.5 text-caption text-foreground">{{ webdavUrl }}</code>
            <Button variant="secondary" @click="copyText(webdavUrl, t('settingsPage.backupWebDAVUrlCopied'))">
              <ClipboardList />{{ t('common.copy') }}
            </Button>
          </div>
        </template>
      </SettingsCard>

      <SettingsCard :title="t('settingsPage.backupWebDAVUsername')">
        <template #control>
          <Input v-model="form.webdavUsername" class="w-full sm:w-56" autocomplete="off" />
        </template>
      </SettingsCard>

      <SettingsCard :title="t('settingsPage.backupWebDAVPassword')" :description="t('settingsPage.backupWebDAVPasswordHint')">
        <template #control>
          <div class="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
            <Badge :tone="webdavPasswordConfigured ? 'success' : 'neutral'">
              {{ webdavPasswordConfigured ? t('settingsPage.configured') : t('settingsPage.notConfigured') }}
            </Badge>
            <Input
              v-model="form.webdavPasswordInput"
              class="w-full sm:w-56"
              type="text"
              autocomplete="new-password"
              :placeholder="webdavPasswordConfigured ? t('settingsPage.backupPasswordReplacePlaceholder') : t('settingsPage.backupWebDAVPasswordPlaceholder')"
            />
            <Button variant="secondary" @click="generateWebDAVPassword">{{ t('settingsPage.generatePassword') }}</Button>
          </div>
        </template>
      </SettingsCard>

      <template #footer>
        <Button variant="primary" :loading="savingWebDAV" @click="saveWebDAV">
          {{ t('common.save') }}
        </Button>
      </template>
    </SettingsSection>

    <!-- 3. Local Backup Repository -->
    <SettingsSection v-if="canExportBackups" :title="t('settingsPage.backupRepoTitle')" :description="t('settingsPage.backupRepoDescription', { size: formatBytes(totalBytes), count: records.length })">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-1.5">
          <Button size="sm" :variant="kindFilter === 'all' ? 'primary' : 'secondary'" @click="kindFilter = 'all'">
            {{ t('common.all') }}
          </Button>
          <Button size="sm" :variant="kindFilter === 'system' ? 'primary' : 'secondary'" @click="kindFilter = 'system'">
            {{ t('settingsPage.backupKindSystem') }}
          </Button>
          <Button size="sm" :variant="kindFilter === 'application' ? 'primary' : 'secondary'" @click="kindFilter = 'application'">
            {{ t('settingsPage.backupKindApplication') }}
          </Button>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="secondary" :loading="loadingRecords" @click="loadBackups">
            <RefreshCcw />{{ t('common.refresh') }}
          </Button>
          <Button variant="primary" :disabled="!passwordConfigured" :loading="runningSystem" @click="runSystemBackupNow">
            <DatabaseBackup />{{ t('settingsPage.backupRunSystemNow') }}
          </Button>
          <Button variant="secondary" :disabled="!passwordConfigured || !form.appsEnabled" :loading="runningApps" @click="runAppsBackupNow">
            <DatabaseBackup />{{ t('settingsPage.backupRunAppsNow') }}
          </Button>
        </div>
      </div>

      <div v-if="filteredRecords.length === 0" class="rounded-overlay border border-card-stroke bg-surface p-6">
        <EmptyState :title="t('settingsPage.backupRepoEmptyTitle')" :description="t('settingsPage.backupRepoEmptyDescription')" />
      </div>

      <div v-else class="grid gap-2">
        <div
          v-for="item in filteredRecords"
          :key="item.id"
          class="flex flex-wrap items-center justify-between gap-3 rounded-overlay border border-card-stroke bg-surface px-4 py-3"
        >
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <Badge :tone="item.kind === 'system' ? 'info' : 'neutral'">
                {{ item.kind === 'system' ? t('settingsPage.backupKindSystem') : t('settingsPage.backupKindApplication') }}
              </Badge>
              <strong class="truncate text-body-strong text-foreground">
                {{ item.kind === 'application' ? (item.applicationName || item.applicationId) : item.filename }}
              </strong>
              <Badge tone="neutral">{{ item.trigger === 'scheduled' ? t('settingsPage.backupTriggerScheduled') : t('settingsPage.backupTriggerManual') }}</Badge>
            </div>
            <div class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted-foreground">
              <span>{{ formatDateTime(item.createdAt) }}</span>
              <span>{{ formatBytes(item.sizeBytes) }}</span>
              <span v-if="item.kind === 'application' && item.serverName">{{ item.serverName }}</span>
              <span class="truncate font-mono">{{ item.relativePath }}</span>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant="secondary" :loading="busyRecordId === item.id" @click="downloadRecord(item)">
              <Download />{{ t('common.download') }}
            </Button>
            <Button v-if="canRestoreBackups" size="sm" variant="secondary" @click="openRestoreRecordDialog(item)">
              <RotateCcw />{{ t('settingsPage.restoreAction') }}
            </Button>
            <Button size="sm" variant="danger" :disabled="busyRecordId === item.id" @click="deleteTarget = item">
              <Trash2 />{{ t('common.delete') }}
            </Button>
          </div>
        </div>
      </div>
    </SettingsSection>

    <!-- 4. Upload external archive to restore -->
    <SettingsSection v-if="canRestoreBackups" :title="t('settingsPage.restore')" :description="t('settingsPage.restoreUploadDescription')">
      <SettingsCard :title="t('settingsPage.backupPassword')">
        <template #control>
          <div class="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
            <Input v-model="uploadPassword" :aria-label="t('settingsPage.backupPassword')" class="w-full sm:w-64" type="password" />
            <Button v-if="uploadFile && (uploadNeedsPassword || !uploadPreflight)" variant="secondary" :loading="uploadPreflighting" @click="recheckUploadPreflight">
              {{ t('settingsPage.recheckRestoreFile') }}
            </Button>
          </div>
        </template>
      </SettingsCard>

      <SettingsCard stacked>
        <template #control>
          <div class="grid w-full gap-3">
            <FileUploadButton
              accept=".panel-backup,application/octet-stream"
              :loading="uploadPreflighting"
              :label="uploadFile ? uploadFile.name : t('settingsPage.selectRestoreFile')"
              @change="handleUploadRestoreFile"
            />
            <div v-if="uploadPreflight" class="rounded-control bg-muted p-3 text-sm">
              {{ t('settingsPage.restoreManifest', { version: uploadPreflight.manifest.panelVersion, count: uploadPreflight.manifest.files.length }) }}
            </div>
          </div>
        </template>
      </SettingsCard>

      <SettingsCard>
        <Checkbox v-model="uploadConfirm" :label="t('settingsPage.confirmRestoreOverwrite')" class="rounded-control border border-warning-border bg-warning-bg p-3 text-warning" />
      </SettingsCard>

      <template #footer>
        <Button class="max-sm:w-full" variant="danger" :disabled="!uploadPreflight || !uploadConfirm" :loading="uploadConfirming" @click="uploadConfirmDialogOpen = true">
          <UploadCloud />{{ t('settingsPage.confirmRestore') }}
        </Button>
      </template>
    </SettingsSection>

    <!-- Delete backup dialog -->
    <ConfirmDialog
      :open="Boolean(deleteTarget)"
      :title="t('settingsPage.backupDeleteTitle')"
      :description="t('settingsPage.backupDeleteDescription', { name: deleteTarget?.filename || '' })"
      :confirm-label="t('common.delete')"
      :cancel-label="t('common.cancel')"
      :checkbox-label="t('settingsPage.backupDeleteTitle')"
      tone="danger"
      :loading="Boolean(busyRecordId)"
      @update:open="(v) => { if (!v) deleteTarget = null }"
      @confirm="confirmDeleteRecord"
    />

    <!-- Restore from repository record dialog -->
    <ConfirmDialog
      :open="Boolean(restoreRecordTarget)"
      :title="restoreRecordTarget?.kind === 'application' ? t('settingsPage.backupAppRestoreTitle') : t('settingsPage.confirmRestore')"
      :description="restoreRecordTarget?.kind === 'application' ? t('settingsPage.backupAppRestoreDescription', { name: restoreRecordTarget?.applicationName || '' }) : t('settingsPage.backupSystemRestoreDescription')"
      :confirm-label="t('settingsPage.restoreAction')"
      :cancel-label="t('common.cancel')"
      :checkbox-label="t('settingsPage.confirmRestoreOverwrite')"
      tone="danger"
      :confirm-disabled="!restoreRecordConfirm"
      :loading="restoringRecord"
      @update:open="(v) => { if (!v) restoreRecordTarget = null }"
      @confirm="executeRestoreRecord"
    >
      <div class="mt-3 grid gap-3">
        <Input
          v-model="restoreRecordPassword"
          type="password"
          :placeholder="t('settingsPage.backupRestorePasswordOptionalPlaceholder')"
        />
        <Checkbox v-model="restoreRecordConfirm" :label="t('settingsPage.confirmRestoreOverwrite')" />
      </div>
    </ConfirmDialog>

    <!-- Restore from uploaded archive dialog -->
    <ConfirmDialog
      :open="uploadConfirmDialogOpen"
      :title="t('settingsPage.confirmRestore')"
      :description="t('settingsPage.backupSystemRestoreDescription')"
      :confirm-label="t('settingsPage.confirmRestore')"
      :cancel-label="t('common.cancel')"
      :checkbox-label="t('settingsPage.confirmRestoreOverwrite')"
      tone="danger"
      :loading="uploadConfirming"
      @update:open="uploadConfirmDialogOpen = $event"
      @confirm="confirmUploadRestore"
    />
  </div>
</template>
