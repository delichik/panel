<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { RefreshCcw, UploadCloud } from '@/icons';
import { settingsApi } from '@/api/settings';
import Button from '@/components/ui/Button.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import Skeleton from '@/components/ui/Skeleton.vue';
import ConsolePage from '@/components/templates/ConsolePage.vue';
import SettingsCard from '@/components/patterns/SettingsCard.vue';
import SettingsSection from '@/components/patterns/SettingsSection.vue';
import type { AutoSaveStatusLabels } from '@/composables/useDebouncedAutoSave';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import type { RuntimeSettings } from '@/types/settings';
import { createLatestRequestGuard } from '@/views/_shared/requestState';
import BackupSettingsSection from '@/views/settings/components/BackupSettingsSection.vue';

const { t } = useI18n();
const session = useSessionStore();

const runtime = ref<RuntimeSettings | null>(null);
const loading = ref(false);
const error = ref('');
const requests = createLatestRequestGuard();
const sectionRef = ref<{ cancel: () => void; dispose: () => void; reload: (source?: RuntimeSettings['backup']) => void } | null>(null);

const canReadRuntime = computed(() => !session.ready || session.can('settings.view'));

const autoSaveLabels = computed<AutoSaveStatusLabels>(() => ({
  saving: t('settingsPage.autoSave.saving'),
  saved: t('settingsPage.autoSave.saved'),
  failed: t('settingsPage.autoSave.failed'),
  invalid: t('settingsPage.autoSave.invalid'),
  retry: t('common.retry'),
}));

async function load() {
  if (!canReadRuntime.value) {
    error.value = '';
    loading.value = false;
    return;
  }
  const token = requests.begin();
  loading.value = true;
  error.value = '';
  try {
    const next = await settingsApi.runtime();
    if (!requests.isCurrent(token)) return;
    runtime.value = next;
  } catch (err) {
    if (!requests.isCurrent(token)) return;
    error.value = err instanceof Error && err.message ? err.message : t('common.loadFailed');
  } finally {
    if (requests.isCurrent(token)) loading.value = false;
  }
}

async function refresh() {
  await load();
  sectionRef.value?.reload(runtime.value?.backup);
}

onMounted(() => {
  void load();
});

onBeforeUnmount(() => {
  sectionRef.value?.dispose();
});
</script>

<template>
  <ConsolePage width="content" :body-scroll="true" :title="t('routes.backups.title')">
    <template #actions>
      <Button size="sm" :loading="loading" @click="refresh"><RefreshCcw />{{ t('common.refresh') }}</Button>
    </template>

    <div class="pb-6">
      <div v-if="canReadRuntime && loading && !runtime" class="grid gap-4">
        <SettingsSection :title="t('settingsPage.backupPolicyTitle')">
          <SettingsCard :title="t('settingsPage.backupEncryptionPassword')">
            <template #control><Skeleton class="h-8 w-full sm:w-64" /></template>
          </SettingsCard>
          <SettingsCard :title="t('settingsPage.backupSystemScheduled')">
            <template #control><Skeleton class="h-5 w-10 rounded-pill" /></template>
          </SettingsCard>
          <SettingsCard :title="t('settingsPage.backupAppsEnabled')">
            <template #control><Skeleton class="h-5 w-10 rounded-pill" /></template>
          </SettingsCard>
        </SettingsSection>
        <SettingsSection :title="t('settingsPage.restore')">
          <SettingsCard :title="t('settingsPage.backupPassword')">
            <template #control><Skeleton class="h-8 w-full sm:w-64" /></template>
          </SettingsCard>
          <SettingsCard stacked>
            <template #control><Skeleton class="h-8 w-44" /></template>
          </SettingsCard>
          <template #footer>
            <Button class="max-sm:w-full" variant="danger" disabled><UploadCloud />{{ t('settingsPage.confirmRestore') }}</Button>
          </template>
        </SettingsSection>
      </div>

      <EmptyState v-else-if="canReadRuntime && error && !runtime" variant="inset" :title="t('common.loadFailed')" :description="error">
        <template #actions>
          <Button size="sm" :loading="loading" @click="load"><RefreshCcw />{{ t('common.retry') }}</Button>
        </template>
      </EmptyState>

      <BackupSettingsSection
        v-else
        ref="sectionRef"
        :backup-settings="runtime?.backup"
        :status-labels="autoSaveLabels"
        @updated="runtime = $event"
      />
    </div>
  </ConsolePage>
</template>
