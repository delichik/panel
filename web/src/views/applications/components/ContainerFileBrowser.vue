<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import {
  ArrowLeft,
  Cable,
  ChevronRight,
  Download,
  Eye,
  FileText,
  FolderKanban,
  Package,
  RefreshCcw,
} from '@/icons';
import Badge from '@/components/ui/Badge.vue';
import Button from '@/components/ui/Button.vue';
import Dialog from '@/components/ui/Dialog.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import IconButton from '@/components/ui/IconButton.vue';
import Select from '@/components/ui/Select.vue';
import Skeleton from '@/components/ui/Skeleton.vue';
import InfoBar from '@/components/patterns/InfoBar.vue';
import { useErrorDialog } from '@/components/ui/errorDialog';
import { applicationsApi } from '@/api/applications';
import { saveBlobDownload } from '@/api/download';
import { useI18n } from '@/i18n';
import { formatDateTime } from '@/utils/datetime';
import type {
  ApplicationRuntimeInstance,
  ContainerDirResult,
  ContainerFileEntry,
  ContainerFilePreviewResult,
} from '@/types/applications';

const props = withDefaults(defineProps<{
  applicationId: string;
  instances: ApplicationRuntimeInstance[];
  serverName: (id: string) => string;
  active?: boolean;
}>(), {
  active: true,
});

const { t } = useI18n();
const notifyError = useErrorDialog();

const selectedInstanceId = ref('');
const currentPath = ref('/');
const loading = ref(false);
const loadError = ref('');
const dirResult = ref<ContainerDirResult | null>(null);
const actionPendingPath = ref('');

const previewOpen = ref(false);
const previewLoading = ref(false);
const previewData = ref<ContainerFilePreviewResult | null>(null);

let dirController: AbortController | null = null;
let dirRequestSeq = 0;

function instanceIdOf(item: ApplicationRuntimeInstance): string {
  return String(item.instanceId || item.id || '').trim();
}

const instanceOptions = computed(() => props.instances
  .map((item) => {
    const value = instanceIdOf(item);
    if (!value) return null;
    const node = item.serverName || (item.serverId ? props.serverName(item.serverId) : value);
    const status = String(item.status || '').trim();
    return {
      value,
      label: status ? `${node} (${status})` : node,
      running: status === 'running',
    };
  })
  .filter((item): item is { value: string; label: string; running: boolean } => Boolean(item)));

const breadcrumbs = computed(() => {
  const path = currentPath.value || '/';
  const parts = path.split('/').filter(Boolean);
  const items: Array<{ label: string; path: string }> = [{ label: '/', path: '/' }];
  let acc = '';
  for (const part of parts) {
    acc += `/${part}`;
    items.push({ label: part, path: acc });
  }
  return items;
});

const parentPath = computed(() => {
  const path = currentPath.value || '/';
  if (path === '/') return '/';
  const idx = path.lastIndexOf('/');
  if (idx <= 0) return '/';
  return path.slice(0, idx);
});

