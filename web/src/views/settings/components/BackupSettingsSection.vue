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
import NumberBox from '@/components/ui/NumberBox.vue';
import Skeleton from '@/components/ui/Skeleton.vue';
import Switch from '@/components/ui/Switch.vue';
import TimeOfDayInput from '@/components/ui/TimeOfDayInput.vue';
import ToggleButton from '@/components/ui/ToggleButton.vue';
import AutoSaveStatus from '@/components/patterns/AutoSaveStatus.vue';
import FormField from '@/components/patterns/FormField.vue';
import InfoBar from '@/components/patterns/InfoBar.vue';
import SettingsCard from '@/components/patterns/SettingsCard.vue';
import SettingsSection from '@/components/patterns/SettingsSection.vue';
import SecretRevealDialog, { type SecretRevealItem } from '@/components/patterns/SecretRevealDialog.vue';
import { useDebouncedAutoSave, type AutoSaveStatusLabels } from '@/composables/useDebouncedAutoSave';
import { DatabaseBackup, Download, Eye, RefreshCcw, RotateCcw, Trash2, UploadCloud } from '@/icons';
import type {
  BackupRecordItem,
  RestorePreflightResponse,
  RuntimeBackupSettings,
  RuntimeBackupUpdate,
  RuntimeSettings,
} from '@/types/settings';
import { browserTimeZoneLabel, formatDateTime, localTimeOfDayToUtc, utcTimeOfDayToLocal } from '@/utils/datetime';

function resolveApiErrorMessage(err: unknown, fallback: string) {
  return err instanceof Error && err.message ? err.message : fallback;
}

const scheduleTimePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

