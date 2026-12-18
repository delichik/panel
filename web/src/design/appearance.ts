import { useSyncExternalStore } from 'react';
import { appearanceApi } from '@/api/appearance';
import { ApiError } from '@/api/client';
import type {
  Appearance,
  AppearanceBackground,
  AppearanceUpdate,
  AccentId,
  PresetBackground,
  PublicAppearance,
  ResolvedTheme,
  ThemeMode,
} from '@/types/appearance';

/** localStorage 只做首屏缓存；服务器（/settings/appearance）是唯一真源。 */
export const APPEARANCE_CACHE_KEY = 'panel.appearance.cache';
const LEGACY_MODE_KEY = 'panel.theme.mode';
const LEGACY_SCHEME_KEY = 'panel.theme.scheme';
const SESSION_TOKEN_KEY = 'panel.auth.token';
const MAX_BACKGROUND_BYTES = 8 * 1024 * 1024;
const BACKGROUND_TYPES = ['image/jpeg', 'image/png'];

export const ACCENT_IDS: readonly AccentId[] = ['blue', 'teal', 'green', 'gold', 'orange', 'red', 'pink', 'purple', 'gray'];

/** 9 accent seeds (must match the `[data-accent]` rules in tokens.css). */
export const ACCENT_PRESETS: readonly { id: AccentId; seed: string }[] = [
  { id: 'blue', seed: '#1463D5' },
  { id: 'teal', seed: '#038387' },
  { id: 'green', seed: '#107C10' },
  { id: 'gold', seed: '#986F0B' },
  { id: 'orange', seed: '#CA5010' },
  { id: 'red', seed: '#C50F1F' },
  { id: 'pink', seed: '#C239B3' },
  { id: 'purple', seed: '#8764B8' },
  { id: 'gray', seed: '#69797E' },
];
export const THEME_MODES: readonly ThemeMode[] = ['system', 'light', 'dark'];

/**
 * Built-in abstract backgrounds. These must stay in sync with the
 * `[data-background='preset'][data-preset='…']` rules in `styles/base.css`.
 */
export const PRESET_BACKGROUNDS: readonly PresetBackground[] = [
  {
    id: 'aurora',
    gradient:
      'radial-gradient(at 18% 22%, #2d5c8a 0%, transparent 60%), radial-gradient(at 82% 18%, #6a4a86 0%, transparent 55%), radial-gradient(at 55% 85%, #1f6b5f 0%, transparent 60%)',
  },
  {
    id: 'dusk',
    gradient:
      'radial-gradient(at 20% 80%, #8a4a36 0%, transparent 60%), radial-gradient(at 78% 25%, #7a3f68 0%, transparent 55%), linear-gradient(135deg, #1c2340, #2b1d2a)',
  },
  {
    id: 'mist',
    gradient:
      'radial-gradient(at 30% 30%, #6f8fa8 0%, transparent 60%), radial-gradient(at 80% 70%, #8aa3b5 0%, transparent 55%), linear-gradient(160deg, #c8d6df, #9fb3c2)',
  },
  {
    id: 'slate',
    gradient:
      'radial-gradient(at 70% 20%, #4a5a6a 0%, transparent 60%), radial-gradient(at 25% 75%, #39424c 0%, transparent 55%), linear-gradient(180deg, #262d34, #1d2329)',
  },
];

const preferredDarkMedia = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : null;
let prefersDarkState = preferredDarkMedia?.matches ?? false;
let appearanceState: Appearance | null = null;
let readyState = false;
let previewUrlState: string | null = null;
let inFlight: Promise<void> | null = null;
/**
 * Serialized appearance writes. Every local intent gets a monotonically
 * increasing sequence number so concurrent saves cannot commit out of order:
 * only the newest intent may commit its response or roll the UI back, while an
 * older (superseded) request still runs first so the server applies intents in
 * click order and its final state always matches the last click.
 */
let writeSeq = 0;
let pendingWrites = 0;
let confirmedState: Appearance | null = null;
let writeChain: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();

function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  pendingWrites += 1;
  const run = writeChain.then(task, task);
  writeChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run.finally(() => {
    pendingWrites -= 1;
  });
}

function emit() {
  snapshot = {
    appearance: appearanceState,
    ready: readyState,
    resolvedTheme: appearanceState ? resolveTheme(appearanceState) : (prefersDarkState ? 'dark' : 'light'),
    previewUrl: previewUrlState,
  };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'system' || value === 'light' || value === 'dark';
}

