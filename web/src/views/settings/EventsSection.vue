<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { RotateCcw } from '@/icons';
import { settingsApi } from '@/api/settings';
import Badge from '@/components/ui/Badge.vue';
import Button from '@/components/ui/Button.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SearchInput from '@/components/ui/SearchInput.vue';
import Select from '@/components/ui/Select.vue';
import ToggleButton from '@/components/ui/ToggleButton.vue';
import AutoSaveStatus from '@/components/patterns/AutoSaveStatus.vue';
import SettingsCard from '@/components/patterns/SettingsCard.vue';
import SettingsSection from '@/components/patterns/SettingsSection.vue';
import { useDebouncedAutoSave, type AutoSaveStatusLabels } from '@/composables/useDebouncedAutoSave';
import { useI18n } from '@/i18n';
import type {
  EventCatalogItem,
  EventLevel,
  EventNotifyMinLevel,
  RuntimeEventsSettings,
  RuntimeEventsUpdate,
  RuntimeSettings,
} from '@/types/settings';

const props = defineProps<{
  events?: RuntimeEventsSettings;
  disabled?: boolean;
  statusLabels: AutoSaveStatusLabels;
}>();

const emit = defineEmits<{
  updated: [next: RuntimeSettings];
}>();

const { t } = useI18n();

const LEVEL_RANK: Record<EventNotifyMinLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
  off: 4,
};

const notifyMinLevel = ref<EventNotifyMinLevel>('info');
const levelOverrides = reactive<Record<string, EventLevel>>({});
const search = ref('');
const selectedGroup = ref('');
const customizedOnly = ref(false);

const catalog = computed<EventCatalogItem[]>(() => props.events?.catalog ?? []);

const notifyMinLevelOptions = computed(() => [
  { value: 'debug', label: t('settingsPage.events.notifyOption.debug') },
  { value: 'info', label: t('settingsPage.events.notifyOption.info') },
  { value: 'warn', label: t('settingsPage.events.notifyOption.warn') },
  { value: 'error', label: t('settingsPage.events.notifyOption.error') },
  { value: 'off', label: t('settingsPage.events.notifyOption.off') },
]);

const eventLevelOptions = computed(() => [
  { value: 'debug', label: t('activity.level.debug') },
  { value: 'info', label: t('activity.level.info') },
  { value: 'warn', label: t('activity.level.warning') },
  { value: 'error', label: t('activity.level.error') },
]);

const groupOrder = computed(() => {
  const seen: string[] = [];
  for (const item of catalog.value) {
    if (!seen.includes(item.group)) seen.push(item.group);
  }
  return seen;
});

const groupOptions = computed(() => [
  { value: '', label: t('settingsPage.events.allGroups') },
  ...groupOrder.value.map((group) => ({ value: group, label: groupLabel(group) })),
]);

function groupLabel(group: string): string {
  const key = `settingsPage.events.groups.${group}`;
  const label = t(key);
  return label === key ? group : label;
}

function itemLabel(itemKey: string): string {
  const key = `settingsPage.events.items.${itemKey}`;
  const label = t(key);
  return label === key ? itemKey : label;
}

function levelLabel(level: EventLevel): string {
  const key = level === 'warn' ? 'activity.level.warning' : `activity.level.${level}`;
  const label = t(key);
  return label === key ? level : label;
}

function levelTone(level: EventLevel): 'neutral' | 'info' | 'warning' | 'danger' {
  switch (level) {
    case 'error':
      return 'danger';
    case 'warn':
      return 'warning';
    case 'info':
      return 'info';
    default:
      return 'neutral';
  }
}

function effectiveLevel(item: EventCatalogItem): EventLevel {
  return levelOverrides[item.key] ?? item.defaultLevel;
}

function isCustomized(item: EventCatalogItem): boolean {
  const override = levelOverrides[item.key];
  return Boolean(override && override !== item.defaultLevel);
}