const props = defineProps<{
  backupSettings?: RuntimeBackupSettings;
  statusLabels?: AutoSaveStatusLabels;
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

const resolvedStatusLabels = computed<AutoSaveStatusLabels>(() => props.statusLabels ?? {
  saving: t('settingsPage.autoSave.saving'),
  saved: t('settingsPage.autoSave.saved'),
  failed: t('settingsPage.autoSave.failed'),
  invalid: t('settingsPage.autoSave.invalid'),
  retry: t('common.retry'),
});

const form = reactive({
  systemEnabled: false,
  appsEnabled: false,
  scheduleTimeLocal: '03:00',
  retentionCount: '7',
  includeMetrics: false,
  includeLogs: false,
  passwordInput: '',
});

const savingPassword = ref(false);
const runningSystem = ref(false);
const runningApps = ref(false);

const records = ref<BackupRecordItem[]>([]);
const totalBytes = ref(0);
const loadingRecords = ref(false);
const recordsError = ref('');
const kindFilter = ref<'all' | 'system' | 'application'>('all');
const busyRecordId = ref<string | null>(null);

const deleteTarget = ref<BackupRecordItem | null>(null);
const restoreRecordTarget = ref<BackupRecordItem | null>(null);
const restoreRecordPassword = ref('');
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
const passwordTooShort = computed(() => form.passwordInput.length > 0 && form.passwordInput.length < 6);

const retentionValue = computed<number | null>(() => {
  const raw = form.retentionCount.trim();
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 365 ? parsed : null;
});
const retentionNumber = computed<number | null>({
  get() {
    const raw = form.retentionCount.trim();
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  },
  set(value: number | null) {
    form.retentionCount = value === null ? '' : String(value);
  },
});

const fieldErrors = computed<Record<string, string>>(() => {
  const errors: Record<string, string> = {};
  if (!scheduleTimePattern.test(form.scheduleTimeLocal.trim())) {
    errors.scheduleTimeLocal = 'settingsPage.validationAutoUpdateScheduleTime';
  }
  if (retentionValue.value === null) {
    errors.retentionCount = 'settingsPage.backupRetentionInvalid';
  }
  return errors;
});

const filteredRecords = computed(() => {
  if (kindFilter.value === 'all') return records.value;
  return records.value.filter((item) => item.kind === kindFilter.value);
});

let hydrating = false;
function withProgrammatic(apply: () => void) {
  hydrating = true;
  try {
    apply();
  } finally {
    hydrating = false;
  }
}

function syncFromProps(cfg?: RuntimeBackupSettings) {
  if (!cfg) return;
  withProgrammatic(() => {
    form.systemEnabled = Boolean(cfg.systemEnabled);
    form.appsEnabled = Boolean(cfg.appsEnabled);
    form.scheduleTimeLocal = utcTimeOfDayToLocal(cfg.scheduleTime || '03:00');
    form.retentionCount = String(cfg.retentionCount || 7);
    form.includeMetrics = Boolean(cfg.includeMetrics);
    form.includeLogs = Boolean(cfg.includeLogs);
  });
}

function collectPolicyPayload(): RuntimeBackupUpdate | null {
  if (!canManageSettings.value) return null;
  const localTime = form.scheduleTimeLocal.trim();
  const retention = retentionValue.value;
  if (!scheduleTimePattern.test(localTime) || retention === null) return null;
  return {
    systemEnabled: form.systemEnabled,
    appsEnabled: form.appsEnabled,
    scheduleTime: localTimeOfDayToUtc(localTime),
    retentionCount: retention,
    includeMetrics: form.includeMetrics,
    includeLogs: form.includeLogs,
  };
}

const policyAutoSave = useDebouncedAutoSave<RuntimeBackupUpdate, RuntimeSettings>({
  save: (payload) => settingsApi.updateBackup(payload),
  onSaved(updated, _payload, meta) {
    emit('updated', updated);
    if (!meta.queued) syncFromProps(updated.backup);
    void loadBackups();
  },
});

watch(
  () => props.backupSettings,
  (next) => {
    if (policyAutoSave.status.value === 'saving' || policyAutoSave.status.value === 'pending') return;
    syncFromProps(next);
  },
  { immediate: true, deep: true },
);

const syncWatch = { flush: 'sync' as const };
function schedulePolicySave() {
  if (hydrating || !canManageSettings.value) return;
  policyAutoSave.schedule(collectPolicyPayload);
}

watch(() => form.systemEnabled, schedulePolicySave, syncWatch);
watch(() => form.appsEnabled, schedulePolicySave, syncWatch);
watch(() => form.scheduleTimeLocal, schedulePolicySave, syncWatch);
watch(() => form.retentionCount, schedulePolicySave, syncWatch);
watch(() => form.includeMetrics, schedulePolicySave, syncWatch);
watch(() => form.includeLogs, schedulePolicySave, syncWatch);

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
  recordsError.value = '';
  try {
    const resp = await settingsApi.listBackups();
    records.value = resp.items ?? [];
    totalBytes.value = resp.totalBytes ?? 0;
  } catch (err) {
    // 区块加载失败走就地错误态 + 重试，不弹全局错误 Dialog（UI-SHELL-031/065）。
    recordsError.value = resolveApiErrorMessage(err, t('settingsPage.backupLoadFailed'));
  } finally {
    loadingRecords.value = false;
  }
}

async function savePassword() {
  if (!canManageSettings.value || !form.passwordInput.trim() || passwordTooShort.value) return;
  savingPassword.value = true;
  try {
    const updated = await settingsApi.updateBackup({
      password: form.passwordInput,
    });
    form.passwordInput = '';
    emit('updated', updated);
    notifySuccess(t('settingsPage.backupPasswordSaved'));
  } catch (err) {
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupSaveFailed')), err);
  } finally {
    savingPassword.value = false;
  }
}

async function runSystemBackupNow() {
  runningSystem.value = true;
  try {
    await settingsApi.runSystemBackup();
    notifySuccess(t('settingsPage.backupTaskStarted'));
    window.setTimeout(() => void loadBackups(), 2500);
  } catch (err) {
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupRunFailed')), err);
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
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupRunFailed')), err);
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
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupDownloadFailed')), err);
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
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupDeleteFailed')), err);
  } finally {
    busyRecordId.value = null;
  }
}

function openRestoreRecordDialog(item: BackupRecordItem) {
  restoreRecordTarget.value = item;
  restoreRecordPassword.value = '';
}

