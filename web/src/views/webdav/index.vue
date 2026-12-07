<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { RefreshCcw } from '@/icons';
import { settingsApi } from '@/api/settings';
import Button from '@/components/ui/Button.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import Skeleton from '@/components/ui/Skeleton.vue';
import ConsolePage from '@/components/templates/ConsolePage.vue';
import SettingsCard from '@/components/patterns/SettingsCard.vue';
import SettingsSection from '@/components/patterns/SettingsSection.vue';
import type { AutoSaveStatusLabels } from '@/composables/useDebouncedAutoSave';
import { useI18n } from '@/i18n';
import type { RuntimeSettings } from '@/types/settings';
import { createLatestRequestGuard } from '@/views/_shared/requestState';
import WebDAVSettingsSection from '@/views/settings/components/WebDAVSettingsSection.vue';

const { t } = useI18n();

const runtime = ref<RuntimeSettings | null>(null);
const loading = ref(false);
const error = ref('');
const requests = createLatestRequestGuard();
const sectionRef = ref<{ cancel: () => void; dispose: () => void; reload: (source?: RuntimeSettings['webdav']) => void } | null>(null);

const autoSaveLabels = computed<AutoSaveStatusLabels>(() => ({
  saving: t('settingsPage.autoSave.saving'),
  saved: t('settingsPage.autoSave.saved'),
  failed: t('settingsPage.autoSave.failed'),
  invalid: t('settingsPage.autoSave.invalid'),
  retry: t('common.retry'),
}));

async function load() {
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
  sectionRef.value?.reload(runtime.value?.webdav);
}

onMounted(() => {
  void load();
});

onBeforeUnmount(() => {
  sectionRef.value?.dispose();
});
</script>

<template>
  <ConsolePage width="content" :body-scroll="true" :title="t('routes.webdav.title')">
    <template #actions>
      <Button size="sm" :loading="loading" @click="refresh"><RefreshCcw />{{ t('common.refresh') }}</Button>
    </template>

    <div class="pb-6">
      <div v-if="loading && !runtime" class="grid gap-4">
        <SettingsSection :title="t('settingsPage.webdav.serviceTitle')">
          <SettingsCard :title="t('settingsPage.webdav.enabled')">
            <template #control><Skeleton class="h-5 w-10 rounded-pill" /></template>
          </SettingsCard>
          <SettingsCard :title="t('settingsPage.webdav.endpoint')">
            <template #control><Skeleton class="h-8 w-full sm:w-72" /></template>
          </SettingsCard>
          <SettingsCard :title="t('settingsPage.webdav.username')">
            <template #control><Skeleton class="h-8 w-full sm:w-56" /></template>
          </SettingsCard>
          <SettingsCard :title="t('settingsPage.webdav.password')">
            <template #control><Skeleton class="h-8 w-full sm:w-64" /></template>
          </SettingsCard>
        </SettingsSection>
        <SettingsSection :title="t('settingsPage.webdav.mountsTitle')">
          <SettingsCard :title="t('settingsPage.webdav.mount.backups.title')">
            <template #control><Skeleton class="h-8 w-full sm:w-72" /></template>
          </SettingsCard>
        </SettingsSection>
      </div>

      <EmptyState v-else-if="error && !runtime" variant="inset" :title="t('common.loadFailed')" :description="error">
        <template #actions>
          <Button size="sm" :loading="loading" @click="load"><RefreshCcw />{{ t('common.retry') }}</Button>
        </template>
      </EmptyState>

      <WebDAVSettingsSection
        v-else
        ref="sectionRef"
        :webdav-settings="runtime?.webdav"
        :status-labels="autoSaveLabels"
        @updated="runtime = $event"
      />
    </div>
  </ConsolePage>
</template>