function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return '—';
  if (size < 1024) return `${size} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = size / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

function syncDefaultInstance() {
  const options = instanceOptions.value;
  if (!options.length) {
    selectedInstanceId.value = '';
    dirResult.value = null;
    loadError.value = '';
    return;
  }
  if (options.some((opt) => opt.value === selectedInstanceId.value)) {
    return;
  }
  const preferred = options.find((opt) => opt.running) ?? options[0];
  selectedInstanceId.value = preferred.value;
}

async function loadDir(targetPath = currentPath.value) {
  if (!props.active || !props.applicationId || !selectedInstanceId.value) return;
  dirController?.abort();
  const controller = new AbortController();
  dirController = controller;
  const seq = ++dirRequestSeq;

  loading.value = true;
  loadError.value = '';
  try {
    const res = await applicationsApi.listContainerFiles(
      props.applicationId,
      { instanceId: selectedInstanceId.value, path: targetPath || '/' },
      { signal: controller.signal },
    );
    if (seq !== dirRequestSeq) return;
    dirResult.value = res;
    currentPath.value = res.path || '/';
  } catch (err) {
    if (seq !== dirRequestSeq) return;
    if (err instanceof Error && (err.name === 'AbortError' || (err as { code?: string }).code === 'request_aborted')) return;
    loadError.value = err instanceof Error ? err.message : t('applicationsPage.containerFilesLoadFailed');
  } finally {
    if (seq === dirRequestSeq) {
      loading.value = false;
    }
  }
}

function navigateTo(path: string) {
  currentPath.value = path || '/';
  void loadDir(currentPath.value);
}

function goUp() {
  if (currentPath.value === '/') return;
  navigateTo(parentPath.value);
}

function onEntryClick(entry: ContainerFileEntry) {
  if (entry.type === 'dir') {
    navigateTo(entry.path);
  } else if (entry.type === 'file' || entry.type === 'symlink') {
    void openPreview(entry);
  }
}

async function openPreview(entry: ContainerFileEntry) {
  if (!selectedInstanceId.value || previewLoading.value) return;
  actionPendingPath.value = `preview:${entry.path}`;
  previewLoading.value = true;
  try {
    const res = await applicationsApi.previewContainerFile(props.applicationId, {
      instanceId: selectedInstanceId.value,
      path: entry.path,
    });
    previewData.value = res;
    previewOpen.value = true;
  } catch (err) {
    notifyError(err instanceof Error ? err.message : t('applicationsPage.containerFilesPreviewFailed'), err);
  } finally {
    previewLoading.value = false;
    actionPendingPath.value = '';
  }
}

async function downloadEntry(entry: Pick<ContainerFileEntry, 'path' | 'name'>) {
  if (!selectedInstanceId.value || actionPendingPath.value) return;
  actionPendingPath.value = `download:${entry.path}`;
  try {
    const result = await applicationsApi.downloadContainerFile(
      props.applicationId,
      { instanceId: selectedInstanceId.value, path: entry.path },
      entry.name || 'file.bin',
    );
    saveBlobDownload(result);
  } catch (err) {
    notifyError(err instanceof Error ? err.message : t('applicationsPage.containerFilesDownloadFailed'), err);
  } finally {
    actionPendingPath.value = '';
  }
}

watch(
  () => [props.applicationId, props.instances] as const,
  ([nextApp], prev) => {
    const prevApp = prev?.[0];
    if (prev && nextApp !== prevApp) {
      selectedInstanceId.value = '';
      currentPath.value = '/';
      dirResult.value = null;
      loadError.value = '';
    }
    syncDefaultInstance();
    if (props.active && selectedInstanceId.value) {
      void loadDir(currentPath.value);
    }
  },
  { immediate: true, deep: true },
);

watch(selectedInstanceId, (next, prev) => {
  if (next && next !== prev) {
    currentPath.value = '/';
    dirResult.value = null;
    if (props.active) {
      void loadDir('/');
    }
  }
});

watch(
  () => props.active,
  (isActive) => {
    if (isActive && selectedInstanceId.value && !dirResult.value && !loading.value) {
      void loadDir(currentPath.value);
    }
  },
);

onBeforeUnmount(() => {
  dirController?.abort();
});
</script>

<template>
  <div class="grid h-full min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)] gap-3">
    <!-- Toolbar: instance selector + path breadcrumb + actions -->
    <div class="grid gap-2.5 rounded-overlay border border-card-stroke bg-surface p-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <div v-if="instanceOptions.length" class="w-full sm:w-64">
            <Select
              v-model="selectedInstanceId"
              :options="instanceOptions"
              :placeholder="t('applicationsPage.containerFilesSelectNode')"
            />
          </div>
          <Badge tone="neutral">{{ t('applicationsPage.containerFilesReadOnly') }}</Badge>
        </div>
        <div class="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            :disabled="!selectedInstanceId || currentPath === '/' || loading"
            @click="goUp"
          >
            <ArrowLeft />{{ t('applicationsPage.containerFilesUp') }}
          </Button>
          <Button
            size="sm"
            :disabled="!selectedInstanceId"
            :loading="loading"
            @click="loadDir(currentPath)"
          >
            <RefreshCcw />{{ t('common.refresh') }}
          </Button>
        </div>
      </div>

      <nav
        v-if="selectedInstanceId"
        class="flex min-w-0 flex-wrap items-center gap-1 rounded-control border border-divider bg-muted px-2.5 py-1.5 font-mono text-caption"
        :aria-label="t('applicationsPage.containerFilesPath')"
      >
        <template v-for="(crumb, index) in breadcrumbs" :key="crumb.path">
          <ChevronRight v-if="index > 0" class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <button
            v-if="index < breadcrumbs.length - 1"
            type="button"
            class="max-w-full truncate rounded-control px-1 py-0.5 text-accent-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            @click="navigateTo(crumb.path)"
          >
            {{ crumb.label }}
          </button>
          <span
            v-else
            class="max-w-full truncate px-1 py-0.5 font-semibold text-foreground"
            aria-current="page"
          >
            {{ crumb.label }}
          </span>
        </template>
      </nav>
    </div>

    <!-- Scrollable directory contents -->
    <div class="min-h-0 overflow-y-auto pr-1">
      <EmptyState
        v-if="!instanceOptions.length"
        variant="inset"
        :title="t('applicationsPage.containerFilesNoInstances')"
        :description="t('applicationsPage.containerFilesNoInstancesHint')"
      />

      <InfoBar v-else-if="loadError" tone="danger" :title="t('common.loadFailed')">
        <p class="m-0 whitespace-pre-wrap break-words">{{ loadError }}</p>
        <div class="mt-2 flex flex-wrap gap-2">
          <Button size="sm" :loading="loading" @click="loadDir(currentPath)">
            <RefreshCcw />{{ t('common.retry') }}
          </Button>
        </div>
      </InfoBar>

      <div v-else class="grid gap-3">
        <InfoBar v-if="dirResult?.truncated" tone="warning" :title="t('applicationsPage.containerFilesTruncatedTitle')">
          {{ t('applicationsPage.containerFilesTruncatedHint') }}
        </InfoBar>

        <div class="overflow-hidden rounded-overlay border border-card-stroke bg-surface">
          <div class="grid grid-cols-[minmax(0,1fr)_96px_112px_156px_auto] items-center gap-3 border-b border-divider bg-muted px-3 py-2 text-caption font-medium text-secondary-foreground">
            <span>{{ t('common.name') }}</span>
            <span class="hidden text-right sm:block">{{ t('applicationsPage.containerFilesSize') }}</span>
            <span class="hidden font-mono md:block">{{ t('applicationsPage.containerFilesMode') }}</span>
            <span class="hidden lg:block">{{ t('applicationsPage.containerFilesModified') }}</span>
            <span class="text-right">{{ t('common.actions') }}</span>
          </div>

          <div v-if="loading && !dirResult" class="grid gap-2 p-3">
            <Skeleton v-for="n in 6" :key="n" class="h-8 w-full" />
          </div>

          <EmptyState
            v-else-if="dirResult && !dirResult.entries.length"
            variant="inset"
            :title="t('applicationsPage.containerFilesEmptyDir')"
            :description="t('applicationsPage.containerFilesEmptyDirHint')"
          />

          <div v-else-if="dirResult" class="divide-y divide-divider">
            <div
              v-for="entry in dirResult.entries"
              :key="entry.path"
              class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-3 py-2 text-body transition-colors hover:bg-muted/60 sm:grid-cols-[minmax(0,1fr)_96px_auto] md:grid-cols-[minmax(0,1fr)_96px_112px_auto] lg:grid-cols-[minmax(0,1fr)_96px_112px_156px_auto]"
            >
              <button
                type="button"
                class="flex min-w-0 items-center gap-2 rounded-control py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                :class="entry.type === 'dir' || entry.type === 'file' || entry.type === 'symlink' ? 'cursor-pointer' : 'cursor-default'"
                @click="onEntryClick(entry)"
              >
                <FolderKanban v-if="entry.type === 'dir'" class="size-4 shrink-0 text-accent-text" />
                <Cable v-else-if="entry.type === 'symlink'" class="size-4 shrink-0 text-secondary-foreground" />
                <FileText v-else-if="entry.type === 'file'" class="size-4 shrink-0 text-muted-foreground" />
                <Package v-else class="size-4 shrink-0 text-muted-foreground" />
                <span class="min-w-0 truncate font-medium text-foreground">{{ entry.name }}</span>
                <span v-if="entry.linkTarget" class="hidden min-w-0 truncate font-mono text-caption text-muted-foreground sm:inline">
                  -> {{ entry.linkTarget }}
                </span>
              </button>

              <span class="hidden whitespace-nowrap text-right font-mono text-caption text-muted-foreground sm:block">
                {{ entry.type === 'dir' ? '—' : formatBytes(entry.size) }}
              </span>

              <span class="hidden whitespace-nowrap font-mono text-caption text-muted-foreground md:block">
                {{ entry.mode || '—' }}
              </span>

              <span class="hidden whitespace-nowrap text-caption text-muted-foreground lg:block">
                {{ entry.modTime ? formatDateTime(entry.modTime, t('common.never')) : '—' }}
              </span>

              <div class="flex items-center justify-end gap-1">
                <template v-if="entry.type === 'file' || entry.type === 'symlink'">
                  <IconButton
                    size="sm"
                    variant="ghost"
                    :label="t('applicationsPage.containerFilesPreview')"
                    :disabled="Boolean(actionPendingPath)"
                    @click="openPreview(entry)"
                  >
                    <Eye class="size-4" />
                  </IconButton>
                  <IconButton
                    size="sm"
                    variant="ghost"
                    :label="t('common.download')"
                    :disabled="Boolean(actionPendingPath)"
                    @click="downloadEntry(entry)"
                  >
                    <Download class="size-4" />
                  </IconButton>
                </template>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Read-only file preview dialog -->
    <Dialog
      v-model:open="previewOpen"
      size="large"
      :title="previewData?.name || t('applicationsPage.containerFilesPreview')"
      :description="previewData?.path"
    >
      <div v-if="previewData" class="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)] gap-3">
        <div class="flex flex-wrap items-center gap-2 text-caption text-secondary-foreground">
          <Badge tone="neutral">{{ formatBytes(previewData.size) }}</Badge>
          <Badge v-if="previewData.mode" tone="neutral">{{ previewData.mode }}</Badge>
          <span v-if="previewData.modTime">{{ formatDateTime(previewData.modTime, t('common.never')) }}</span>
        </div>

        <InfoBar v-if="previewData.isBinary" tone="info" :title="t('applicationsPage.containerFilesBinaryTitle')">
          {{ t('applicationsPage.containerFilesBinaryHint') }}
        </InfoBar>

        <div v-else class="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] gap-2">
          <InfoBar v-if="previewData.truncated" tone="warning" :title="t('applicationsPage.containerFilesPreviewTruncatedTitle')">
            {{ t('applicationsPage.containerFilesPreviewTruncatedHint') }}
          </InfoBar>
          <pre class="m-0 min-h-0 overflow-auto rounded-control border border-divider bg-muted p-3 font-mono text-caption text-foreground whitespace-pre-wrap break-all">{{ previewData.content }}</pre>
        </div>
      </div>

      <template #footer>
        <div class="flex flex-wrap items-center justify-end gap-2">
          <Button
            v-if="previewData"
            size="sm"
            :disabled="Boolean(actionPendingPath)"
            @click="downloadEntry({ path: previewData.path, name: previewData.name })"
          >
            <Download />{{ t('common.download') }}
          </Button>
          <Button size="sm" variant="ghost" @click="previewOpen = false">{{ t('common.close') }}</Button>
        </div>
      </template>
    </Dialog>
  </div>
</template>