async function executeRestoreRecord() {
  if (!restoreRecordTarget.value) return;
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
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupRestoreFailed')), err);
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
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupPreflightFailed')), err);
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
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupPreflightFailed')), err);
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
    notifyError(resolveApiErrorMessage(err, t('settingsPage.backupRestoreFailed')), err);
  } finally {
    uploadConfirming.value = false;
  }
}

function cancel() {
  policyAutoSave.cancel();
}

function dispose() {
  policyAutoSave.dispose();
}

function reload(source?: RuntimeBackupSettings) {
  policyAutoSave.cancel();
  syncFromProps(source ?? props.backupSettings);
  void loadBackups();
}

defineExpose({ cancel, dispose, reload, status: policyAutoSave.status });

onMounted(() => {
  void loadBackups();
});

const backupPasswordOpen = ref(false);
const backupPasswordLoading = ref(false);
const backupPasswordError = ref('');
const backupPasswordItems = ref<SecretRevealItem[]>([]);

async function openRevealBackupPassword() {
  backupPasswordOpen.value = true;
  backupPasswordLoading.value = true;
  backupPasswordError.value = '';
  backupPasswordItems.value = [];
  try {
    const secret = await settingsApi.backupPassword();
    if (secret.configured && secret.password) {
      backupPasswordItems.value = [
        { key: 'backupPassword', label: t('settingsPage.backupEncryptionPassword'), value: secret.password, filename: 'backup-password.txt' },
      ];
    }
  } catch (err) {
    backupPasswordError.value = err instanceof Error ? err.message : t('common.loadFailed');
  } finally {
    backupPasswordLoading.value = false;
  }
}

