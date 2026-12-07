// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import LabelTip from './LabelTip.vue';
import FormField from './FormField.vue';
import SettingsCard from './SettingsCard.vue';

describe('LabelTip and :tip integration', () => {
  it('renders an info button with accessible label and omits when text is empty', () => {
    const empty = mount(LabelTip, { props: { text: '' } });
    expect(empty.find('[data-label-tip]').exists()).toBe(false);

    const wrapper = mount(LabelTip, { props: { text: 'Concise guidance' } });
    const btn = wrapper.find('[data-label-tip]');
    expect(btn.exists()).toBe(true);
    expect(btn.attributes('aria-label')).toBe('Concise guidance');
  });

  it('renders LabelTip inline inside FormField when tip prop is set', () => {
    const wrapper = mount(FormField, {
      props: { label: 'Prefix', tip: 'Matches image prefix' },
      slots: { default: '<input />' },
    });
    expect(wrapper.find('[data-label-tip]').exists()).toBe(true);
    expect(wrapper.find('[data-label-tip]').attributes('aria-label')).toBe('Matches image prefix');
  });

  it('renders LabelTip inline inside SettingsCard when tip prop is set', () => {
    const wrapper = mount(SettingsCard, {
      props: { title: 'Auto update', tip: 'Runs daily in UTC' },
    });
    expect(wrapper.find('[data-label-tip]').exists()).toBe(true);
    expect(wrapper.find('[data-label-tip]').attributes('aria-label')).toBe('Runs daily in UTC');
  });
});
