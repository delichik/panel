<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { settingsApi } from '@/api/settings';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import { useSuccessToast } from '@/components/ui/toast';
import { useErrorDialog } from '@/components/ui/errorDialog';
import Badge from '@/components/ui/Badge.vue';
import Button from '@/components/ui/Button.vue';
import Input from '@/components/ui/Input.vue';
import Switch from '@/components/ui/Switch.vue';
import AutoSaveStatus from '@/components/patterns/AutoSaveStatus.vue';
import InfoBar from '@/components/patterns/InfoBar.vue';
import SettingsCard from '@/components/patterns/SettingsCard.vue';
import SettingsSection from '@/components/patterns/SettingsSection.vue';
import { useDebouncedAutoSave, type AutoSaveStatusLabels } from '@/composables/useDebouncedAutoSave';
import { ClipboardList, Globe } from '@/icons';
import type {
  RuntimeSettings,
  RuntimeWebDAVMount,
  RuntimeWebDAVSettings,
  RuntimeWebDAVUpdate,
} from '@/types/settings';

function resolveApiErrorMessage(err: unknown, fallback: string) {
  return err instanceof Error && err.message ? err.message : fallback;
}

const props = defineProps<{
  webdavSettings?: RuntimeWebDAVSettings;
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

const resolvedStatusLabels = computed<AutoSaveStatusLabels>(() => props.statusLabels ?? {
  saving: t('settingsPage.autoSave.saving'),
  saved: t('settingsPage.autoSave.saved'),
  failed: t('settingsPage.autoSave.failed'),
  invalid: t('settingsPage.autoSave.invalid'),
  retry: t('common.retry'),
});

const form = reactive({
  enabled: false,
  username: 'webdav',
  passwordInput: '',
});

const mountEnabled = reactive<Record<string, boolean>>({});
const savingPassword = ref(false);

const persistedEnabled = computed(() => Boolean(props.webdavSettings?.enabled));
const passwordConfigured = computed(() => Boolean(props.webdavSettings?.passwordConfigured));
const passwordTooShort = computed(() => form.passwordInput.length > 0 && form.passwordInput.length < 8);
const endpointPath = computed(() => props.webdavSettings?.endpoint || '/webdav/');
const webdavRootUrl = computed(() => fullUrl(endpointPath.value));

const mounts = computed<RuntimeWebDAVMount[]>(() => {
  if (props.webdavSettings?.mounts?.length) {
    return props.webdavSettings.mounts;
  }
  return [
    {
      id: 'backups',
      path: '/webdav/backups/',
      readOnly: true,
      enabled: true,
    },
  ];
});

const fieldErrors = computed<Record<string, string>>(() => {
  const errors: Record<string, string> = {};
  if (form.enabled && !passwordConfigured.value) {
    errors.enabled = 'settingsPage.webdav.passwordRequiredBeforeEnable';
  }
  if (form.enabled && !form.username.trim()) {
    errors.username = 'settingsPage.webdav.usernameRequired';
  }
  return errors;
});

function fullUrl(relativePath: string): string {
  const normalized = relativePath.startsWith('/') ? relativePath : `/${relativePath}`;
  if (typeof window === 'undefined') return normalized;
  return `${window.location.origin}${normalized}`;
}

let hydrating = false;
function withProgrammatic(apply: () => void) {
  hydrating = true;
  try {
    apply();
  } finally {
    hydrating = false;
  }
}

function syncServiceFromProps(cfg?: RuntimeWebDAVSettings) {
  if (!cfg) return;
  withProgrammatic(() => {
    form.enabled = Boolean(cfg.enabled);
    form.username = cfg.username || 'webdav';
  });
}

function syncMountsFromProps(cfg?: RuntimeWebDAVSettings) {
  const list = cfg?.mounts?.length ? cfg.mounts : mounts.value;
  withProgrammatic(() => {
    for (const key of Object.keys(mountEnabled)) {
      delete mountEnabled[key];
    }
    for (const m of list) {
      mountEnabled[m.id] = Boolean(m.enabled);
    }
  });
}

function collectServicePayload(): RuntimeWebDAVUpdate | null {
  if (!canManageSettings.value) return null;
  if (fieldErrors.value.enabled || fieldErrors.value.username) return null;
  return {
    enabled: form.enabled,
    username: form.username.trim(),
  };
}

function collectMountsPayload(): RuntimeWebDAVUpdate | null {
  if (!canManageSettings.value) return null;
  return {
    mounts: mounts.value.map((m) => ({
      id: m.id,
      enabled: mountEnabled[m.id] ?? m.enabled,
    })),
  };
}

const serviceAutoSave = useDebouncedAutoSave<RuntimeWebDAVUpdate, RuntimeSettings>({
  save: (payload) => settingsApi.updateWebDAV(payload),
  onSaved(updated, _payload, meta) {
    emit('updated', updated);
    if (!meta.queued) syncServiceFromProps(updated.webdav);
  },
});

const mountsAutoSave = useDebouncedAutoSave<RuntimeWebDAVUpdate, RuntimeSettings>({
  save: (payload) => settingsApi.updateWebDAV(payload),
  onSaved(updated, _payload, meta) {
    emit('updated', updated);
    if (!meta.queued) syncMountsFromProps(updated.webdav);
  },
});

watch(
  () => props.webdavSettings,
  (next) => {
    if (serviceAutoSave.status.value !== 'saving' && serviceAutoSave.status.value !== 'pending') {
      syncServiceFromProps(next);
    }
    if (mountsAutoSave.status.value !== 'saving' && mountsAutoSave.status.value !== 'pending') {
      syncMountsFromProps(next);
    }
  },
  { immediate: true, deep: true },
);

const syncWatch = { flush: 'sync' as const };
function scheduleServiceSave() {
  if (hydrating || !canManageSettings.value) return;
  serviceAutoSave.schedule(collectServicePayload);
}

watch(() => form.enabled, scheduleServiceSave, syncWatch);
watch(() => form.username, scheduleServiceSave, syncWatch);

function mountTitle(id: string): string {
  const key = `settingsPage.webdav.mount.${id}.title`;
  const translated = t(key);
  return translated === key ? id : translated;
}

function mountDescription(id: string): string {
  const key = `settingsPage.webdav.mount.${id}.description`;
  const translated = t(key);
  return translated === key ? '' : translated;
}

function generatePassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^*';
  const arr = new Uint32Array(20);
  crypto.getRandomValues(arr);
  form.passwordInput = Array.from(arr, (n) => chars[n % chars.length]).join('');
}