function willNotify(level: EventLevel): boolean {
  if (notifyMinLevel.value === 'off') return false;
  return LEVEL_RANK[level] >= LEVEL_RANK[notifyMinLevel.value];
}

const customizedCount = computed(() => catalog.value.filter((item) => isCustomized(item)).length);

const filteredGroups = computed(() => {
  const q = search.value.trim().toLowerCase();
  const grouped = new Map<string, EventCatalogItem[]>();
  for (const item of catalog.value) {
    if (selectedGroup.value && item.group !== selectedGroup.value) continue;
    if (customizedOnly.value && !isCustomized(item)) continue;
    if (q) {
      const name = itemLabel(item.key).toLowerCase();
      const group = groupLabel(item.group).toLowerCase();
      if (!name.includes(q) && !item.key.toLowerCase().includes(q) && !group.includes(q)) continue;
    }
    const list = grouped.get(item.group) ?? [];
    list.push(item);
    grouped.set(item.group, list);
  }
  return Array.from(grouped.entries()).map(([group, items]) => ({ group, items }));
});

function buildPayload(): RuntimeEventsUpdate {
  const cleaned: Record<string, EventLevel> = {};
  for (const item of catalog.value) {
    const override = levelOverrides[item.key];
    if (override && override !== item.defaultLevel) {
      cleaned[item.key] = override;
    }
  }
  return {
    notifyMinLevel: notifyMinLevel.value,
    levelOverrides: cleaned,
  };
}

function syncFromProps(source?: RuntimeEventsSettings) {
  if (!source) return;
  notifyMinLevel.value = source.notifyMinLevel ?? 'info';
  for (const key of Object.keys(levelOverrides)) {
    delete levelOverrides[key];
  }
  for (const [key, value] of Object.entries(source.levelOverrides ?? {})) {
    levelOverrides[key] = value;
  }
}

const autoSave = useDebouncedAutoSave<RuntimeEventsUpdate, RuntimeSettings>({
  save: (payload) => settingsApi.updateEvents(payload),
  onSaved: (saved) => {
    emit('updated', saved);
  },
});

watch(
  () => props.events,
  (next) => {
    if (autoSave.status.value === 'saving' || autoSave.status.value === 'pending') return;
    syncFromProps(next);
  },
  { immediate: true },
);

function onNotifyMinLevelChange(value: string) {
  notifyMinLevel.value = value as EventNotifyMinLevel;
  autoSave.schedule(buildPayload);
}

function onEventLevelChange(item: EventCatalogItem, value: string) {
  const next = value as EventLevel;
  if (next === item.defaultLevel) {
    delete levelOverrides[item.key];
  } else {
    levelOverrides[item.key] = next;
  }
  autoSave.schedule(buildPayload);
}

function resetItem(item: EventCatalogItem) {
  if (!levelOverrides[item.key]) return;
  delete levelOverrides[item.key];
  autoSave.schedule(buildPayload);
}

function resetAll() {
  if (customizedCount.value === 0) return;
  for (const key of Object.keys(levelOverrides)) {
    delete levelOverrides[key];
  }
  autoSave.schedule(buildPayload);
}

function cancel() {
  autoSave.cancel();
}

function dispose() {
  autoSave.dispose();
}

function reload(source?: RuntimeEventsSettings) {
  autoSave.cancel();
  syncFromProps(source ?? props.events);
}

defineExpose({ cancel, dispose, reload, status: autoSave.status });
</script>

