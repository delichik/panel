<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { ApiError } from '@/api/client';
import { maintenanceApi } from '@/api/maintenance';
import { useI18n } from '@/i18n';
import type { MaintenanceStatus } from '@/types/maintenance';
import Badge from '@/components/ui/Badge.vue';
import Button from '@/components/ui/Button.vue';
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue';
import Input from '@/components/ui/Input.vue';
import FormField from '@/components/patterns/FormField.vue';
import ProgressBar from '@/components/patterns/ProgressBar.vue';
import { formatDateTime } from '@/utils/datetime';

function resolveErrorMessage(err: unknown, fallback: string) {
  return err instanceof Error && err.message ? err.message : fallback;
}

const { t } = useI18n();

const authenticated = ref(Boolean(maintenanceApi.storedToken()));
const username = ref('');
const loginPassword = ref('');
const loginError = ref('');
const loggingIn = ref(false);

const status = ref<MaintenanceStatus | null>(null);
const statusError = ref('');
const actionError = ref('');
const backupPassword = ref('');
const busy = ref(false);
const clearDialogOpen = ref(false);
const waitingForNormalPanel = ref(false);

let pollTimer: number | null = null;
let normalProbeTimer: number | null = null;

const phaseLabel = computed(() => {
  const phase = status.value?.phase;
  if (!phase) return t('maintenancePage.phases.loading');
  const key = `maintenancePage.phases.${phase}`;
  const translated = t(key);
  return translated === key ? phase : translated;
});

const statusTone = computed<'neutral' | 'info' | 'success' | 'warning' | 'danger'>(() => {
  switch (status.value?.phase) {
    case 'completed':
      return 'success';
    case 'failed':
      return 'danger';
    case 'password_required':
      return 'warning';
    case 'extracting':
    case 'applying':
      return 'info';
    default:
      return 'neutral';
  }
});

function clearTimers() {
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
  if (normalProbeTimer !== null) {
    window.clearTimeout(normalProbeTimer);
    normalProbeTimer = null;
  }
}

function scheduleNextPoll(nextStatus: MaintenanceStatus | null) {
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
  if (!authenticated.value || !nextStatus) return;
  if (nextStatus.phase === 'completed') {
    if (nextStatus.restartSupported) {
      startNormalPanelProbe();
    }
    return;
  }
  const delay = nextStatus.pollAfterMs && nextStatus.pollAfterMs > 0 ? nextStatus.pollAfterMs : 1500;
  pollTimer = window.setTimeout(() => {
    void loadStatus();
  }, delay);
}

function startNormalPanelProbe() {
  if (waitingForNormalPanel.value) return;
  waitingForNormalPanel.value = true;
  const probe = async () => {
    try {
      const res = await fetch('/api/v1/settings/public-branding', { cache: 'no-store' });
      if (res.ok) {
        window.location.href = '/login';
        return;
      }
    } catch {
      // Panel is still restarting.
    }
    normalProbeTimer = window.setTimeout(probe, 1500);
  };
  normalProbeTimer = window.setTimeout(probe, 2000);
}

async function loadStatus() {
  if (!authenticated.value) return;
  try {
    const next = await maintenanceApi.restoreStatus();
    status.value = next;
    statusError.value = '';
    scheduleNextPoll(next);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      authenticated.value = false;
      status.value = null;
      sessionStorage.removeItem('panel.maintenance.restore.token');
      loginError.value = t('maintenancePage.sessionExpired');
      clearTimers();
      return;
    }
    statusError.value = resolveErrorMessage(err, t('maintenancePage.loadFailed'));
    if (waitingForNormalPanel.value) return;
    pollTimer = window.setTimeout(() => {
      void loadStatus();
    }, 2000);
  }
}

async function submitLogin() {
  if (!username.value.trim() || !loginPassword.value) return;
  loggingIn.value = true;
  loginError.value = '';
  try {
    await maintenanceApi.login(username.value.trim(), loginPassword.value);
    loginPassword.value = '';
    authenticated.value = true;
    await loadStatus();
  } catch (err) {
    loginError.value = resolveErrorMessage(err, t('maintenancePage.loginFailed'));
  } finally {
    loggingIn.value = false;
  }
}

async function submitPassword() {
  if (!status.value || !backupPassword.value) return;
  busy.value = true;
  actionError.value = '';
  try {
    const next = await maintenanceApi.submitRestorePassword(status.value, backupPassword.value);
    backupPassword.value = '';
    status.value = next;
    scheduleNextPoll(next);
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      await loadStatus();
    } else {
      actionError.value = resolveErrorMessage(err, t('maintenancePage.actionFailed'));
    }
  } finally {
    busy.value = false;
  }
}

async function retryRestore() {
  if (!status.value) return;
  busy.value = true;
  actionError.value = '';
  try {
    const next = await maintenanceApi.retryRestore(status.value);
    status.value = next;
    scheduleNextPoll(next);
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      await loadStatus();
    } else {
      actionError.value = resolveErrorMessage(err, t('maintenancePage.actionFailed'));
    }
  } finally {
    busy.value = false;
  }
}

async function confirmClearPending() {
  if (!status.value) return;
  busy.value = true;
  actionError.value = '';
  try {
    const next = await maintenanceApi.clearRestorePending(status.value);
    status.value = next;
    clearDialogOpen.value = false;
    if (next.restartSupported) {
      startNormalPanelProbe();
    }
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      await loadStatus();
    } else {
      actionError.value = resolveErrorMessage(err, t('maintenancePage.actionFailed'));
    }
  } finally {
    busy.value = false;
  }
}

