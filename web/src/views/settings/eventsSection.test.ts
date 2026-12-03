// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EventsSection from './EventsSection.vue';
import Select from '@/components/ui/Select.vue';
import { settingsApi } from '@/api/settings';
import { mockEventCatalog, mockRuntimeSettings } from '@/mocks/settings';
import type { RuntimeEventsSettings, RuntimeSettings } from '@/types/settings';

const statusLabels = {
  saving: 'Saving…',
  saved: 'Saved',
  failed: 'Failed',
  invalid: 'Invalid',
  retry: 'Retry',
};

function sampleEvents(overrides: Partial<RuntimeEventsSettings> = {}): RuntimeEventsSettings {
  return {
    notifyMinLevel: 'info',
    levelOverrides: {},
    catalog: mockEventCatalog.slice(0, 4),
    ...overrides,
  };
}

describe('EventsSection', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('auto-saves notification minimum level and per-event level overrides after 500ms debounce', async () => {
    const updateMock = vi.spyOn(settingsApi, 'updateEvents').mockImplementation(async (payload) => ({
      ...mockRuntimeSettings,
      events: {
        notifyMinLevel: payload.notifyMinLevel ?? 'info',
        levelOverrides: (payload.levelOverrides ?? {}) as Record<string, 'debug' | 'info' | 'warn' | 'error'>,
        catalog: mockEventCatalog.slice(0, 4),
      },
    } as RuntimeSettings));

    const wrapper = mount(EventsSection, {
      props: {
        events: sampleEvents(),
        statusLabels,
      },
    });

    // Selects: [0] notifyMinLevel, [1] group filter, [2..] event level selects.
    const selects = wrapper.findAllComponents(Select);
    expect(selects.length).toBeGreaterThanOrEqual(6);

    // Change notification minimum level to warn.
    selects[0]!.vm.$emit('update:modelValue', 'warn');
    // Customize server_agent_check (default debug) to warn.
    selects[2]!.vm.$emit('update:modelValue', 'warn');

    expect(updateMock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    await flushPromises();

    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateMock).toHaveBeenCalledWith({
      notifyMinLevel: 'warn',
      levelOverrides: { server_agent_check: 'warn' },
    });
    expect(wrapper.emitted('updated')).toHaveLength(1);
  });

  it('resets customized events back to defaults', async () => {
    const updateMock = vi.spyOn(settingsApi, 'updateEvents').mockResolvedValue({
      ...mockRuntimeSettings,
      events: sampleEvents(),
    });

    const wrapper = mount(EventsSection, {
      props: {
        events: sampleEvents({
          levelOverrides: { server_agent_check: 'warn' },
        }),
        statusLabels,
      },
    });

    const resetAllButton = wrapper.findAll('button').find((btn) => btn.text().includes('Reset all') || btn.text().includes('全部恢复默认'));
    expect(resetAllButton).toBeTruthy();
    await resetAllButton!.trigger('click');

    vi.advanceTimersByTime(500);
    await flushPromises();

    expect(updateMock).toHaveBeenCalledWith({
      notifyMinLevel: 'info',
      levelOverrides: {},
    });
  });
});
