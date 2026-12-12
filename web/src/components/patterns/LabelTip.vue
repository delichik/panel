<script setup lang="ts">
import { Info } from '@/icons';
import Tooltip from '@/components/ui/Tooltip.vue';

/**
 * Compact inline info icon placed right after a field label or settings title.
 * Shows concise guidance on hover or keyboard focus via the shared WinUI Tooltip.
 */
defineProps<{
  text: string;
  ariaLabel?: string;
}>();
</script>

<template>
  <Tooltip v-if="text" :text="text" trigger-class="inline-flex align-middle">
    <button
      type="button"
      data-label-tip
      class="inline-flex size-4 shrink-0 items-center justify-center rounded-control text-muted-foreground transition-fill duration-fast hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      :aria-label="ariaLabel || text"
    >
      <Info class="size-3.5" />
    </button>
  </Tooltip>
</template>
