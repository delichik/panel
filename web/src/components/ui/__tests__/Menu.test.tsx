// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Menu, type MenuItem } from '../Menu';

interface MenuMocks {
  onEdit: ReturnType<typeof vi.fn>;
  onRestart: ReturnType<typeof vi.fn>;
  onDelete: ReturnType<typeof vi.fn>;
  onDisabled: ReturnType<typeof vi.fn>;
}

function renderMenu(): MenuMocks & { trigger: HTMLElement } {
  const mocks: MenuMocks = {
    onEdit: vi.fn(),
    onRestart: vi.fn(),
    onDelete: vi.fn(),
    onDisabled: vi.fn(),
  };
  const items: MenuItem[] = [
    { label: 'Edit', icon: <span aria-hidden="true">*</span>, onSelect: mocks.onEdit },
    { label: 'Restart', onSelect: mocks.onRestart },
    { label: 'Disabled action', disabled: true, onSelect: mocks.onDisabled },
    { label: 'Open docs', href: '#docs', onSelect: mocks.onRestart },
    { label: 'Delete', danger: true, separatorBefore: true, onSelect: mocks.onDelete },
  ];
  render(<Menu ariaLabel="Row actions" trigger={<button type="button">More</button>} items={items} />);
  return { ...mocks, trigger: screen.getByRole('button', { name: 'More' }) };
}

function menuItem(name: string) {
  return screen.getByRole('menuitem', { name });
}

describe('Menu', () => {
  it('opens on trigger click, exposes menu ARIA state and focuses the first item', async () => {
    const user = userEvent.setup();
    const { trigger } = renderMenu();
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menu')).toBeNull();

    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const menu = screen.getByRole('menu', { name: 'Row actions' });
    expect(trigger).toHaveAttribute('aria-controls', menu.id);
    expect(menuItem('Edit')).toHaveFocus();
    // The panel is portalled to the body, not nested under the trigger.
    expect(menu.parentElement).toBe(document.body);
    expect(screen.getAllByRole('separator')).toHaveLength(1);
  });

  it('moves focus with arrows, Home and End while skipping disabled items', async () => {
    const user = userEvent.setup();
    const { trigger } = renderMenu();
    await user.click(trigger);

    await user.keyboard('{ArrowDown}');
    expect(menuItem('Restart')).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    // "Disabled action" is skipped.
    expect(menuItem('Open docs')).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(menuItem('Delete')).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(menuItem('Edit')).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(menuItem('Delete')).toHaveFocus();

    await user.keyboard('{Home}');
    expect(menuItem('Edit')).toHaveFocus();
    await user.keyboard('{End}');
    expect(menuItem('Delete')).toHaveFocus();
  });

  it('activates an item with the keyboard, runs its handler and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    const { onRestart, trigger } = renderMenu();
    await user.click(trigger);
    await user.keyboard('{ArrowDown}');
    expect(menuItem('Restart')).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(onRestart).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });

  it('closes on item click, calls onSelect and restores trigger focus', async () => {
    const user = userEvent.setup();
    const { onDelete, trigger } = renderMenu();
    await user.click(trigger);
    await user.click(menuItem('Delete'));
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it('closes on Escape and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    const { trigger } = renderMenu();
    await user.click(trigger);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it('closes on an outside pointer press without firing any item', async () => {
    const user = userEvent.setup();
    const { onEdit, trigger } = renderMenu();
    await user.click(trigger);
    expect(screen.getByRole('menu')).toBeInTheDocument();

    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(onEdit).not.toHaveBeenCalled();
  });

  it('opens from the keyboard with ArrowDown / ArrowUp and focuses first / last item', async () => {
    const user = userEvent.setup();
    const { trigger } = renderMenu();
    trigger.focus();
    await user.keyboard('{ArrowDown}');
    expect(menuItem('Edit')).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(trigger).toHaveFocus();

    await user.keyboard('{ArrowUp}');
    expect(menuItem('Delete')).toHaveFocus();
  });

  it('renders href items as links and keeps disabled items inert', async () => {
    const user = userEvent.setup();
    const { onDisabled, trigger } = renderMenu();
    await user.click(trigger);
    const docs = screen.getByRole('menuitem', { name: 'Open docs' });
    expect(docs.tagName).toBe('A');
    expect(docs).toHaveAttribute('href', '#docs');
    expect(menuItem('Disabled action')).toBeDisabled();

    await user.click(menuItem('Disabled action'));
    expect(onDisabled).not.toHaveBeenCalled();
    // Disabled click keeps the menu open.
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });
});
