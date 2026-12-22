// @vitest-environment jsdom
import { useRef, useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from '../ConfirmDialog';
import { Dialog, type DialogProps } from '../Dialog';

/** Native `<dialog>` fires a cancelable `cancel` event when Esc is pressed. */
function pressEscape(dialog: HTMLElement) {
  const event = new Event('cancel', { bubbles: false, cancelable: true });
  fireEvent(dialog, event);
  return event;
}

function DialogHarness(props: Pick<DialogProps, 'closeOnBackdrop' | 'dismissible'>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open editor
      </button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Edit profile"
        description="Update the display name"
        {...props}
      >
        <input aria-label="Name" defaultValue="Ada" />
        <button type="button" onClick={() => setOpen(false)}>
          Save
        </button>
      </Dialog>
    </>
  );
}

function CustomInitialFocusHarness() {
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open form
      </button>
      <Dialog open={open} onOpenChange={setOpen} title="Form" initialFocusRef={inputRef}>
        <input ref={inputRef} aria-label="First field" />
        <button type="button" onClick={() => setOpen(false)}>
          Done
        </button>
      </Dialog>
    </>
  );
}

function staticDialog(open: boolean, extra?: Partial<DialogProps>) {
  const onOpenChange = vi.fn();
  const utils = render(
    <Dialog open={open} onOpenChange={onOpenChange} title="Details" {...extra}>
      <p>Body content</p>
    </Dialog>,
  );
  return { onOpenChange, ...utils };
}