function isAccentId(value: unknown): value is AccentId {
  return typeof value === 'string' && (ACCENT_IDS as readonly string[]).includes(value);
}

function isBackgroundKind(value: unknown): value is AppearanceBackground['kind'] {
  return value === 'none' || value === 'preset' || value === 'image';
}

function normalizeAppearance(value: unknown): Appearance | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Partial<Appearance>;
  if (!isThemeMode(record.themeMode) || !isAccentId(record.accent) || typeof record.mica !== 'boolean') return null;
  const background = record.background as Partial<AppearanceBackground> | undefined;
  if (!background || !isBackgroundKind(background.kind)) return null;
  return {
    themeMode: record.themeMode,
    mica: record.mica,
    accent: record.accent,
    background: {
      kind: background.kind,
      presetId: typeof background.presetId === 'string' ? background.presetId : null,
      assetId: typeof background.assetId === 'string' ? background.assetId : null,
      revision: typeof background.revision === 'number' ? background.revision : 0,
      hasImage: Boolean(background.hasImage),
    },
    thumbDataUrl: typeof record.thumbDataUrl === 'string' ? record.thumbDataUrl : null,
    initialized: Boolean(record.initialized),
    updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : '',
  };
}

export function readAppearanceCache(): Appearance | null {
  try {
    const raw = localStorage.getItem(APPEARANCE_CACHE_KEY);
    if (!raw) return null;
    return normalizeAppearance(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function writeAppearanceCache(appearance: Appearance) {
  try {
    localStorage.setItem(APPEARANCE_CACHE_KEY, JSON.stringify(appearance));
  } catch {
    // Quota/private-mode failures must not break theming; the server stays authoritative.
  }
}

export function resolveTheme(appearance: Appearance): ResolvedTheme {
  if (appearance.themeMode === 'system') return prefersDarkState ? 'dark' : 'light';
  return appearance.themeMode;
}

export function applyAppearanceToDocument(appearance: Appearance) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const theme = resolveTheme(appearance);
  root.dataset.theme = theme;
  root.dataset.background = appearance.background.kind;
  root.dataset.mica = appearance.mica ? 'on' : 'off';
  root.dataset.accent = appearance.accent;
  if (appearance.background.kind === 'preset' && appearance.background.presetId) {
    root.dataset.preset = appearance.background.presetId;
  } else {
    delete root.dataset.preset;
  }
  root.style.colorScheme = theme;
  const thumb = appearance.background.kind === 'image' ? appearance.thumbDataUrl : null;
  if (thumb) {
    root.style.setProperty('--panel-mica-thumb', `url("${thumb}")`);
  } else {
    root.style.removeProperty('--panel-mica-thumb');
  }
}

function applyPublicAppearance(value: PublicAppearance) {
  applyAppearanceToDocument({
    themeMode: value.themeMode,
    mica: value.mica,
    accent: value.accent,
    background: {
      kind: value.background.kind,
      presetId: value.background.presetId,
      assetId: null,
      revision: 0,
      hasImage: value.background.hasImage,
    },
    thumbDataUrl: value.thumbDataUrl,
    initialized: false,
    updatedAt: '',
  });
}

function legacyMigrationInput(current: Appearance): AppearanceUpdate | null {
  const legacyMode = localStorage.getItem(LEGACY_MODE_KEY);
  const legacyScheme = localStorage.getItem(LEGACY_SCHEME_KEY);
  if (!legacyMode && !legacyScheme) return null;
  const themeMode = isThemeMode(legacyMode) ? legacyMode : current.themeMode;
  const accent: AccentId = legacyScheme === 'ocean'
    ? 'blue'
    : legacyScheme === 'lighthouse'
      ? 'teal'
      : current.accent;
  return { themeMode, mica: current.mica, accent };
}

function clearLegacyKeys() {
  localStorage.removeItem(LEGACY_MODE_KEY);
  localStorage.removeItem(LEGACY_SCHEME_KEY);
}

appearanceState = readAppearanceCache();
if (appearanceState) applyAppearanceToDocument(appearanceState);

function commit(next: Appearance) {
  appearanceState = next;
  writeAppearanceCache(next);
  applyAppearanceToDocument(next);
  emit();
}

preferredDarkMedia?.addEventListener('change', (event) => {
  prefersDarkState = event.matches;
  const current = appearanceState;
  if (current) applyAppearanceToDocument(current);
  emit();
});

async function fetchAppearance(): Promise<void> {
  const seqAtStart = writeSeq;
  // A load must never race ahead of queued/failed local writes: wait for the
  // write chain and drop the snapshot if the user edited while it was running.
  if (pendingWrites > 0) await writeChain;
  if (writeSeq !== seqAtStart) return;
  const fetched = await appearanceApi.get();
  if (writeSeq !== seqAtStart) return;
  confirmedState = fetched;
  commit(fetched);
  if (fetched.initialized) {
    clearLegacyKeys();
  } else {
    const migration = legacyMigrationInput(fetched);
    if (migration) {
      await enqueueWrite(async () => {
        if (writeSeq !== seqAtStart) return;
        try {
          const migrated = await appearanceApi.update(migration);
          confirmedState = migrated;
          if (writeSeq === seqAtStart) commit(migrated);
          clearLegacyKeys();
        } catch {
          // Keep the legacy keys so the next load can retry the one-time migration.
        }
      });
    }
  }
}

/** Authenticated load; deduplicated while in flight. */
export function loadAppearance(): Promise<void> {
  if (!inFlight) {
    inFlight = fetchAppearance()
      .catch((error: unknown) => {
        if (!(error instanceof ApiError)) console.warn('Failed to load appearance', error);
      })
      .finally(() => {
        readyState = true;
        inFlight = null;
        emit();
      });
  }
  return inFlight;
}

/** Pre-auth load for the login page; only theme/accent/background thumbnail are exposed. */
export async function loadPublicAppearance(): Promise<void> {
  try {
    applyPublicAppearance(await appearanceApi.publicAppearance());
  } catch {
    // Keep the cached/first-paint appearance when the public endpoint is unavailable.
  }
}

export function bootstrapAppearance(): Promise<void> {
  const hasToken = Boolean(localStorage.getItem(SESSION_TOKEN_KEY));
  return hasToken ? loadAppearance() : loadPublicAppearance();
}

function updatePayload(current: Appearance, input: AppearanceUpdate): AppearanceUpdate {
  return {
    themeMode: input.themeMode,
    mica: input.mica,
    accent: input.accent,
    ...(input.background ? { background: { kind: input.background.kind, presetId: input.background.presetId } } : {}),
  };
}

function optimistic(current: Appearance, input: AppearanceUpdate): Appearance {
  const background = input.background
    ? {
        ...current.background,
        kind: input.background.kind,
        presetId: input.background.presetId,
      }
    : current.background;
  const showThumb = background.kind === 'image';
  return {
    ...current,
    themeMode: input.themeMode,
    mica: input.mica,
    accent: input.accent,
    background,
    thumbDataUrl: showThumb ? current.thumbDataUrl : null,
  };
}

export function saveAppearance(input: AppearanceUpdate): Promise<void> {
  const current = appearanceState;
  if (!current) return Promise.reject(new Error('Appearance is not loaded yet'));
  const seq = ++writeSeq;
  const payload = updatePayload(current, input);
  const fallback = confirmedState ?? current;
  commit(optimistic(current, input));
  return enqueueWrite(async () => {
    try {
      const saved = await appearanceApi.update(payload);
      confirmedState = saved;
      if (seq === writeSeq) commit(saved);
    } catch (error) {
      // A superseded intent no longer owns the UI: a newer click is already
      // shown optimistically and its own request will decide the final state.
      if (seq !== writeSeq) return;
      // Roll back to the latest server-confirmed state rather than the snapshot
      // captured at click time: an earlier queued write may have succeeded while
      // this request was in flight, and reverting past it would desync the UI
      // from the server (which would then make later toggles appear ignored).
      commit(confirmedState ?? fallback);
      throw error;
    }
  });
}

export function setThemeMode(themeMode: ThemeMode) {
  const current = appearanceState;
  if (!current) return Promise.reject(new Error('Appearance is not loaded yet'));
  return saveAppearance({ themeMode, mica: current.mica, accent: current.accent });
}

export function setMica(mica: boolean) {
  const current = appearanceState;
  if (!current) return Promise.reject(new Error('Appearance is not loaded yet'));
  return saveAppearance({ themeMode: current.themeMode, mica, accent: current.accent });
}

export function setAccent(accent: AccentId) {
  const current = appearanceState;
  if (!current) return Promise.reject(new Error('Appearance is not loaded yet'));
  return saveAppearance({ themeMode: current.themeMode, mica: current.mica, accent });
}

export function setBackground(kind: 'none' | 'preset', presetId: string | null) {
  const current = appearanceState;
  if (!current) return Promise.reject(new Error('Appearance is not loaded yet'));
  return saveAppearance({
    themeMode: current.themeMode,
    mica: current.mica,
    accent: current.accent,
    background: { kind, presetId },
  });
}

export function enableImageBackground() {
  const current = appearanceState;
  if (!current || !current.background.hasImage) {
    return Promise.reject(new Error('No uploaded background image is available'));
  }
  return saveAppearance({
    themeMode: current.themeMode,
    mica: current.mica,
    accent: current.accent,
    background: { kind: 'image', presetId: null },
  });
}

export function validateBackgroundFile(file: File): 'type' | 'size' | 'dimensions' | null {
  if (!BACKGROUND_TYPES.includes(file.type)) return 'type';
  if (file.size > MAX_BACKGROUND_BYTES) return 'size';
  return null;
}

const MAX_BACKGROUND_EDGE = 2560;

export async function normalizeBackgroundFile(file: File): Promise<File> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return file;
  try {
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, MAX_BACKGROUND_EDGE / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) {
      bitmap.close?.();
      return file;
    }
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((value) => resolve(value), type, 0.9);
    });
    if (!blob) return file;
    const name = file.name.replace(/\.(jpe?g|png)$/i, type === 'image/png' ? '.png' : '.jpg');
    return new File([blob], name, { type });
  } catch {
    return file;
  }
}

