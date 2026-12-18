// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dismissErrorDialog, ErrorDialogHost } from '../errorDialog';
import { ToastProvider, useToast, type ToastApi } from '../Toast';

function renderToasts() {
  let api: ToastApi | null = null;
  function Capture() {
    api = useToast();
    return null;
  }
  const utils = render(
    <ToastProvider>
      <Capture />
    </ToastProvider>,
  );
  if (!api) throw new Error('Toast API was not captured');
  return { api, ...utils };
}

function ToastHarness({ onReady }: { onReady: (api: ToastApi) => void }) {
  const api = useToast();
  onReady(api);
  return <div>page content</div>;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  act(() => {
    dismissErrorDialog();
  });
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('ToastProvider', () => {
  it('renders an aria-live region and announces a success toast', () => {
    const { api } = renderToasts();
    act(() => {
      api.success('Settings saved', 'Saved');
    });

    const region = screen.getByRole('region', { name: 'Notifications' });
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toHaveAttribute('aria-relevant', 'additions text');

    const toast = screen.getByRole('status');
    expect(toast).toHaveClass('ui-toast', 'ui-toast--success');
    expect(toast).toHaveAttribute('aria-atomic', 'true');
    expect(toast).toHaveAttribute('data-toast-id');
    expect(toast).toHaveTextContent('Saved');
    expect(toast).toHaveTextContent('Settings saved');
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
  });

  it('auto-dismisses a toast after the default 3500ms', () => {
    const { api } = renderToasts();
    act(() => {
      api.info('Background sync finished');
    });
    expect(screen.getByRole('status')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(3499);
    });
    expect(screen.getByRole('status')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('pauses auto-dismiss while hovered and resumes with the remaining time', () => {
    const { api } = renderToasts();
    act(() => {
      api.info('Hover to pause');
    });
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    const toast = screen.getByRole('status');

    fireEvent.mouseEnter(toast);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByRole('status')).toBeInTheDocument();

    fireEvent.mouseLeave(toast);
    act(() => {
      vi.advanceTimersByTime(1499);
    });
    expect(screen.getByRole('status')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('pauses auto-dismiss while focus is inside the toast', () => {
    const { api } = renderToasts();
    act(() => {
      api.info('Focus me');
    });
    const toast = screen.getByRole('status');
    const close = screen.getByRole('button', { name: 'Dismiss' });
    close.focus();
    expect(toast.contains(document.activeElement)).toBe(true);

    // jsdom does not reliably synthesise React focus/blur from focus()/blur();
    // dispatch the bubbling focus events the handlers listen to.
    fireEvent.focus(close);
    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(screen.getByRole('status')).toBeInTheDocument();

    fireEvent.blur(close, { relatedTarget: document.body });
    act(() => {
      vi.advanceTimersByTime(3500);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('closes from the toast close button', () => {
    const { api } = renderToasts();
    act(() => {
      api.success('Saved');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('runs an inline action, dismisses the toast and keeps action toasts for 6000ms', () => {
    const onView = vi.fn();
    const { api } = renderToasts();
    act(() => {
      api.notify({
        tone: 'info',
        title: 'Update available',
        message: 'Restart to apply.',
        action: { label: 'View details', onClick: onView },
      });
    });

    act(() => {
      vi.advanceTimersByTime(3500);
    });
    // Action toasts use the longer ACTION_DURATION.
    expect(screen.getByRole('status')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'View details' }));
    expect(onView).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('supports duration 0 to keep a toast until dismissed', () => {
    const { api } = renderToasts();
    act(() => {
      api.warning('Needs attention', undefined, { duration: 0 });
    });
    const toast = screen.getByRole('alert');
    expect(toast).toHaveClass('ui-toast--warning');
    act(() => {
      vi.advanceTimersByTime(60000);
    });
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('updates a toast in place when the same key is notified again', () => {
    const { api } = renderToasts();
    act(() => {
      api.info('First message', 'Sync', { key: 'sync-status' });
    });
    act(() => {
      api.info('Second message', 'Sync', { key: 'sync-status' });
    });
    const statuses = screen.getAllByRole('status');
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toHaveTextContent('Second message');
    expect(statuses[0]).not.toHaveTextContent('First message');
  });

  it('caps the stack at three toasts, dropping the oldest', () => {
    const { api } = renderToasts();
    act(() => {
      api.info('one');
      api.info('two');
      api.info('three');
      api.info('four');
    });
    const statuses = screen.getAllByRole('status');
    expect(statuses).toHaveLength(3);
    expect(screen.queryByText('one')).toBeNull();
    expect(screen.getByText('two')).toBeInTheDocument();
    expect(screen.getByText('four')).toBeInTheDocument();
  });

  it('throws a clear error when useToast is used outside ToastProvider', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(() => render(<ToastHarness onReady={() => undefined} />)).toThrow(
        'useToast() must be used inside <ToastProvider>.',
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it('routes error() to the shared blocking error dialog instead of rendering a toast', () => {
    let api: ToastApi | null = null;
    function Capture() {
      api = useToast();
      return null;
    }
    render(
      <ErrorDialogHost>
        <ToastProvider>
          <Capture />
        </ToastProvider>
      </ErrorDialogHost>,
    );
    if (!api) throw new Error('Toast API was not captured');

    act(() => {
      api?.error('Connection refused while saving.', 'Save failed');
    });

    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    const dialog = screen.getByRole('dialog', { name: 'Save failed' });
    expect(dialog).toHaveTextContent('Connection refused while saving.');
    expect(dialog).toHaveAttribute('open');

    act(() => {
      dismissErrorDialog();
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
