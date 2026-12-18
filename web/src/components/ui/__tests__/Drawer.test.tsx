// @vitest-environment jsdom
import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Drawer } from '../Drawer';

function pressEscape(dialog: HTMLElement) {
  const event = new Event('cancel', { bubbles: false, cancelable: true });
  fireEvent(dialog, event);
  return event;
}

function DrawerHarness(props: { closeOnBackdrop?: boolean; side?: 'left' | 'right'; width?: number }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open details
      </button>
      <Drawer
        open={open}
        onOpenChange={setOpen}
        title="Server details"
        description="Overview and actions"
        footer={
          <button type="button" onClick={() => setOpen(false)}>
            Close footer
          </button>
        }
        {...props}
      >
        <p>Drawer body content</p>
        <button type="button" onClick={() => setOpen(false)}>
          Inner close
        </button>
      </Drawer>
    </>
  );
}

describe('Drawer', () => {
  it('stays closed until opened', () => {
    render(<DrawerHarness />);
    expect(screen.queryByRole('dialog')).toBeNull();
    const drawer = document.querySelector('dialog.ui-drawer');
    expect(drawer).not.toHaveAttribute('open');
  });

  it('opens as a modal dialog with side, width and accessible name', async () => {
    const user = userEvent.setup();
    render(<DrawerHarness width={560} side="left" />);
    await user.click(screen.getByRole('button', { name: 'Open details' }));

    const drawer = screen.getByRole('dialog', { name: 'Server details' });
    expect(drawer).toHaveAttribute('open');
    expect(drawer).toHaveAttribute('aria-modal', 'true');
    expect(drawer).toHaveAccessibleDescription('Overview and actions');
    expect(drawer).toHaveAttribute('data-side', 'left');
    expect(drawer).toHaveClass('ui-drawer--left');
    expect(drawer.style.getPropertyValue('--ui-drawer-width')).toBe('560px');
    expect(drawer.contains(document.activeElement)).toBe(true);
    expect(screen.getByText('Drawer body content')).toBeInTheDocument();
    expect(within(drawer).getByRole('button', { name: 'Close footer' })).toBeInTheDocument();
  });

  it('defaults to a 440px right-hand sheet', async () => {
    const user = userEvent.setup();
    render(<DrawerHarness />);
    await user.click(screen.getByRole('button', { name: 'Open details' }));
    const drawer = screen.getByRole('dialog', { name: 'Server details' });
    expect(drawer).toHaveAttribute('data-side', 'right');
    expect(drawer).toHaveClass('ui-drawer--right');
    expect(drawer.style.getPropertyValue('--ui-drawer-width')).toBe('440px');
  });

  it('closes from its inner action and returns focus to the opener', async () => {
    const user = userEvent.setup();
    render(<DrawerHarness />);
    const opener = screen.getByRole('button', { name: 'Open details' });
    await user.click(opener);
    const drawer = screen.getByRole('dialog', { name: 'Server details' });
    await user.click(within(drawer).getByRole('button', { name: 'Inner close' }));
    await waitFor(() => expect(drawer).not.toHaveAttribute('open'));
    expect(opener).toHaveFocus();
  });

  it('closes on Esc and returns focus', async () => {
    const user = userEvent.setup();
    render(<DrawerHarness />);
    const opener = screen.getByRole('button', { name: 'Open details' });
    await user.click(opener);
    const drawer = screen.getByRole('dialog', { name: 'Server details' });
    const event = pressEscape(drawer);
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(drawer).not.toHaveAttribute('open'));
    expect(opener).toHaveFocus();
  });

  it('does not close on backdrop click by default, but does when enabled', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<DrawerHarness />);
    await user.click(screen.getByRole('button', { name: 'Open details' }));
    let drawer = screen.getByRole('dialog', { name: 'Server details' });
    fireEvent.pointerDown(drawer);
    fireEvent.click(drawer, { detail: 1 });
    expect(drawer).toHaveAttribute('open');
    unmount();

    const onOpenChange = vi.fn();
    render(
      <Drawer open onOpenChange={onOpenChange} title="Backdrop closes" closeOnBackdrop>
        <p>Body</p>
      </Drawer>,
    );
    drawer = screen.getByRole('dialog', { name: 'Backdrop closes' });
    fireEvent.pointerDown(drawer);
    fireEvent.click(drawer, { detail: 1 });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