export function uploadBackgroundImage(file: File): Promise<void> {
  const invalid = validateBackgroundFile(file);
  if (invalid) {
    const error = new Error(`background_${invalid}`);
    (error as Error & { code?: string }).code = `appearance_${invalid}`;
    return Promise.reject(error);
  }
  const seq = ++writeSeq;
  return enqueueWrite(async () => {
    const normalized = await normalizeBackgroundFile(file);
    const saved = await appearanceApi.uploadBackground(normalized);
    confirmedState = saved;
    if (seq === writeSeq) commit(saved);
  });
}

export function removeBackgroundImage(): Promise<void> {
  const seq = ++writeSeq;
  return enqueueWrite(async () => {
    const saved = await appearanceApi.removeBackground();
    confirmedState = saved;
    if (seq === writeSeq) {
      commit(saved);
      clearBackgroundPreview();
    }
  });
}

export async function resetAppearance(): Promise<void> {
  if (appearanceState?.background.hasImage) {
    await removeBackgroundImage();
  }
  await saveAppearance({ themeMode: 'system', mica: true, accent: 'blue', background: { kind: 'none', presetId: null } });
}

export async function loadBackgroundPreview(): Promise<string | null> {
  if (!appearanceState?.background.hasImage) {
    clearBackgroundPreview();
    return null;
  }
  const result = await appearanceApi.backgroundContent('full');
  clearBackgroundPreview();
  previewUrlState = URL.createObjectURL(result.blob);
  emit();
  return previewUrlState;
}

