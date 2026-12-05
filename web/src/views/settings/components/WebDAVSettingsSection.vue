<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { settingsApi } from '@/api/settings';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import { useSuccessToast } from '@/components/ui/toast';
import { useErrorDialog } from '@/components/ui/errorDialog';
import Badge from '@/components/ui/Badge.vue';
import Button from '@/components/ui/Button.vue';
import Input from '@/components/ui/Input.vue';
import Switch from '@/components/ui/Switch.vue';
import InfoBar from '@/components/patterns/InfoBar.vue';
import SettingsCard from '@/components/patterns/SettingsCard.vue';
import SettingsSection from '@/components/patterns/SettingsSection.vue';
import { ClipboardList, Globe } from '@/icons';
import type { RuntimeSettings, RuntimeWebDAVMount, RuntimeWebDAVSettings } from '@/types/settings';

function resolveApiErrorMessage(err: unknown, fallback: string) {
  return err instanceof Error && err.message ? err.message : fallback;
}

const props = defineProps<{
  webdavSettings?: RuntimeWebDAVSettings;
}>();

const emit = defineEmits<{
  (e: 'updated', settings: RuntimeSettings): void;
}>();

const { t } = useI18n();
const session = useSessionStore();
const notifySuccess = useSuccessToast();
const notifyError = useErrorDialog();

const canManageSettings = computed(() => !session.ready || session.can('settings.manage'));

const form = reactive({
  enabled: false,
  username: 'webdav',
  passwordInput: '',
});

const saving = ref(false);
const savingMountId = ref<string | null>(null);

const persistedEnabled = computed(() => Boolean(props.webdavSettings?.enabled));
const passwordConfigured = computed(() => Boolean(props.webdavSettings?.passwordConfigured));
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

function fullUrl(relativePath: string): string {
  const normalized = relativePath.startsWith('/') ? relativePath : `/${relativePath}`;
  if (typeof window === 'undefined') return normalized;
  return `${window.location.origin}${normalized}`;
}

function syncFromProps(cfg?: RuntimeWebDAVSettings) {
  if (!cfg) return;
  form.enabled = Boolean(cfg.enabled);
  form.username = cfg.username || 'webdav';
}

watch(
  () => props.webdavSettings,
  (next) => syncFromProps(next),
  { immediate: true, deep: true },
);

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

async function saveWebDAV() {
  if (!canManageSettings.value) return;
  saving.value = true;
  try {
    const updated = await settingsApi.updateWebDAV({
      enabled: form.enabled,
      username: form.username.trim(),
      ...(form.passwordInput.trim() ? { password: form.passwordInput } : {}),
    });
    form.passwordInput = '';
    emit('updated', updated);
    notifySuccess(t('settingsPage.webdav.saved'));
  } catch (err) {
    notifyError(resolveApiErrorMessage(err, t('settingsPage.webdav.saveFailed')));
  } finally {
    saving.value = false;
  }
}

async function toggleMount(mount: RuntimeWebDAVMount, nextEnabled: boolean) {
  if (!canManageSettings.value || savingMountId.value) return;
  savingMountId.value = mount.id;
  try {
    const updated = await settingsApi.updateWebDAV({
      mounts: [{ id: mount.id, enabled: nextEnabled }],
    });
    emit('updated', updated);
    notifySuccess(t('settingsPage.webdav.mountSaved'));
  } catch (err) {
    notifyError(resolveApiErrorMessage(err, t('settingsPage.webdav.saveFailed')));
  } finally {
    savingMountId.value = null;
  }
}
</script>

<template>
  <div class="grid gap-6">
    <InfoBar
      tone="info"
      :title="t('settingsPage.webdav.directAccessInfoTitle')"
      :message="t('settingsPage.webdav.directAccessInfoMessage')"
    />

    <!-- 1. Standalone WebDAV Service Configuration -->
    <SettingsSection :title="t('settingsPage.webdav.serviceTitle')" :description="t('settingsPage.webdav.serviceDescription')">
      <SettingsCard :title="t('settingsPage.webdav.enabled')" :description="t('settingsPage.webdav.enabledHint')">
        <template #control>
          <Switch v-model="form.enabled" :disabled="!canManageSettings" :label="t('settingsPage.webdav.enabled')" />
        </template>
      </SettingsCard>

      <SettingsCard :title="t('settingsPage.webdav.endpoint')" :description="t('settingsPage.webdav.endpointHint')">
        <template #control>
          <div class="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
            <code class="max-w-full truncate rounded-control border border-divider bg-surface-subtle px-2.5 py-1.5 text-caption text-foreground">{{ webdavRootUrl }}</code>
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

      <SettingsCard :title="t('settingsPage.webdav.username')">
        <template #control>
          <Input v-model="form.username" :disabled="!canManageSettings" class="w-full sm:w-56" autocomplete="off" />
        </template>
      </SettingsCard>

      <SettingsCard :title="t('settingsPage.webdav.password')" :description="t('settingsPage.webdav.passwordHint')">
        <template #control>
          <div class="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
            <Badge :tone="passwordConfigured ? 'success' : 'neutral'">
              {{ passwordConfigured ? t('settingsPage.configured') : t('settingsPage.notConfigured') }}
            </Badge>
            <Input
              v-model="form.passwordInput"
              :disabled="!canManageSettings"
              class="w-full sm:w-56"
              type="text"
              autocomplete="new-password"
              :placeholder="passwordConfigured ? t('settingsPage.backupPasswordReplacePlaceholder') : t('settingsPage.webdav.passwordPlaceholder')"
            />
            <Button variant="secondary" :disabled="!canManageSettings" @click="generatePassword">
              {{ t('settingsPage.generatePassword') }}
            </Button>
          </div>
        </template>
      </SettingsCard>

      <template v-if="canManageSettings" #footer>
        <Button variant="primary" :loading="saving" @click="saveWebDAV">
          {{ t('common.save') }}
        </Button>
      </template>
    </SettingsSection>

    <!-- 2. Mounted Read-Only Directories -->
    <SettingsSection :title="t('settingsPage.webdav.mountsTitle')" :description="t('settingsPage.webdav.mountsDescription')">
      <SettingsCard
        v-for="mount in mounts"
        :key="mount.id"
        :title="mountTitle(mount.id)"
        :description="mountDescription(mount.id)"
      >
        <template #control>
          <div class="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
            <Badge tone="neutral">{{ t('settingsPage.webdav.readOnly') }}</Badge>
            <code class="max-w-full truncate rounded-control border border-divider bg-surface-subtle px-2.5 py-1.5 text-caption text-foreground">{{ fullUrl(mount.path) }}</code>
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
              :model-value="mount.enabled"
              :disabled="!canManageSettings || savingMountId === mount.id"
              :label="mountTitle(mount.id)"
              @update:model-value="toggleMount(mount, $event)"
            />
          </div>
        </template>
      </SettingsCard>
    </SettingsSection>
  </div>
</template>
