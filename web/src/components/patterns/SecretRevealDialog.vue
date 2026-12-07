<script setup lang="ts">
import { reactive, ref, watch } from 'vue';
import { Check, Download, Eye } from '@/icons';
import { saveBlobDownload } from '@/api/download';
import Button from '@/components/ui/Button.vue';
import Dialog from '@/components/ui/Dialog.vue';
import InfoBar from '@/components/patterns/InfoBar.vue';
import Skeleton from '@/components/ui/Skeleton.vue';

export interface SecretRevealItem {
  key: string;
  label: string;
  value: string;
  multiline?: boolean;
  filename?: string;
  /** When false, value is shown directly (e.g. public certificate or username). Defaults to true. */
  masked?: boolean;
}

const props = withDefaults(defineProps<{
  open: boolean;
  title: string;
  loading?: boolean;
  error?: string;
  items: SecretRevealItem[];
  closeLabel: string;
  showLabel: string;
  hideLabel: string;
  copyLabel: string;
  copiedLabel: string;
  downloadLabel: string;
  emptyLabel?: string;
}>(), {
  loading: false,
  error: '',
  emptyLabel: '',
});

const emit = defineEmits<{
  'update:open': [value: boolean];
}>();

const visibleKeys = reactive<Record<string, boolean>>({});
const copiedKey = ref('');
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

watch(() => props.open, (isOpen) => {
  if (!isOpen) {
    Object.keys(visibleKeys).forEach((k) => { delete visibleKeys[k]; });
    copiedKey.value = '';
    if (copiedTimer) clearTimeout(copiedTimer);
  }
});

function isVisible(item: SecretRevealItem): boolean {
  if (item.masked === false) return true;
  return Boolean(visibleKeys[item.key]);
}

function toggleVisible(item: SecretRevealItem) {
  visibleKeys[item.key] = !isVisible(item);
}

async function copyItem(item: SecretRevealItem) {
  if (!item.value) return;
  try {
    await navigator.clipboard.writeText(item.value);
    copiedKey.value = item.key;
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => { copiedKey.value = ''; }, 1800);
  } catch {
    // Clipboard may be unavailable in non-HTTPS contexts; ignore silently.
  }
}

function downloadItem(item: SecretRevealItem) {
  if (!item.value) return;
  const filename = item.filename || `${item.key}.txt`;
  saveBlobDownload({
    blob: new Blob([item.value], { type: 'text/plain;charset=utf-8' }),
    filename,
  });
}
</script>

<template>
  <Dialog
    :open="open"
    :title="title"
    :close-label="closeLabel"
    size="default"
    @update:open="emit('update:open', $event)"
  >
    <div class="grid gap-3">
      <template v-if="loading">
        <Skeleton class="h-10 w-full" />
        <Skeleton class="h-24 w-full" />
      </template>

      <InfoBar v-else-if="error" tone="danger">{{ error }}</InfoBar>

      <p v-else-if="!items.length" class="m-0 text-body text-muted-foreground">{{ emptyLabel }}</p>

      <div
        v-for="item in items"
        v-else
        :key="item.key"
        class="grid gap-1.5 rounded-control border border-stroke bg-card p-3"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-caption font-medium text-muted-foreground">{{ item.label }}</span>
          <div class="flex flex-wrap items-center gap-1">
            <Button
              v-if="item.masked !== false"
              size="sm"
              variant="ghost"
              @click="toggleVisible(item)"
            >
              <Eye />{{ isVisible(item) ? hideLabel : showLabel }}
            </Button>
            <Button size="sm" variant="ghost" @click="copyItem(item)">
              <Check v-if="copiedKey === item.key" />
              {{ copiedKey === item.key ? copiedLabel : copyLabel }}
            </Button>
            <Button
              v-if="item.filename"
              size="sm"
              variant="ghost"
              @click="downloadItem(item)"
            >
              <Download />{{ downloadLabel }}
            </Button>
          </div>
        </div>

        <pre
          v-if="item.multiline"
          class="m-0 max-h-60 overflow-auto rounded-control border border-divider bg-muted p-2.5 font-mono text-caption text-foreground whitespace-pre-wrap break-all"
        >{{ isVisible(item) ? item.value : '••••••••••••••••••••••••••••••••' }}</pre>
        <code
          v-else
          class="block overflow-x-auto rounded-control border border-divider bg-muted px-2.5 py-1.5 font-mono text-body text-foreground break-all"
        >{{ isVisible(item) ? item.value : '••••••••••••••••' }}</code>
      </div>
    </div>
    <template #footer>
      <div class="flex w-full justify-end">
        <Button variant="secondary" @click="emit('update:open', false)">{{ closeLabel }}</Button>
      </div>
    </template>
  </Dialog>
</template>
