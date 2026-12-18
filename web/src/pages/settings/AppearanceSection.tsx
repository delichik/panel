import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Check, Image as ImageIcon, RefreshCcw, RotateCcw, Trash2, Upload } from '@/icons';
import { Button, EmptyState, InfoBar, Skeleton, Spinner, useErrorDialog, useToast } from '@/components/ui';
import { useAppearance } from '@/design/appearance';
import { useI18n } from '@/i18n';
import type { AccentId, PresetBackgroundId, ThemeMode } from '@/types/appearance';
import { SettingsCard, SettingsSection } from './SettingsPrimitives';
import './settings.css';

type PendingKind = '' | 'save' | 'upload' | 'remove' | 'reset';

/**
 * Appearance partition (UI-SET-013 / SM-07). All state lives in the shared
 * `@/design/appearance` store, so the shell (theme, accent, background)
 * reacts immediately; this section only orchestrates the controls and error
 * feedback. Optimistic updates and rollback are owned by the store.
 *
 * Mica is a legacy desktop-only preference; per the Seamark visual baseline
 * the switch is not exposed in the rebuilt appearance UI. The stored
 * preference (`appearance.mica`) is left untouched in the shared store.
 */
export default function AppearanceSection() {
  const { t } = useI18n();
  const reportError = useErrorDialog();
  const toast = useToast();
  const {
    appearance,
    ready,
    accentPresets,
    presetBackgrounds,
    previewUrl,
    load,
    setThemeMode,
    setAccent,
    setBackground,
    enableImageBackground,
    uploadBackground,
    removeBackground,
    reset,
    loadPreview,
    clearPreview,
    validateBackgroundFile,
  } = useAppearance();

  const [pending, setPending] = useState<PendingKind>('');
  const [previewPending, setPreviewPending] = useState(false);
  const [localError, setLocalError] = useState('');
  const pendingRef = useRef<PendingKind>('');
  const appearanceRef = useRef(appearance);
  appearanceRef.current = appearance;
  const readyRef = useRef(ready);
  readyRef.current = ready;
  const disposedRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const busy = pending !== '';
  const loadFailed = ready && !appearance;

  useEffect(() => {
    disposedRef.current = false;
    if (!readyRef.current) void load();
    return () => {
      disposedRef.current = true;
      clearPreview();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const background = appearance?.background;
  useEffect(() => {
    if (!ready || !background) return;
    let active = true;
    if (background.kind === 'image' && background.hasImage) {
      setPreviewPending(true);
      loadPreview()
        .catch(() => {
          if (active) clearPreview();
        })
        .finally(() => {
          if (active && !disposedRef.current) setPreviewPending(false);
        });
    } else {
      clearPreview();
    }
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, background?.kind, background?.hasImage, background?.revision]);

  async function runAction(
    kind: Exclude<PendingKind, ''>,
    failureKey: string,
    action: () => Promise<void>,
    successKey?: string,
  ) {
    if (pendingRef.current) return;
    pendingRef.current = kind;
    setPending(kind);
    try {
      await action();
      if (successKey) toast.success(t(successKey));
    } catch (error) {
      reportError(t(failureKey), error);
    } finally {
      pendingRef.current = '';
      setPending('');
    }
  }

  function changeTheme(mode: ThemeMode) {
    if (!appearanceRef.current || appearanceRef.current.themeMode === mode) return;
    void runAction('save', 'appearance.errors.save', () => setThemeMode(mode));
  }

  function changeAccent(value: AccentId) {
    if (!appearanceRef.current || appearanceRef.current.accent === value) return;
    void runAction('save', 'appearance.errors.save', () => setAccent(value));
  }

  function selectSolid() {
    if (!appearanceRef.current) return;
    void runAction('save', 'appearance.errors.save', async () => {
      await setBackground('none', null);
      clearPreview();
    });
  }

  function selectPreset(value: PresetBackgroundId) {
    if (!appearanceRef.current) return;
    void runAction('save', 'appearance.errors.save', async () => {
      await setBackground('preset', value);
      clearPreview();
    });
  }

  function selectImage() {
    if (!appearanceRef.current) return;
    void runAction('save', 'appearance.errors.save', async () => {
      await enableImageBackground();
    });
  }

  function onFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setLocalError('');
    const invalid = validateBackgroundFile(file);
    if (invalid) {
      setLocalError(t(`appearance.errors.${invalid}`));
      return;
    }
    void runAction(
      'upload',
      'appearance.errors.upload',
      async () => {
        await uploadBackground(file);
      },
      'appearance.saved',
    );
  }

  function removeImage() {
    void runAction(
      'remove',
      'appearance.errors.upload',
      async () => {
        await removeBackground();
        clearPreview();
      },
      'appearance.saved',
    );
  }

  function resetAppearance() {
    void runAction(
      'reset',
      'appearance.errors.save',
      async () => {
        await reset();
        clearPreview();
        setLocalError('');
      },
      'appearance.saved',
    );
  }

  if (!loadFailed && !appearance) {
    return (
      <div className="settings-stack" aria-busy="true">
        <SettingsSection title={t('appearance.title')} description={t('appearance.description')}>
          <div className="settings-skeleton">
            <Skeleton height={48} />
            <Skeleton height={48} />
            <Skeleton height={88} />
            <Skeleton height={160} />
          </div>
        </SettingsSection>
      </div>
    );
  }

  const description = (
    <span className="row settings-inline-status">
      {t('appearance.description')}
      {busy ? (
        <span className="row settings-busy" aria-live="polite">
          <Spinner size="sm" decorative />
          {t('settingsPage.autoSave.saving')}
        </span>
      ) : null}
    </span>
  );

  const themeOptions: { value: ThemeMode; label: string }[] = [
    { value: 'system', label: t('appearance.theme.system') },
    { value: 'light', label: t('appearance.theme.light') },
    { value: 'dark', label: t('appearance.theme.dark') },
  ];

  const hasImage = Boolean(appearance?.background.hasImage);

  return (
    <div className="settings-stack">
      <SettingsSection title={t('appearance.title')} description={description}>
        {loadFailed ? (
          <div className="settings-inline-pad">
            <InfoBar tone="danger">
              <div className="row settings-inline-between">
                <span>{t('appearance.errors.load')}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<RefreshCcw size={14} aria-hidden="true" />}
                  onClick={() => void load()}
                >
                  {t('common.retry')}
                </Button>
              </div>
            </InfoBar>
          </div>
        ) : appearance ? (
          <>
            <SettingsCard
              title={t('appearance.theme.label')}
              control={
                <div role="radiogroup" aria-label={t('appearance.theme.label')} className="settings-segmented">
                  {themeOptions.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={appearance.themeMode === option.value}
                      className="settings-segment"
                      disabled={busy}
                      onClick={() => changeTheme(option.value)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              }
            />
            <SettingsCard title={t('appearance.accent.label')} stacked>
              <AccentPalette
                value={appearance.accent}
                presets={accentPresets}
                disabled={busy}
                label={t('appearance.accent.label')}
                onChange={changeAccent}
              />
            </SettingsCard>
            <SettingsCard title={t('appearance.background.label')} description={t('appearance.background.hint')} stacked>
              <div className="appearance-bg">
                <div className="appearance-bg__preview">
                  {appearance.background.kind === 'image' && previewUrl ? (
                    <img src={previewUrl} alt={t('appearance.background.preview')} />
                  ) : appearance.background.kind === 'image' && appearance.thumbDataUrl ? (
                    <div
                      role="img"
                      aria-label={t('appearance.background.preview')}
                      className="appearance-bg__image-fill"
                      style={{ backgroundImage: `url(${appearance.thumbDataUrl})` }}
                    />
                  ) : appearance.background.kind === 'preset' ? (
                    <div
                      role="img"
                      aria-label={t('appearance.background.preview')}
                      className="appearance-bg__image-fill"
                      style={{
                        backgroundImage:
                          presetBackgrounds.find((preset) => preset.id === appearance.background.presetId)?.gradient ??
                          undefined,
                      }}
                    />
                  ) : (
                    <div className="appearance-bg__none">{t('appearance.background.none')}</div>
                  )}
                  {pending === 'upload' ? (
                    <div className="appearance-bg__overlay" role="status">
                      <Spinner size="sm" /> {t('appearance.background.uploading')}
                    </div>
                  ) : previewPending ? (
                    <div className="appearance-bg__overlay" role="status">
                      <Spinner size="sm" /> {t('appearance.background.preview')}
                    </div>
                  ) : null}
                </div>
                <div className="appearance-bg__side">
                  <div
                    role="radiogroup"
                    aria-label={t('appearance.background.label')}
                    className="appearance-bg__options"
                  >
                    <BackgroundOption
                      label={t('appearance.background.none')}
                      selected={appearance.background.kind === 'none'}
                      disabled={busy}
                      onSelect={selectSolid}
                    />
                    {presetBackgrounds.map((preset) => (
                      <BackgroundOption
                        key={preset.id}
                        label={t(`appearance.preset.${preset.id}`)}
                        gradient={preset.gradient}
                        selected={appearance.background.kind === 'preset' && appearance.background.presetId === preset.id}
                        disabled={busy}
                        onSelect={() => selectPreset(preset.id)}
                      />
                    ))}
                    {hasImage ? (
                      <BackgroundOption
                        label={t('appearance.background.image')}
                        image
                        thumbUrl={appearance.thumbDataUrl}
                        selected={appearance.background.kind === 'image'}
                        disabled={busy}
                        onSelect={selectImage}
                      />
                    ) : null}
                  </div>
                  <div className="row appearance-bg__actions">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/jpeg,image/png"
                      className="sr-only"
                      tabIndex={-1}
                      aria-hidden="true"
                      onChange={onFileChange}
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Upload size={14} aria-hidden="true" />}
                      loading={pending === 'upload'}
                      disabled={busy}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {hasImage ? t('appearance.background.replace') : t('appearance.background.upload')}
                    </Button>
                    {hasImage ? (
                      <Button
                        size="sm"
                        variant="danger"
                        icon={<Trash2 size={14} aria-hidden="true" />}
                        disabled={busy}
                        onClick={removeImage}
                      >
                        {t('appearance.background.remove')}
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<RotateCcw size={14} aria-hidden="true" />}
                      disabled={busy}
                      onClick={resetAppearance}
                    >
                      {t('appearance.reset')}
                    </Button>
                  </div>
                  {localError ? (
                    <InfoBar tone="danger">
                      <span>{localError}</span>
                    </InfoBar>
                  ) : null}
                </div>
              </div>
            </SettingsCard>
          </>
        ) : (
          <div className="settings-inline-pad">
            <EmptyState title={t('appearance.errors.load')} action={<Button onClick={() => void load()}>{t('common.retry')}</Button>} />
          </div>
        )}
      </SettingsSection>
    </div>
  );
}

interface AccentPaletteProps {
  value: AccentId;
  label: string;
  presets: readonly { id: AccentId; seed: string }[];
  disabled?: boolean;
  onChange: (value: AccentId) => void;
}

/** Accent swatches: single tab stop radiogroup with arrow / Home / End keys. */
function AccentPalette({ value, label, presets, disabled = false, onChange }: AccentPaletteProps) {
  const { t } = useI18n();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  function onKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    if (disabled) return;
    const total = presets.length;
    let next = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % total;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + total) % total;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = total - 1;
    if (next < 0) return;
    event.preventDefault();
    onChange(presets[next]!.id);
    refs.current[next]?.focus();
  }

  return (
    <div role="radiogroup" aria-label={label} className="appearance-accent">
      {presets.map((preset, index) => {
        const checked = value === preset.id;
        return (
          <button
            key={preset.id}
            ref={(node) => {
              refs.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={t(`appearance.accent.${preset.id}`)}
            title={t(`appearance.accent.${preset.id}`)}
            tabIndex={checked ? 0 : -1}
            disabled={disabled}
            className="appearance-accent__swatch"
            style={{ backgroundColor: preset.seed }}
            onClick={() => {
              if (!checked) onChange(preset.id);
            }}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {checked ? <Check size={16} aria-hidden="true" /> : null}
          </button>
        );
      })}
    </div>
  );
}

interface BackgroundOptionProps {
  label: string;
  selected: boolean;
  disabled?: boolean;
  gradient?: string;
  image?: boolean;
  thumbUrl?: string | null;
  onSelect: () => void;
}

function BackgroundOption({ label, selected, disabled, gradient, image, thumbUrl, onSelect }: BackgroundOptionProps) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-label={label}
      disabled={disabled}
      className="appearance-bg__option"
      data-selected={selected || undefined}
      onClick={onSelect}
    >
      <span
        className="appearance-bg__option-art"
        style={
          gradient
            ? { backgroundImage: gradient }
            : image && thumbUrl
              ? { backgroundImage: `url(${thumbUrl})`, backgroundSize: 'cover', backgroundPosition: 'center' }
              : undefined
        }
      >
        {image ? <ImageIcon size={16} aria-hidden="true" /> : null}
      </span>
      <span className="appearance-bg__option-label">{label}</span>
    </button>
  );
}