describe('Dialog', () => {
  it('is closed and hidden until opened', () => {
    staticDialog(false);
    const dialog = document.querySelector('dialog.ui-dialog');
    expect(dialog).not.toBeNull();
    expect(dialog).not.toHaveAttribute('open');
    expect(dialog).not.toHaveAttribute('aria-modal');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens with an accessible modal name/description and closes from its close button', async () => {
    const user = userEvent.setup();
    render(<DialogHarness />);
    const opener = screen.getByRole('button', { name: 'Open editor' });

    await user.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Edit profile' });
    expect(dialog).toHaveAttribute('open');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleDescription('Update the display name');
    expect(dialog.contains(document.activeElement)).toBe(true);

    await user.click(within(dialog).getByRole('button', { name: 'Close dialog' }));
    await waitFor(() => expect(dialog).not.toHaveAttribute('open'));
    expect(opener).toHaveFocus();
  });

  it('closes on Esc and returns focus to the opener', async () => {
    const user = userEvent.setup();
    render(<DialogHarness />);
    const opener = screen.getByRole('button', { name: 'Open editor' });
    await user.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Edit profile' });

    const event = pressEscape(dialog);
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(dialog).not.toHaveAttribute('open'));
    expect(opener).toHaveFocus();
  });

  it('focuses a custom initial target, then restores focus when closed from inside', async () => {
    const user = userEvent.setup();
    render(<CustomInitialFocusHarness />);
    const opener = screen.getByRole('button', { name: 'Open form' });
    await user.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Form' });
    expect(screen.getByLabelText('First field')).toHaveFocus();

    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(dialog).not.toHaveAttribute('open'));
    expect(opener).toHaveFocus();
  });

  it('does not close on backdrop click by default (UI-SHELL-039)', () => {
    const { onOpenChange } = staticDialog(true);
    const dialog = screen.getByRole('dialog', { name: 'Details' });
    fireEvent.pointerDown(dialog);
    fireEvent.click(dialog, { detail: 1 });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('closes on a backdrop press only when closeOnBackdrop is enabled', () => {
    const { onOpenChange } = staticDialog(true, { closeOnBackdrop: true });
    const dialog = screen.getByRole('dialog', { name: 'Details' });
    fireEvent.pointerDown(dialog);
    fireEvent.click(dialog, { detail: 1 });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('never treats a press starting inside the body as a backdrop click', () => {
    const { onOpenChange } = staticDialog(true, { closeOnBackdrop: true });
    const dialog = screen.getByRole('dialog', { name: 'Details' });
    const content = screen.getByText('Body content');

    // Press and release entirely inside the panel.
    fireEvent.pointerDown(content);
    fireEvent.click(content, { detail: 1 });
    expect(onOpenChange).not.toHaveBeenCalled();

    // Press inside, drag out and release on the backdrop.
    fireEvent.pointerDown(content);
    fireEvent.click(dialog, { detail: 1 });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('ignores Esc and disables its close button when not dismissible', () => {
    const { onOpenChange } = staticDialog(true, { dismissible: false });
    const dialog = screen.getByRole('dialog', { name: 'Details' });
    expect(within(dialog).getByRole('button', { name: 'Close dialog' })).toBeDisabled();
    const event = pressEscape(dialog);
    expect(event.defaultPrevented).toBe(true);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('lets an explicit closeLabel replace the default close button label', () => {
    staticDialog(true, { closeLabel: 'Dismiss details' });
    expect(screen.getByRole('button', { name: 'Dismiss details' })).toBeInTheDocument();
  });

  it('supports variant="page" with xl default size, headerActions, and bodyFlush', () => {
    staticDialog(true, {
      variant: 'page',
      headerActions: <button type="button">Edit</button>,
      bodyFlush: true,
    });
    const dialog = screen.getByRole('dialog', { name: 'Details' });
    expect(dialog).toHaveClass('ui-dialog--xl', 'ui-dialog--page');
    expect(within(dialog).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(dialog.querySelector('.ui-dialog__body')).toHaveClass('ui-dialog__body--flush');
  });

  it('stops nested dialog Esc cancel events from closing the outer dialog', () => {
    const outerChange = vi.fn();
    const innerChange = vi.fn();
    render(
      <Dialog open variant="page" onOpenChange={outerChange} title="Outer page">
        <Dialog open onOpenChange={innerChange} title="Inner dialog">
          <p>Nested</p>
        </Dialog>
      </Dialog>,
    );
    const inner = screen.getByRole('dialog', { name: 'Inner dialog' });
    pressEscape(inner);
    expect(innerChange).toHaveBeenCalledWith(false);
    expect(outerChange).not.toHaveBeenCalled();
  });
});

describe('ConfirmDialog', () => {
  it('focuses Cancel for destructive confirmations and cancels through onOpenChange', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        title="Delete server?"
        description="This cannot be undone."
        confirmLabel="Delete"
        cancelLabel="Cancel"
        onConfirm={onConfirm}
      />,
    );
    const dialog = screen.getByRole('dialog', { name: 'Delete server?' });
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    const confirm = within(dialog).getByRole('button', { name: 'Delete' });
    expect(cancel).toHaveFocus();
    expect(confirm).toBeInTheDocument();

    await user.click(cancel);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('focuses the confirm button for primary confirmations and calls onConfirm', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        open
        onOpenChange={() => undefined}
        title="Apply changes?"
        confirmLabel="Apply"
        cancelLabel="Cancel"
        tone="primary"
        onConfirm={onConfirm}
      />,
    );
    const confirm = screen.getByRole('button', { name: 'Apply' });
    expect(confirm).toHaveFocus();
    await user.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('stays open, locks dismissal and shows a busy state while an async confirm is pending', async () => {
    let resolveConfirm: (() => void) | null = null;
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveConfirm = resolve;
        }),
    );
    const onOpenChange = vi.fn();
    render(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        title="Delete server?"
        confirmLabel="Delete"
        cancelLabel="Cancel"
        onConfirm={onConfirm}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete' })).toHaveAttribute('aria-busy', 'true');

    const dialog = screen.getByRole('dialog', { name: 'Delete server?' });
    pressEscape(dialog);
    fireEvent.pointerDown(dialog);
    fireEvent.click(dialog, { detail: 1 });
    expect(onOpenChange).not.toHaveBeenCalled();

    await act(async () => {
      resolveConfirm?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).not.toBeDisabled());
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
