// @vitest-environment jsdom
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Tabs, type TabItem } from '../Tabs';

const tabs: TabItem[] = [
  { value: 'overview', label: 'Overview' },
  { value: 'metrics', label: 'Metrics' },
  { value: 'logs', label: 'Logs', disabled: true },
  { value: 'settings', label: 'Settings' },
];

function TabsHarness({
  initial = 'overview',
  onChange,
}: {
  initial?: string;
  onChange?: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <Tabs
      ariaLabel="Server sections"
      tabs={tabs}
      value={value}
      variant="pill"
      onChange={(next) => {
        onChange?.(next);
        setValue(next);
      }}
    />
  );
}

function tab(name: string) {
  return screen.getByRole('tab', { name });
}

describe('Tabs', () => {
  it('renders an accessible tablist with the selected tab in the tab order', () => {
    render(<TabsHarness />);
    expect(screen.getByRole('tablist', { name: 'Server sections' })).toBeInTheDocument();
    expect(tab('Overview')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Overview')).toHaveAttribute('tabindex', '0');
    expect(tab('Overview')).toHaveAttribute('id', 'ui-tab-overview');
    expect(tab('Metrics')).toHaveAttribute('aria-selected', 'false');
    expect(tab('Metrics')).toHaveAttribute('tabindex', '-1');
    expect(tab('Logs')).toBeDisabled();
    expect(tab('Settings')).toHaveAttribute('tabindex', '-1');
  });

  it('clicking a tab selects it', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<TabsHarness onChange={onChange} />);
    await user.click(tab('Metrics'));
    expect(onChange).toHaveBeenCalledWith('metrics');
    expect(tab('Metrics')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Metrics')).toHaveAttribute('tabindex', '0');
    expect(tab('Overview')).toHaveAttribute('aria-selected', 'false');
  });

  it('moving with arrow keys selects the next tab and wraps', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<TabsHarness onChange={onChange} />);
    tab('Overview').focus();

    await user.keyboard('{ArrowRight}');
    expect(tab('Metrics')).toHaveFocus();
    expect(tab('Metrics')).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{ArrowRight}');
    // Disabled "Logs" is skipped.
    expect(tab('Settings')).toHaveFocus();
    expect(tab('Settings')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Logs')).toHaveAttribute('aria-selected', 'false');

    await user.keyboard('{ArrowRight}');
    expect(tab('Overview')).toHaveFocus();
    expect(tab('Overview')).toHaveAttribute('aria-selected', 'true');
    expect(onChange.mock.calls.map(([value]) => value)).toEqual(['metrics', 'settings', 'overview']);
  });

  it('moving with ArrowLeft wraps backwards and skips disabled tabs', async () => {
    const user = userEvent.setup();
    render(<TabsHarness initial="settings" />);
    tab('Settings').focus();
    await user.keyboard('{ArrowLeft}');
    // Settings -> (Logs disabled) -> Metrics.
    expect(tab('Metrics')).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(tab('Overview')).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(tab('Settings')).toHaveFocus();
  });

  it('supports Home, End, ArrowDown and ArrowUp', async () => {
    const user = userEvent.setup();
    render(<TabsHarness initial="metrics" />);
    tab('Metrics').focus();

    await user.keyboard('{End}');
    expect(tab('Settings')).toHaveFocus();
    expect(tab('Settings')).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{Home}');
    expect(tab('Overview')).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(tab('Metrics')).toHaveFocus();

    await user.keyboard('{ArrowUp}');
    expect(tab('Overview')).toHaveFocus();
  });

  it('only moves with the keyboard while focus is on a tab and keeps one tab stop', async () => {
    const user = userEvent.setup();
    render(<TabsHarness />);
    tab('Overview').focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getAllByRole('tab').filter((node) => node.tabIndex === 0)).toEqual([tab('Metrics')]);
  });

  it('falls back to the first enabled tab as the tab stop when the value is not selectable', () => {
    render(
      <Tabs
        ariaLabel="Fallback"
        tabs={tabs}
        value="missing"
        onChange={() => undefined}
      />,
    );
    expect(tab('Overview')).toHaveAttribute('tabindex', '0');
    expect(tab('Metrics')).toHaveAttribute('tabindex', '-1');
  });

  it('does not fire onChange when clicking the already selected tab', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<TabsHarness onChange={onChange} />);
    await user.click(tab('Overview'));
    expect(onChange).not.toHaveBeenCalled();
  });
});
