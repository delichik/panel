import { useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, ChevronRight, Image as ImageIcon, Moon, Sun } from '@/icons';
import { Button, Popover, SegmentedControl, useErrorDialog } from '@/components/ui';
import { useI18n } from '@/i18n';
import { ACCENT_PRESETS, THEME_MODES, useAppearance } from '@/design/appearance';
import { focusWithoutScroll } from '@/utils/focus';
import type { AccentId, ThemeMode } from '@/types/appearance';

/**
 * Title-bar appearance popover (Seamark v1.1 SM-07): theme mode, the nine
 * accent presets and a shortcut to the background manager. All writes go
 * through `useAppearance()`; failures are reported by the global blocking
 * error dialog (the appearance store never toasts).
 *
 * The old WinUI "Mica" switch is intentionally NOT rendered any more: the new
 * design uses solid surfaces, no frosted glass. The stored `mica` preference
 * is preserved untouched in the saved payload for backwards compatibility.
 */
export default function AppearanceFlyout() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const notifyError = useErrorDialog();
  const { appearance, resolvedTheme, setThemeMode, setAccent } = useAppearance();
  const [open, setOpen] = useState(false);
  // Number of writes still in flight. Clicks are never dropped while a save is
  // pending: every click becomes an optimistic intent, and the appearance store
  // serializes them in click order, so only the newest intent decides the
  // final UI state and the error dialog. This keeps a slow PUT from making the
  // panel look unresponsive (previously `if (saving) return` swallowed clicks,
  // which is the "switch to light then cannot switch again" symptom).
  const [saving, setSaving] = useState(0);

  const themeMode: ThemeMode = appearance?.themeMode ?? 'system';
  const accent: AccentId = appearance?.accent ?? 'blue';
  const TriggerIcon = resolvedTheme === 'dark' ? Moon : Sun;
  const ready = appearance !== null;

  async function persist(action: () => Promise<void>) {
    if (!ready) return;
    setSaving((count) => count + 1);
    try {
      await action();
    } catch (error) {
      notifyError(t('appearance.errors.save'), error);
    } finally {
      setSaving((count) => Math.max(0, count - 1));
    }
  }

  function moveAccent(event: ReactKeyboardEvent<HTMLElement>, current: AccentId) {
    const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
    const backward = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
    if (!forward && !backward && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const ids = ACCENT_PRESETS.map((preset) => preset.id);
    const index = Math.max(0, ids.indexOf(current));
    let next = index;
    if (forward) next = (index + 1) % ids.length;
    if (backward) next = (index - 1 + ids.length) % ids.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = ids.length - 1;
    const target = ids[next]!;
    if (target !== accent) void persist(() => setAccent(target));
    requestAnimationFrame(() => {
      const root = event.currentTarget;
      focusWithoutScroll(root.querySelector<HTMLElement>(`[data-accent-id="${target}"]`));
    });
  }

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      ariaLabel={t('appearance.title')}
      className="appearance-popover"
      trigger={
        <Button
          variant="ghost"
          size="sm"
          className="appearance-trigger"
          aria-label={t('appearance.title')}
          icon={<TriggerIcon size={16} aria-hidden="true" />}
          title={t('appearance.title')}
        />
      }
    >
      {() => (
        <div className="appearance-panel" aria-busy={saving > 0 ? 'true' : undefined}>
          <p className="appearance-panel__label">{t('appearance.theme.label')}</p>
          <SegmentedControl
            ariaLabel={t('appearance.theme.label')}
            value={themeMode}
            onChange={(value) => {
              if (value !== themeMode) void persist(() => setThemeMode(value as ThemeMode));
            }}
            options={THEME_MODES.map((mode) => ({ value: mode, label: t(`appearance.theme.${mode}`) }))}
          />

          <p className="appearance-panel__label appearance-panel__label--spaced">{t('appearance.accent.label')}</p>
          <div
            role="radiogroup"
            aria-label={t('appearance.accent.label')}
            className="appearance-swatches"
            onKeyDown={(event) => moveAccent(event, accent)}
          >
            {ACCENT_PRESETS.map((preset) => {
              const selected = accent === preset.id;
              const label = t(`appearance.accent.${preset.id}`);
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="radio"
                  data-accent-id={preset.id}
                  aria-label={label}
                  aria-checked={selected}
                  title={label}
                  tabIndex={selected ? 0 : -1}
                  className={`appearance-swatch${selected ? ' appearance-swatch--selected' : ''}`}
                  style={{ backgroundColor: preset.seed }}
                  onClick={() => {
                    if (!selected) void persist(() => setAccent(preset.id));
                  }}
                >
                  {selected ? <Check size={14} color="#fff" aria-hidden="true" /> : null}
                </button>
              );
            })}
          </div>

          <div className="appearance-panel__divider">
            <button
              type="button"
              className="appearance-panel__link"
              onClick={() => {
                setOpen(false);
                void navigate('/settings/appearance');
              }}
            >
              <ImageIcon size={16} aria-hidden="true" />
              <span>{t('appearance.background.manage')}</span>
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </Popover>
  );
}