async function logout() {
  clearTimers();
  await maintenanceApi.logout();
  authenticated.value = false;
  status.value = null;
  backupPassword.value = '';
}

onMounted(() => {
  if (authenticated.value) {
    void loadStatus();
  }
});

onBeforeUnmount(() => {
  clearTimers();
});
</script>

<template>
  <main class="grid min-h-screen place-items-center bg-canvas px-4 py-8">
    <section class="w-full max-w-xl rounded-overlay border border-card-stroke bg-surface p-6">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 class="text-title font-semibold text-foreground">{{ t('maintenancePage.restoreTitle') }}</h1>
          <p class="mt-1 text-caption text-muted-foreground">{{ t('maintenancePage.restoreSubtitle') }}</p>
        </div>
        <Badge v-if="authenticated && status" :tone="statusTone">{{ phaseLabel }}</Badge>
      </div>

      <form v-if="!authenticated" class="mt-6 grid gap-4" @submit.prevent="submitLogin">
        <FormField :label="t('maintenancePage.username')">
          <template #default="{ id }">
            <Input :id="id" v-model="username" autocomplete="username" />
          </template>
        </FormField>
        <FormField :label="t('maintenancePage.password')">
          <template #default="{ id }">
            <Input :id="id" v-model="loginPassword" type="password" autocomplete="current-password" />
          </template>
        </FormField>
        <p v-if="loginError" class="rounded-control border border-danger-border bg-danger-soft px-3 py-2 text-caption text-danger">
          {{ loginError }}
        </p>
        <div class="flex justify-end">
          <Button type="submit" variant="primary" :loading="loggingIn">{{ t('maintenancePage.signIn') }}</Button>
        </div>
      </form>

      <div v-else class="mt-6 grid gap-4">
        <ProgressBar :value="status?.progress ?? 0" :label="phaseLabel" />

        <dl class="grid gap-2 rounded-control border border-divider bg-surface-subtle p-4 text-caption">
          <div class="flex items-center justify-between gap-4">
            <dt class="text-muted-foreground">{{ t('maintenancePage.phase') }}</dt>
            <dd class="font-medium text-foreground">{{ phaseLabel }}</dd>
          </div>
          <div class="flex items-center justify-between gap-4">
            <dt class="text-muted-foreground">{{ t('maintenancePage.backupCreated') }}</dt>
            <dd class="text-foreground">{{ status?.manifest?.createdAt ? formatDateTime(status.manifest.createdAt) : '—' }}</dd>
          </div>
          <div class="flex items-center justify-between gap-4">
            <dt class="text-muted-foreground">{{ t('maintenancePage.panelVersion') }}</dt>
            <dd class="text-foreground">{{ status?.manifest?.panelVersion || '—' }}</dd>
          </div>
          <div class="flex items-center justify-between gap-4">
            <dt class="text-muted-foreground">{{ t('maintenancePage.encrypted') }}</dt>
            <dd class="text-foreground">{{ status?.manifest?.encrypted ? t('common.yes') : t('common.no') }}</dd>
          </div>
          <div class="flex items-center justify-between gap-4">
            <dt class="text-muted-foreground">{{ t('maintenancePage.restartSupported') }}</dt>
            <dd class="text-foreground">{{ status?.restartSupported ? t('common.yes') : t('common.no') }}</dd>
          </div>
        </dl>

        <form v-if="status?.capabilities.canSubmitPassword" class="grid gap-3 rounded-control border border-divider p-4" @submit.prevent="submitPassword">
          <FormField :label="t('maintenancePage.backupPassword')">
            <template #default="{ id }">
              <Input :id="id" v-model="backupPassword" type="password" autocomplete="off" />
            </template>
          </FormField>
          <div class="flex justify-end">
            <Button type="submit" variant="primary" :loading="busy" :disabled="!backupPassword">
              {{ t('maintenancePage.continueRestore') }}
            </Button>
          </div>
        </form>

        <p v-if="status?.error || statusError || actionError" class="rounded-control border border-danger-border bg-danger-soft px-3 py-2 text-caption text-danger">
          {{ actionError || status?.error || statusError }}
        </p>

        <p v-if="status?.phase === 'completed'" class="rounded-control border border-success-border bg-success-soft px-3 py-2 text-caption text-success">
          {{ status.restartSupported ? t('maintenancePage.restoreCompletedRestarting') : t('maintenancePage.restoreCompletedManualRestart') }}
        </p>

        <div class="flex flex-wrap items-center justify-between gap-2 pt-2">
          <div class="flex flex-wrap gap-2">
            <Button v-if="status?.capabilities.canRetry" variant="primary" :loading="busy" @click="retryRestore">
              {{ t('maintenancePage.retry') }}
            </Button>
            <Button v-if="status?.capabilities.canClearPending" variant="danger" :disabled="busy" @click="clearDialogOpen = true">
              {{ t('maintenancePage.clearPending') }}
            </Button>
          </div>
          <Button variant="ghost" @click="logout">{{ t('maintenancePage.signOut') }}</Button>
        </div>
      </div>
    </section>

    <ConfirmDialog
      :open="clearDialogOpen"
      :title="t('maintenancePage.clearPendingTitle')"
      :description="t('maintenancePage.clearPendingDescription')"
      :confirm-label="t('maintenancePage.clearPending')"
      :cancel-label="t('common.cancel')"
      :checkbox-label="t('maintenancePage.clearPendingTitle')"
      tone="danger"
      :loading="busy"
      @update:open="clearDialogOpen = $event"
      @confirm="confirmClearPending"
    />
  </main>
</template>