<template>
  <div class="space-y-4">
    <SettingsSection
      :title="t('settingsPage.events.notifyTitle')"
      :description="t('settingsPage.events.notifyDescription')"
    >
      <template #actions>
        <AutoSaveStatus
          :status="autoSave.status.value"
          :labels="statusLabels"
          @retry="autoSave.flush()"
        />
      </template>

      <SettingsCard
        :title="t('settingsPage.events.notifyMinLevelLabel')"
        :description="t('settingsPage.events.notifyMinLevelHelp')"
      >
        <template #control>
          <Select
            class="w-full sm:w-64"
            :model-value="notifyMinLevel"
            :options="notifyMinLevelOptions"
            :disabled="disabled"
            :aria-label="t('settingsPage.events.notifyMinLevelLabel')"
            @update:model-value="onNotifyMinLevelChange"
          />
        </template>
      </SettingsCard>
    </SettingsSection>

    <SettingsSection
      :title="t('settingsPage.events.levelsTitle')"
      :description="t('settingsPage.events.levelsDescription')"
    >
      <template #actions>
        <div class="flex flex-wrap items-center gap-2">
          <Badge v-if="customizedCount > 0" tone="info">
            {{ t('settingsPage.events.customizedCount', { count: customizedCount }) }}
          </Badge>
          <Button
            size="sm"
            variant="secondary"
            :disabled="disabled || customizedCount === 0"
            @click="resetAll"
          >
            <RotateCcw class="h-3.5 w-3.5" />
            {{ t('settingsPage.events.resetAll') }}
          </Button>
        </div>
      </template>

      <div class="flex flex-wrap items-center gap-2">
        <SearchInput
          v-model="search"
          class="min-w-48 flex-1"
          :placeholder="t('settingsPage.events.searchPlaceholder')"
        />
        <Select
          v-model="selectedGroup"
          class="w-44"
          :options="groupOptions"
          :aria-label="t('settingsPage.events.groupFilter')"
        />
        <ToggleButton
          :model-value="customizedOnly"
          size="sm"
          :label="t('settingsPage.events.customizedOnly')"
          @update:model-value="customizedOnly = $event"
        />
      </div>

      <EmptyState
        v-if="filteredGroups.length === 0"
        :title="t('settingsPage.events.emptyTitle')"
        :description="t('settingsPage.events.emptyDescription')"
      />

      <div v-else class="space-y-4">
        <div v-for="group in filteredGroups" :key="group.group" class="space-y-1.5">
          <div class="flex items-center justify-between px-1">
            <h3 class="text-caption font-semibold text-muted-foreground">
              {{ groupLabel(group.group) }}
            </h3>
            <span class="text-caption text-muted-foreground">
              {{ group.items.length }}
            </span>
          </div>
          <div class="divide-y divide-divider rounded-overlay border border-card-stroke bg-card">
            <div
              v-for="item in group.items"
              :key="item.key"
              class="flex flex-col gap-2 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between"
            >
              <div class="min-w-0 flex-1 space-y-0.5">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="text-body font-medium text-foreground">
                    {{ itemLabel(item.key) }}
                  </span>
                  <Badge v-if="isCustomized(item)" tone="info">
                    {{ t('settingsPage.events.customizedBadge') }}
                  </Badge>
                </div>
                <div class="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
                  <code class="font-mono text-caption">{{ item.key }}</code>
                  <span>·</span>
                  <span>
                    {{ t('settingsPage.events.defaultLevelLabel', { level: levelLabel(item.defaultLevel) }) }}
                  </span>
                </div>
              </div>

              <div class="flex shrink-0 flex-wrap items-center gap-2">
                <Badge :tone="willNotify(effectiveLevel(item)) ? levelTone(effectiveLevel(item)) : 'neutral'">
                  {{ willNotify(effectiveLevel(item)) ? t('settingsPage.events.willNotify') : t('settingsPage.events.muted') }}
                </Badge>
                <Select
                  class="w-32"
                  :model-value="effectiveLevel(item)"
                  :options="eventLevelOptions"
                  :disabled="disabled"
                  :aria-label="itemLabel(item.key)"
                  @update:model-value="onEventLevelChange(item, $event)"
                />
                <Button
                  size="sm"
                  variant="ghost"
                  :disabled="disabled || !isCustomized(item)"
                  :aria-label="t('settingsPage.events.resetItem')"
                  @click="resetItem(item)"
                >
                  <RotateCcw class="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </SettingsSection>
  </div>
</template>
