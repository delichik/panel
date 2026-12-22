// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CopyButton } from '../CopyButton';

describe('CopyButton', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('copies value, swaps to copied feedback, and resets after timeout', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const onCopied = vi.fn();

    render(<CopyButton value="secret-token" label="Copy" copiedLabel="Copied" onCopied={onCopied} />);
    const button = screen.getByRole('button', { name: 'Copy' });

    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });

    expect(writeText).toHaveBeenCalledWith('secret-token');
    expect(onCopied).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Copied' })).toHaveClass('is-copied');

    act(() => {
      vi.advanceTimersByTime(1600);
    });
    expect(screen.getByRole('button', { name: 'Copy' })).not.toHaveClass('is-copied');
  });

  it('calls onError when clipboard write rejects', async () => {
    const error = new Error('denied');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(error) },
    });
    const onError = vi.fn();

    render(<CopyButton value="abc" iconOnly label="Copy token" copiedLabel="Copied" onError={onError} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy token' }));
      await Promise.resolve();
    });

    expect(onError).toHaveBeenCalledWith(error);
  });
});