async function copyText(text: string, message: string) {
  try {
    await navigator.clipboard.writeText(text);
    notifySuccess(message);
  } catch {
    notifyError(t('common.copyFailed'));
  }
}

function openInBrowser(url: string) {
  if (typeof window === 'undefined') return;
  window.open(url, '_blank', 'noopener,noreferrer');
}

async function savePassword() {
  if (!canManageSettings.value || !form.passwordInput.trim() || passwordTooShort.value) return;
  savingPassword.value = true;
  try {
    const payload: RuntimeWebDAVUpdate = {
      password: form.passwordInput,
      ...(form.enabled && form.username.trim()
        ? { enabled: true, username: form.username.trim() }
        : {}),
    };
    const updated = await settingsApi.updateWebDAV(payload);
    form.passwordInput = '';
    serviceAutoSave.cancel();
    syncServiceFromProps(updated.webdav);
    emit('updated', updated);
    notifySuccess(t('settingsPage.webdav.passwordSaved'));
  } catch (err) {
    notifyError(resolveApiErrorMessage(err, t('settingsPage.webdav.saveFailed')), err);
  } finally {
    savingPassword.value = false;
  }
}

function toggleMount(mount: RuntimeWebDAVMount, nextEnabled: boolean) {
  if (!canManageSettings.value) return;
  mountEnabled[mount.id] = nextEnabled;
  mountsAutoSave.schedule(collectMountsPayload);
}

function cancel() {
  serviceAutoSave.cancel();
  mountsAutoSave.cancel();
}

function dispose() {
  serviceAutoSave.dispose();
  mountsAutoSave.dispose();
}

function reload(source?: RuntimeWebDAVSettings) {
  cancel();
  const next = source ?? props.webdavSettings;
  syncServiceFromProps(next);
  syncMountsFromProps(next);
}

defineExpose({ cancel, dispose, reload, status: serviceAutoSave.status });

onBeforeUnmount(dispose);
</script>