onBeforeUnmount(() => {
  policyAutoSave.dispose();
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
    >
      {{ t('settingsPage.backupPasswordMissingHint') }}
    </InfoBar>

    <InfoBar
      v-if="restoreRestarting || restorePendingManual"
      tone="warning"
      :title="restoreRestarting ? t('settingsPage.restartingHint') : t('settingsPage.pendingHint')"
    />

    <!-- 1. Encryption password & Backup policy -->
    <SettingsSection v-if="canManageSettings" :title="t('settingsPage.backupPolicyTitle')" :description="t('settingsPage.backupPolicyDescription')">
      <template #actions>
        <AutoSaveStatus
          :status="policyAutoSave.status.value"
          :labels="resolvedStatusLabels"
          @retry="policyAutoSave.flush()"
        />
      </template>

      <SettingsCard
        :title="t('settingsPage.backupEncryptionPassword')"
        :description="t('settingsPage.backupEncryptionPasswordHint')"
        :invalid="passwordTooShort"
      >
        <template #control>
          <div class="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
            <Badge :tone="passwordConfigured ? 'success' : 'warning'">
              {{ passwordConfigured ? t('settingsPage.configured') : t('settingsPage.notConfigured') }}
            </Badge>
            <Button
              v-if="passwordConfigured"
              v-permission="'secrets.read'"
              size="sm"
              variant="secondary"
              @click="openRevealBackupPassword"
            >
              <Eye />{{ t('secrets.reveal') }}
            </Button>
            <Input
              v-model="form.passwordInput"
              :aria-label="t('settingsPage.backupEncryptionPassword')"
              :invalid="passwordTooShort"
              class="w-full sm:w-56"
              type="password"
              autocomplete="new-password"
              :placeholder="passwordConfigured ? t('settingsPage.backupPasswordReplacePlaceholder') : t('settingsPage.backupPasswordPlaceholder')"
            />
            <Button variant="primary" :loading="savingPassword" :disabled="!form.passwordInput.trim() || passwordTooShort" @click="savePassword">
              {{ t('settingsPage.savePassword') }}
            </Button>
          </div>
        </template>
        <template v-if="passwordTooShort" #hint>
          <span class="text-danger">{{ t('settingsPage.backupPasswordTooShort') }}</span>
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

      <SettingsCard
        :title="t('settingsPage.backupScheduleTime')"
        :description="t('settingsPage.backupScheduleTimeHint')"
        :invalid="Boolean(fieldErrors.scheduleTimeLocal)"
      >
        <template #control>
          <div class="grid gap-1">
            <TimeOfDayInput
              v-model="form.scheduleTimeLocal"
              :label="t('settingsPage.backupScheduleTime')"
              :hour-label="t('settingsPage.autoUpdate.hourLabel')"
              :minute-label="t('settingsPage.autoUpdate.minuteLabel')"
              :invalid="Boolean(fieldErrors.scheduleTimeLocal)"
            />
            <span class="text-caption text-muted-foreground">{{ t('settingsPage.autoUpdate.localTimeHint', { tz: browserTimeZoneLabel() }) }}</span>
          </div>
        </template>
        <template v-if="fieldErrors.scheduleTimeLocal" #hint>
          <span class="text-danger">{{ t(fieldErrors.scheduleTimeLocal) }}</span>
        </template>
      </SettingsCard>

      <SettingsCard
        :title="t('settingsPage.backupRetentionCount')"
        :description="t('settingsPage.backupRetentionCountHint')"
        :invalid="Boolean(fieldErrors.retentionCount)"
      >
        <template #control>
          <NumberBox
            id="settings-backup-retention"
            v-model="retentionNumber"
            :aria-label="t('settingsPage.backupRetentionCount')"
            :aria-describedby="fieldErrors.retentionCount ? 'settings-backup-retention-error' : undefined"
            class="w-full sm:w-44"
            :min="1"
            :max="365"
            :step="1"
            :invalid="Boolean(fieldErrors.retentionCount)"
          />
        </template>
        <template v-if="fieldErrors.retentionCount" #hint>
          <span id="settings-backup-retention-error" class="text-danger">{{ t(fieldErrors.retentionCount) }}</span>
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

      <SettingsCard v-if="backupSettings?.lastRunAt">
        <span class="text-caption text-muted-foreground">
          {{ t('settingsPage.backupLastRun', { time: formatDateTime(backupSettings.lastRunAt), status: backupSettings.lastRunStatus || '-' }) }}
          <template v-if="backupSettings.lastRunSummary"> · {{ backupSettings.lastRunSummary }}</template>
        </span>
      </SettingsCard>
    </SettingsSection>

    <!-- 2. Local Backup Repository -->
    <SettingsSection v-if="canExportBackups" :title="t('settingsPage.backupRepoTitle')" :description="t('settingsPage.backupRepoDescription', { size: formatBytes(totalBytes), count: records.length })">
      <template #actions>
        <Button size="sm" variant="secondary" :loading="loadingRecords" @click="loadBackups">
          <RefreshCcw />{{ t('common.refresh') }}
        </Button>
        <Button size="sm" variant="primary" :disabled="!passwordConfigured" :loading="runningSystem" @click="runSystemBackupNow">
          <DatabaseBackup />{{ t('settingsPage.backupRunSystemNow') }}
        </Button>
        <Button size="sm" variant="secondary" :disabled="!passwordConfigured || !form.appsEnabled" :loading="runningApps" @click="runAppsBackupNow">
          <DatabaseBackup />{{ t('settingsPage.backupRunAppsNow') }}
        </Button>
      </template>

      <div class="flex flex-wrap items-center gap-2 px-4 py-3">
        <ToggleButton size="sm" :model-value="kindFilter === 'all'" :label="t('common.all')" @update:model-value="kindFilter = 'all'" />
        <ToggleButton size="sm" :model-value="kindFilter === 'system'" :label="t('settingsPage.backupKindSystem')" @update:model-value="kindFilter = 'system'" />
        <ToggleButton size="sm" :model-value="kindFilter === 'application'" :label="t('settingsPage.backupKindApplication')" @update:model-value="kindFilter = 'application'" />
      </div>

      <div v-if="recordsError && !records.length" class="p-4">
        <EmptyState variant="inset" :title="t('common.loadFailed')" :description="recordsError">
          <template #actions>
            <Button size="sm" :loading="loadingRecords" @click="loadBackups"><RefreshCcw />{{ t('common.retry') }}</Button>
          </template>
        </EmptyState>
      </div>

      <div v-else-if="loadingRecords && !records.length" class="divide-y divide-divider" aria-busy="true">
        <div v-for="n in 3" :key="n" class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div class="grid min-w-0 flex-1 gap-1.5">
            <Skeleton class="h-4 w-56 max-w-full" />
            <Skeleton class="h-3.5 w-72 max-w-full" />
          </div>
          <div class="flex items-center gap-2">
            <Skeleton class="h-7 w-20" />
            <Skeleton class="h-7 w-16" />
          </div>
        </div>
      </div>

      <EmptyState
        v-else-if="filteredRecords.length === 0"
        variant="inset"
        :title="t('settingsPage.backupRepoEmptyTitle')"
        :description="t('settingsPage.backupRepoEmptyDescription')"
      />

      <template v-else>
        <div v-if="recordsError" class="px-4 py-3">
          <InfoBar tone="warning">
            <div class="flex flex-wrap items-center gap-2">
              <span>{{ recordsError }}</span>
              <Button size="sm" variant="secondary" :loading="loadingRecords" @click="loadBackups">{{ t('common.retry') }}</Button>
            </div>
          </InfoBar>
        </div>

        <div
          v-for="item in filteredRecords"
          :key="item.id"
          class="flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors duration-fast hover:bg-hover"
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
      </template>
    </SettingsSection>

    <!-- 3. Upload external archive to restore -->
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
            <InfoBar v-if="uploadPreflight" tone="info">
              {{ t('settingsPage.restoreManifest', { version: uploadPreflight.manifest.panelVersion, count: uploadPreflight.manifest.files.length }) }}
            </InfoBar>
          </div>
        </template>
      </SettingsCard>

      <SettingsCard>
        <Checkbox v-model="uploadConfirm" :label="t('settingsPage.confirmRestoreOverwrite')" />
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
      :impact="t('settingsPage.backupDeleteDescription', { name: deleteTarget?.filename || '' })"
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
      :impact="restoreRecordTarget?.kind === 'application' ? t('settingsPage.backupAppRestoreDescription', { name: restoreRecordTarget?.applicationName || '' }) : t('settingsPage.backupSystemRestoreDescription')"
      :confirm-label="t('settingsPage.restoreAction')"
      :cancel-label="t('common.cancel')"
      require-checkbox
      :checkbox-label="t('settingsPage.confirmRestoreOverwrite')"
      tone="danger"
      :loading="restoringRecord"
      @update:open="(v) => { if (!v) restoreRecordTarget = null }"
      @confirm="executeRestoreRecord"
    >
      <FormField :label="t('settingsPage.backupPassword')">
        <template #default="{ id }">
          <Input
            :id="id"
            v-model="restoreRecordPassword"
            type="password"
            :placeholder="t('settingsPage.backupRestorePasswordOptionalPlaceholder')"
          />
        </template>
      </FormField>
    </ConfirmDialog>

    <!-- Restore from uploaded archive dialog -->
    <ConfirmDialog
      :open="uploadConfirmDialogOpen"
      :title="t('settingsPage.confirmRestore')"
      :description="t('settingsPage.backupSystemRestoreDescription')"
      :impact="t('settingsPage.backupSystemRestoreDescription')"
      :confirm-label="t('settingsPage.confirmRestore')"
      :cancel-label="t('common.cancel')"
      require-checkbox
      :checkbox-label="t('settingsPage.confirmRestoreOverwrite')"
      tone="danger"
      :loading="uploadConfirming"
      @update:open="uploadConfirmDialogOpen = $event"
      @confirm="confirmUploadRestore"
    />

    <SecretRevealDialog
      v-model:open="backupPasswordOpen"
      :title="t('settingsPage.backupEncryptionPassword')"
      :loading="backupPasswordLoading"
      :error="backupPasswordError"
      :items="backupPasswordItems"
      :close-label="t('common.close')"
      :show-label="t('secrets.show')"
      :hide-label="t('secrets.hide')"
      :copy-label="t('common.copy')"
      :copied-label="t('common.copied')"
      :download-label="t('common.download')"
      :empty-label="t('secrets.empty')"
    />
  </div>
</template>