export function clearBackgroundPreview() {
  if (previewUrlState) URL.revokeObjectURL(previewUrlState);
  previewUrlState = null;
  emit();
}

interface AppearanceSnapshot {
  appearance: Appearance | null;
  ready: boolean;
  resolvedTheme: ResolvedTheme;
  previewUrl: string | null;
}

let snapshot: AppearanceSnapshot = {
  appearance: appearanceState,
  ready: readyState,
  resolvedTheme: appearanceState ? resolveTheme(appearanceState) : (prefersDarkState ? 'dark' : 'light'),
  previewUrl: previewUrlState,
};

function subscribeSnapshot(listener: () => void) {
  return subscribe(listener);
}

function getSnapshot() {
  return snapshot;
}

export function getAppearanceSnapshot() {
  return snapshot;
}

export function useAppearance() {
  const state = useSyncExternalStore(subscribeSnapshot, getSnapshot, getSnapshot);
  return {
    ...state,
    presetBackgrounds: PRESET_BACKGROUNDS,
    accentPresets: ACCENT_PRESETS,
    load: loadAppearance,
    loadPublic: loadPublicAppearance,
    bootstrap: bootstrapAppearance,
    save: saveAppearance,
    setThemeMode,
    setMica,
    setAccent,
    setBackground,
    enableImageBackground,
    uploadBackground: uploadBackgroundImage,
    removeBackground: removeBackgroundImage,
    reset: resetAppearance,
    loadPreview: loadBackgroundPreview,
    clearPreview: clearBackgroundPreview,
    validateBackgroundFile,
    normalizeBackgroundFile,
  };
}
