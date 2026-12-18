// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Appearance, AppearanceUpdate } from '@/types/appearance';

/**
 * Regression coverage for "switching to light sometimes leaves the appearance
 * panel unable to switch again".
 *
 * The panel used to drop every click while a save was pending (`if (saving)
 * return`). A slow/hung PUT therefore made the panel look dead, and any click
 * made during the save was silently lost. Clicks must now always become
 * optimistic intents, serialized by the store; only the newest intent decides
 * the final theme and a failed newest intent surfaces exactly one blocking
 * error dialog.
 */

function memoryStorage(): Storage {
  let store = new Map<string, string>();
  return {
    get length() { return store.size; },
    clear() { store = new Map(); },
    getItem(key) { return store.has(key) ? store.get(key)! : null; },
    key(index) { return Array.from(store.keys())[index] ?? null; },
    removeItem(key) { store.delete(key); },
    setItem(key, value) { store.set(key, String(value)); },
  };
}

vi.stubGlobal('localStorage', memoryStorage());
vi.stubGlobal('matchMedia', (query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  addListener: () => undefined,
  removeListener: () => undefined,
  dispatchEvent: () => false,
}));

vi.mock('@/api/appearance', () => ({
  appearanceApi: {
    get: vi.fn(),
    update: vi.fn(),
    uploadBackground: vi.fn(),
    removeBackground: vi.fn(),
    backgroundContent: vi.fn(),
    publicAppearance: vi.fn(),
  },
}));

import { MemoryRouter } from 'react-router-dom';
import AppearanceFlyout from '../AppearanceFlyout';
import { dismissErrorDialog, ErrorDialogHost } from '@/components/ui/errorDialog';
import { useAppearance } from '@/design/appearance';
import { setLocale } from '@/i18n';
import { appearanceApi } from '@/api/appearance';

function sampleAppearance(overrides: Partial<Appearance> = {}): Appearance {
  return {
    themeMode: 'dark',
    mica: true,
    accent: 'blue',
    background: { kind: 'none', presetId: null, assetId: null, revision: 0, hasImage: false },
    thumbDataUrl: null,
    initialized: true,
    updatedAt: '2026-12-18T00:00:00.000Z',
    ...overrides,
  };
}

type Pending = {
  payload: AppearanceUpdate;
  resolve: (value: Appearance) => void;
  reject: (error: unknown) => void;
};

function deferredUpdates() {
  const pending: Pending[] = [];
  vi.mocked(appearanceApi.update).mockImplementation(
    (payload) =>
      new Promise<Appearance>((resolve, reject) => {
        pending.push({ payload, resolve, reject });
      }),
  );
  return pending;
}

let bootstrap: ReturnType<typeof useAppearance> | null = null;
function Capture() {
  bootstrap = useAppearance();
  return null;
}

async function renderFlyout() {
  render(
    <MemoryRouter>
      <ErrorDialogHost>
        <Capture />
        <AppearanceFlyout />
      </ErrorDialogHost>
    </MemoryRouter>,
  );
  // Load the store before the flyout's `ready` guard lets clicks through.
  await act(async () => {
    await bootstrap?.load();
  });
  fireEvent.click(screen.getByRole('button', { name: '外观' }));
  await screen.findByRole('dialog');
}

function themeButton(label: string): HTMLButtonElement {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.appearance-panel .ui-segmented__item'));
  const found = buttons.find((button) => button.textContent?.trim() === label);
  if (!found) throw new Error(`theme option not found: ${label}`);
  return found;
}

beforeEach(() => {
  localStorage.clear();
  setLocale('zh-CN');
  document.documentElement.removeAttribute('data-theme');
  dismissErrorDialog();
  bootstrap = null;
  vi.mocked(appearanceApi.get).mockReset();
  vi.mocked(appearanceApi.update).mockReset();
  vi.mocked(appearanceApi.get).mockResolvedValue(sampleAppearance({ themeMode: 'dark' }));
});

describe('AppearanceFlyout', () => {
  it('does not drop clicks while a save is pending and settles on the last clicked theme', async () => {
    const pending = deferredUpdates();
    await renderFlyout();

    // First click: dark -> light; its PUT stays unanswered.
    fireEvent.click(themeButton('浅色'));
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0]!.payload.themeMode).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');

    // Second click while saving is still pending must NOT be swallowed.
    fireEvent.click(themeButton('深色'));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(themeButton('深色')).toHaveAttribute('aria-pressed', 'true');
    // Writes are serialized: the second PUT is queued, not fired concurrently.
    expect(pending).toHaveLength(1);

    act(() => pending[0]!.resolve(sampleAppearance({ themeMode: 'light' })));
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(pending[1]!.payload.themeMode).toBe('dark');
    // The superseded response must not flash the old theme back into the UI.
    expect(document.documentElement.dataset.theme).toBe('dark');
    act(() => pending[1]!.resolve(sampleAppearance({ themeMode: 'dark' })));

    await waitFor(() => expect(themeButton('深色')).toHaveAttribute('aria-pressed', 'true'));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.querySelector('.appearance-panel')?.getAttribute('aria-busy')).toBeNull();

    // And the panel keeps working after that.
    fireEvent.click(themeButton('浅色'));
    await waitFor(() => expect(pending).toHaveLength(3));
    expect(pending[2]!.payload.themeMode).toBe('light');
    act(() => pending[2]!.resolve(sampleAppearance({ themeMode: 'light' })));
    await waitFor(() => expect(themeButton('浅色')).toHaveAttribute('aria-pressed', 'true'));
  });

  it('reports a failed newest save once and rolls back to the confirmed theme', async () => {
    const pending = deferredUpdates();
    await renderFlyout();

    fireEvent.click(themeButton('浅色'));
    await waitFor(() => expect(pending).toHaveLength(1));
    act(() => pending[0]!.reject(new Error('offline')));

    // Blocking global error dialog (UI-SHELL-020/063), not a toast.
    await waitFor(() => expect(document.querySelector('dialog[open]')).not.toBeNull());
    expect(document.querySelector('dialog[open]')?.textContent).toContain('无法保存外观设置');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(themeButton('深色')).toHaveAttribute('aria-pressed', 'true');

    // Closing the dialog leaves the panel fully usable again.
    act(() => dismissErrorDialog());
    fireEvent.click(themeButton('浅色'));
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(pending[1]!.payload.themeMode).toBe('light');
    act(() => pending[1]!.resolve(sampleAppearance({ themeMode: 'light' })));
    await waitFor(() => expect(themeButton('浅色')).toHaveAttribute('aria-pressed', 'true'));
  });
});
