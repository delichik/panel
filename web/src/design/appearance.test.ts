// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Appearance } from '@/types/appearance';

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

// Seamark v1.1 split the stylesheet into tokens + base; the preset/accent
// contract now lives across both files (selectors use double quotes there).
const appStyles = [
  readFileSync(resolve(__dirname, '../styles/tokens.css'), 'utf8'),
  readFileSync(resolve(__dirname, '../styles/base.css'), 'utf8'),
]
  .join('\n')
  .replace(/"/g, "'");
const appearanceModule = await import('./appearance');
const { appearanceApi } = await import('@/api/appearance');

function sampleAppearance(overrides: Partial<Appearance> = {}): Appearance {
  return {
    themeMode: 'light',
    mica: true,
    accent: 'teal',
    background: { kind: 'none', presetId: null, assetId: null, revision: 0, hasImage: false },
    thumbDataUrl: null,
    initialized: true,
    updatedAt: '2026-11-17T00:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('data-accent');
  document.documentElement.removeAttribute('data-background');
  document.documentElement.removeAttribute('data-mica');
  document.documentElement.removeAttribute('data-preset');
  document.documentElement.style.removeProperty('--panel-mica-thumb');
  vi.mocked(appearanceApi.get).mockReset();
  vi.mocked(appearanceApi.update).mockReset();
});

describe('appearance cache and document application', () => {
  it('round-trips the first-paint cache and rejects malformed values', () => {
    const appearance = sampleAppearance();
    appearanceModule.writeAppearanceCache(appearance);
    expect(appearanceModule.readAppearanceCache()).toEqual(appearance);

    localStorage.setItem(appearanceModule.APPEARANCE_CACHE_KEY, '{"themeMode":"neon"}');
    expect(appearanceModule.readAppearanceCache()).toBeNull();
  });

  it('writes the theme data attributes and the background thumbnail variable', () => {
    const thumb = 'data:image/png;base64,AAA';
    appearanceModule.applyAppearanceToDocument(sampleAppearance({
      themeMode: 'dark',
      accent: 'purple',
      background: { kind: 'image', presetId: null, assetId: 'asset-1', revision: 2, hasImage: true },
      thumbDataUrl: thumb,
    }));

    const root = document.documentElement;
    expect(root.dataset.theme).toBe('dark');
    expect(root.dataset.accent).toBe('purple');
    expect(root.dataset.background).toBe('image');
    expect(root.dataset.mica).toBe('on');
    expect(root.style.getPropertyValue('--panel-mica-thumb')).toContain(thumb);

    appearanceModule.applyAppearanceToDocument(sampleAppearance({
      background: { kind: 'preset', presetId: 'dusk', assetId: null, revision: 0, hasImage: false },
    }));
    expect(root.dataset.background).toBe('preset');
    expect(root.dataset.preset).toBe('dusk');
    expect(root.style.getPropertyValue('--panel-mica-thumb')).toBe('');
  });

  it('validates uploaded background files client-side', async () => {
    const image = (type: string, size: number) => new File([new Uint8Array(size)], 'background', { type });
    expect(appearanceModule.validateBackgroundFile(image('image/png', 1024))).toBeNull();
    expect(appearanceModule.validateBackgroundFile(image('image/jpeg', 1024))).toBeNull();
    expect(appearanceModule.validateBackgroundFile(image('image/webp', 1024))).toBe('type');
    expect(appearanceModule.validateBackgroundFile(image('image/png', 8 * 1024 * 1024 + 1))).toBe('size');
    const file = image('image/jpeg', 1024);
    await expect(appearanceModule.normalizeBackgroundFile(file)).resolves.toBe(file);
  });

  it('keeps the preset/accent contract in sync with tokens.css / base.css', () => {
    for (const preset of appearanceModule.PRESET_BACKGROUNDS) {
      expect(appStyles).toContain(`[data-preset='${preset.id}']`);
    }
    for (const accent of appearanceModule.ACCENT_PRESETS) {
      expect(appStyles).toContain(`[data-accent='${accent.id}']`);
      expect(appStyles.toLowerCase()).toContain(accent.seed.toLowerCase());
    }
    expect(appearanceModule.PRESET_BACKGROUNDS).toHaveLength(4);
    expect(appearanceModule.ACCENT_PRESETS).toHaveLength(9);
  });
});

describe('appearance save semantics', () => {
  it('omits background when changing accent so an uploaded image is preserved', async () => {
    vi.mocked(appearanceApi.get).mockResolvedValue(sampleAppearance({
      background: { kind: 'image', presetId: null, assetId: 'asset-1', revision: 3, hasImage: true },
      thumbDataUrl: 'data:image/png;base64,AAA',
    }));
    const saved = sampleAppearance({
      accent: 'red',
      background: { kind: 'image', presetId: null, assetId: 'asset-1', revision: 3, hasImage: true },
      thumbDataUrl: 'data:image/png;base64,AAA',
    });
    vi.mocked(appearanceApi.update).mockResolvedValue(saved);

    await appearanceModule.loadAppearance();
    await appearanceModule.setAccent('red');

    expect(appearanceApi.update).toHaveBeenCalledWith({ themeMode: 'light', mica: true, accent: 'red' });
    expect(appearanceModule.getAppearanceSnapshot().appearance?.accent).toBe('red');
  });

  it('rolls back the optimistic change when the server rejects it', async () => {
    const current = sampleAppearance();
    vi.mocked(appearanceApi.get).mockResolvedValue(current);
    const failure = new Error('offline');
    vi.mocked(appearanceApi.update).mockRejectedValue(failure);

    await appearanceModule.loadAppearance();
    await expect(appearanceModule.setThemeMode('dark')).rejects.toBe(failure);

    expect(appearanceModule.getAppearanceSnapshot().appearance?.themeMode).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(appearanceModule.readAppearanceCache()?.themeMode).toBe('light');
  });

  it('migrates the legacy lighthouse/ocean preference only while uninitialized', async () => {
    localStorage.setItem('panel.theme.scheme', 'ocean');
    localStorage.setItem('panel.theme.mode', 'dark');
    vi.mocked(appearanceApi.get).mockResolvedValue(sampleAppearance({ initialized: false }));
    vi.mocked(appearanceApi.update).mockResolvedValue(sampleAppearance({ initialized: true, accent: 'blue', themeMode: 'dark' }));

    await appearanceModule.loadAppearance();

    expect(appearanceApi.update).toHaveBeenCalledWith({ themeMode: 'dark', mica: true, accent: 'blue' });
    expect(localStorage.getItem('panel.theme.scheme')).toBeNull();
    expect(localStorage.getItem('panel.theme.mode')).toBeNull();
  });
});

/**
 * Regression coverage for "switch to light, then the appearance panel stops
 * switching". A slow/failed PUT must not leave the panel stuck: rapid clicks
 * are serialized in click order, only the newest intent commits or rolls back,
 * and a late GET can never overwrite an optimistic/local write.
 */
describe('appearance concurrent save semantics', () => {
  type Deferred = {
    payload: { themeMode: string; accent: string };
    resolve: (value: Appearance) => void;
    reject: (error: unknown) => void;
  };

  function deferredUpdates() {
    const pending: Deferred[] = [];
    vi.mocked(appearanceApi.update).mockImplementation(
      (payload) =>
        new Promise<Appearance>((resolve, reject) => {
          pending.push({
            payload: payload as Deferred['payload'],
            resolve,
            reject,
          });
        }),
    );
    return pending;
  }

  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  it('serializes rapid switches in click order and settles on the last click', async () => {
    vi.mocked(appearanceApi.get).mockResolvedValue(sampleAppearance({ themeMode: 'dark' }));
    await appearanceModule.loadAppearance();
    const pending = deferredUpdates();

    const first = appearanceModule.setThemeMode('light');
    const second = appearanceModule.setThemeMode('dark');
    const third = appearanceModule.setThemeMode('light');
    // Optimistic UI follows the last click immediately.
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(appearanceModule.getAppearanceSnapshot().appearance?.themeMode).toBe('light');

    await tick();
    expect(pending).toHaveLength(1);
    expect(pending[0]!.payload.themeMode).toBe('light');
    pending[0]!.resolve(sampleAppearance({ themeMode: 'light' }));

    await tick();
    expect(pending).toHaveLength(2);
    expect(pending[1]!.payload.themeMode).toBe('dark');
    pending[1]!.resolve(sampleAppearance({ themeMode: 'dark' }));

    await tick();
    expect(pending).toHaveLength(3);
    expect(pending[2]!.payload.themeMode).toBe('light');
    // The intermediate server responses never flash the UI back.
    expect(document.documentElement.dataset.theme).toBe('light');
    pending[2]!.resolve(sampleAppearance({ themeMode: 'light' }));

    await Promise.all([first, second, third]);
    expect(pending.map((entry) => entry.payload.themeMode)).toEqual(['light', 'dark', 'light']);
    expect(appearanceModule.getAppearanceSnapshot().appearance?.themeMode).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(appearanceModule.readAppearanceCache()?.themeMode).toBe('light');
  });

  it('lets a newer click win even when the superseded save fails', async () => {
    vi.mocked(appearanceApi.get).mockResolvedValue(sampleAppearance({ themeMode: 'light' }));
    await appearanceModule.loadAppearance();
    const pending = deferredUpdates();
    const failure = new Error('offline');

    const first = appearanceModule.setThemeMode('dark');
    const second = appearanceModule.setThemeMode('light');
    await tick();
    expect(pending).toHaveLength(1);
    pending[0]!.reject(failure);
    // A superseded failure must not surface or roll back the newer intent.
    await expect(first).resolves.toBeUndefined();

    await tick();
    expect(pending).toHaveLength(2);
    expect(pending[1]!.payload.themeMode).toBe('light');
    pending[1]!.resolve(sampleAppearance({ themeMode: 'light' }));
    await second;

    expect(appearanceModule.getAppearanceSnapshot().appearance?.themeMode).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(appearanceModule.readAppearanceCache()?.themeMode).toBe('light');
  });

  it('rolls a failed newest save back to the latest confirmed state, not the click-time snapshot', async () => {
    vi.mocked(appearanceApi.get).mockResolvedValue(sampleAppearance({ themeMode: 'light' }));
    await appearanceModule.loadAppearance();
    const pending = deferredUpdates();
    const failure = new Error('offline');

    const first = appearanceModule.setThemeMode('dark');
    const second = appearanceModule.setThemeMode('light');
    await tick();
    expect(pending).toHaveLength(1);
    // The earlier queued write succeeds on the server, so dark is confirmed.
    pending[0]!.resolve(sampleAppearance({ themeMode: 'dark' }));
    await first;
    await tick();
    expect(pending).toHaveLength(2);
    expect(appearanceModule.getAppearanceSnapshot().appearance?.themeMode).toBe('light');
    pending[1]!.reject(failure);
    await expect(second).rejects.toBe(failure);

    // UI/cache must match what the server actually holds (dark), otherwise the
    // next toggle from the desynced light state appears to do nothing.
    expect(appearanceModule.getAppearanceSnapshot().appearance?.themeMode).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(appearanceModule.readAppearanceCache()?.themeMode).toBe('dark');
  });

  it('ignores a late GET response that resolves after a local save started', async () => {
    vi.mocked(appearanceApi.get).mockResolvedValue(sampleAppearance({ themeMode: 'light' }));
    await appearanceModule.loadAppearance();
    const pending = deferredUpdates();
    let resolveGet!: (value: Appearance) => void;
    vi.mocked(appearanceApi.get).mockImplementationOnce(
      () => new Promise<Appearance>((resolve) => { resolveGet = resolve; }),
    );

    const load = appearanceModule.loadAppearance();
    const save = appearanceModule.setThemeMode('dark');
    await tick();
    expect(pending).toHaveLength(1);
    pending[0]!.resolve(sampleAppearance({ themeMode: 'dark' }));
    await save;
    // A stale snapshot arrives late (e.g. a pre-save request finishing late).
    resolveGet(sampleAppearance({ themeMode: 'light' }));
    await load;

    expect(appearanceModule.getAppearanceSnapshot().appearance?.themeMode).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(appearanceModule.readAppearanceCache()?.themeMode).toBe('dark');
  });

  it('waits for queued writes before loading so a save cannot be overwritten', async () => {
    vi.mocked(appearanceApi.get).mockResolvedValue(sampleAppearance({ themeMode: 'light' }));
    await appearanceModule.loadAppearance();
    const pending = deferredUpdates();
    vi.mocked(appearanceApi.get).mockClear();
    vi.mocked(appearanceApi.get).mockResolvedValue(sampleAppearance({ themeMode: 'dark' }));

    const save = appearanceModule.setThemeMode('dark');
    const load = appearanceModule.loadAppearance();
    await tick();
    expect(appearanceApi.get).not.toHaveBeenCalled();
    pending[0]!.resolve(sampleAppearance({ themeMode: 'dark' }));
    await save;
    await load;

    expect(appearanceApi.get).toHaveBeenCalledTimes(1);
    expect(appearanceModule.getAppearanceSnapshot().appearance?.themeMode).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});