<template>
  <div class="grid gap-6">
    <InfoBar
      tone="info"
      :title="t('settingsPage.webdav.directAccessInfoTitle')"
    >
      {{ t('settingsPage.webdav.directAccessInfoMessage') }}
    </InfoBar>

    <!-- 1. Standalone WebDAV Service Configuration -->
    <SettingsSection :title="t('settingsPage.webdav.serviceTitle')" :description="t('settingsPage.webdav.serviceDescription')">
      <template #actions>
        <AutoSaveStatus
          :status="serviceAutoSave.status.value"
          :labels="resolvedStatusLabels"
          @retry="serviceAutoSave.flush()"
        />
      </template>

      <SettingsCard
        :title="t('settingsPage.webdav.enabled')"
        :description="t('settingsPage.webdav.enabledHint')"
        :invalid="Boolean(fieldErrors.enabled)"
      >
        <template #control>
          <Switch v-model="form.enabled" :disabled="!canManageSettings" :label="t('settingsPage.webdav.enabled')" />
        </template>
        <template v-if="fieldErrors.enabled" #hint>
          <span class="text-danger">{{ t(fieldErrors.enabled) }}</span>
        </template>
      </SettingsCard>

      <SettingsCard :title="t('settingsPage.webdav.endpoint')" :description="t('settingsPage.webdav.endpointHint')">
        <template #control>
          <div class="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
            <code class="max-w-full truncate rounded-control border border-divider bg-muted px-2.5 py-1.5 text-caption text-foreground">{{ webdavRootUrl }}</code>
            <Button variant="secondary" @click="copyText(webdavRootUrl, t('settingsPage.webdav.urlCopied'))">
              <ClipboardList />{{ t('common.copy') }}
            </Button>
            <Button
              variant="secondary"
              :disabled="!persistedEnabled"
              data-testid="webdav-open-root"
              @click="openInBrowser(webdavRootUrl)"
            >
              <Globe />{{ t('settingsPage.webdav.openDirect') }}
            </Button>
          </div>
        </template>
      </SettingsCard>

      <SettingsCard
        :title="t('settingsPage.webdav.username')"
        :invalid="Boolean(fieldErrors.username)"
      >
        <template #control>
          <Input
            v-model="form.username"
            :aria-label="t('settingsPage.webdav.username')"
            :invalid="Boolean(fieldErrors.username)"
            :disabled="!canManageSettings"
            class="w-full sm:w-56"
            autocomplete="off"
          />
        </template>
        <template v-if="fieldErrors.username" #hint>
          <span class="text-danger">{{ t(fieldErrors.username) }}</span>
        </template>
      </SettingsCard>

      <SettingsCard
        :title="t('settingsPage.webdav.password')"
        :description="t('settingsPage.webdav.passwordHint')"
        :invalid="passwordTooShort"
      >
        <template #control>
          <div class="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
            <Badge :tone="passwordConfigured ? 'success' : 'neutral'">
              {{ passwordConfigured ? t('settingsPage.configured') : t('settingsPage.notConfigured') }}
            </Badge>
            <Input
              v-model="form.passwordInput"
              :aria-label="t('settingsPage.webdav.password')"
              :invalid="passwordTooShort"
              :disabled="!canManageSettings"
              class="w-full sm:w-56"
              type="text"
              autocomplete="new-password"
              :placeholder="passwordConfigured ? t('settingsPage.backupPasswordReplacePlaceholder') : t('settingsPage.webdav.passwordPlaceholder')"
            />
            <Button variant="secondary" :disabled="!canManageSettings" @click="generatePassword">
              {{ t('settingsPage.generatePassword') }}
            </Button>
            <Button
              v-if="canManageSettings"
              variant="primary"
              :loading="savingPassword"
              :disabled="!form.passwordInput.trim() || passwordTooShort"
              @click="savePassword"
            >
              {{ t('settingsPage.savePassword') }}
            </Button>
          </div>
        </template>
        <template v-if="passwordTooShort" #hint>
          <span class="text-danger">{{ t('settingsPage.webdav.passwordTooShort') }}</span>
        </template>
      </SettingsCard>
    </SettingsSection>

    <!-- 2. Mounted Read-Only Directories -->
    <SettingsSection :title="t('settingsPage.webdav.mountsTitle')" :description="t('settingsPage.webdav.mountsDescription')">
      <template #actions>
        <AutoSaveStatus
          :status="mountsAutoSave.status.value"
          :labels="resolvedStatusLabels"
          @retry="mountsAutoSave.flush()"
        />
      </template>

      <SettingsCard
        v-for="mount in mounts"
        :key="mount.id"
        :title="mountTitle(mount.id)"
        :description="mountDescription(mount.id)"
      >
        <template #control>
          <div class="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
            <Badge tone="neutral">{{ t('settingsPage.webdav.readOnly') }}</Badge>
            <code class="max-w-full truncate rounded-control border border-divider bg-muted px-2.5 py-1.5 text-caption text-foreground">{{ fullUrl(mount.path) }}</code>
            <Button size="sm" variant="secondary" @click="copyText(fullUrl(mount.path), t('settingsPage.webdav.urlCopied'))">
              <ClipboardList />{{ t('common.copy') }}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              :disabled="!persistedEnabled || !mount.enabled"
              :data-testid="`webdav-open-mount-${mount.id}`"
              @click="openInBrowser(fullUrl(mount.path))"
            >
              <Globe />{{ t('settingsPage.webdav.openDirect') }}
            </Button>
            <Switch
              :model-value="mountEnabled[mount.id] ?? mount.enabled"
              :disabled="!canManageSettings"
              :label="mountTitle(mount.id)"
              @update:model-value="toggleMount(mount, $event)"
            />
          </div>
        </template>
      </SettingsCard>
    </SettingsSection>
  </div>
</template>
