import type { ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, RotateCcw, XCircle } from '@/icons';
import { Button, Spinner, cn } from '@/components/ui';
import { useI18n } from '@/i18n';
import type { AutoSaveState, AutoSaveStatusLabels } from './useDebouncedAutoSave';

/** Shared auto-save status labels (UI-SET-014). */
export function useAutoSaveLabels(): AutoSaveStatusLabels {
  const { t } = useI18n();
  return {
    saving: t('settingsPage.autoSave.saving'),
    saved: t('settingsPage.autoSave.saved'),
    failed: t('settingsPage.autoSave.failed'),
    invalid: t('settingsPage.autoSave.invalid'),
    retry: t('common.retry'),
  };
}

export interface AutoSaveStatusProps {
  status: AutoSaveState;
  labels: AutoSaveStatusLabels;
  onRetry?: () => void;
}

/**
 * Read-only auto-save state indicator (SM-07): idle → nothing; pending/saving
 * → spinner + label; saved → confirmation that fades back to idle; invalid →
 * local validation error; error → in-place retry button (no toast/dialog).
 */
export function AutoSaveStatus({ status, labels, onRetry }: AutoSaveStatusProps) {
  if (status === 'idle') return null;

  return (
    <span
      data-autosave-status=""
      data-autosave-state={status}
      role={status === 'error' ? 'alert' : 'status'}
      aria-live={status === 'error' ? 'assertive' : 'polite'}
      className={cn('settings-autosave', `settings-autosave--${status}`)}
    >
      {status === 'pending' || status === 'saving' ? (
        <>
          <Spinner size="sm" decorative />
          <span>{labels.saving}</span>
        </>
      ) : status === 'saved' ? (
        <>
          <CheckCircle2 size={14} aria-hidden="true" />
          <span>{labels.saved}</span>
        </>
      ) : status === 'invalid' ? (
        <>
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{labels.invalid}</span>
        </>
      ) : (
        <>
          <XCircle size={14} aria-hidden="true" />
          <span>{labels.failed}</span>
          <Button
            size="sm"
            variant="ghost"
            data-autosave-retry=""
            icon={<RotateCcw size={14} aria-hidden="true" />}
            onClick={onRetry}
          >
            {labels.retry}
          </Button>
        </>
      )}
    </span>
  );
}

export interface SettingsSectionProps {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
}

/** Seamark settings partition: header row + one surface card. */
export function SettingsSection({ title, description, actions, footer, children, className }: SettingsSectionProps) {
  const showHeader = Boolean(title || description || actions);
  return (
    <section data-settings-section="" className={cn('settings-section', className)}>
      {showHeader ? (
        <div className="settings-section__head">
          <div className="settings-section__heading">
            {title ? <h2 className="settings-section__title">{title}</h2> : null}
            {description ? <p className="settings-section__desc">{description}</p> : null}
          </div>
          {actions ? <div className="settings-section__actions">{actions}</div> : null}
        </div>
      ) : null}
      <div className="settings-section__card">
        <div className="settings-section__rows">{children}</div>
      </div>
      {footer ? <div className="settings-section__footer">{footer}</div> : null}
    </section>
  );
}

export interface SettingsCardProps {
  title?: ReactNode;
  description?: ReactNode;
  tip?: ReactNode;
  control?: ReactNode;
  hint?: ReactNode;
  stacked?: boolean;
  invalid?: boolean;
  disabled?: boolean;
  htmlFor?: string;
  children?: ReactNode;
  className?: string;
}

/**
 * A settings row: label/description on the left, control on the right; on
 * narrow viewports the control moves below the label (SM-05). `hint` carries
 * field errors or helper copy underneath the control.
 */
export function SettingsCard({
  title,
  description,
  tip,
  control,
  hint,
  stacked = false,
  invalid = false,
  disabled = false,
  htmlFor,
  children,
  className,
}: SettingsCardProps) {
  const hasLead = Boolean(title || description || tip);
  return (
    <div
      data-settings-card=""
      className={cn(
        'settings-card',
        stacked && 'settings-card--stacked',
        invalid && 'settings-card--invalid',
        disabled && 'settings-card--disabled',
        !hasLead && 'settings-card--plain',
        className,
      )}
      aria-invalid={invalid || undefined}
    >
      {hasLead ? (
        <div className="settings-card__lead">
          {title ? (
            <div className="settings-card__title-row">
              {htmlFor ? (
                <label className="settings-card__title" htmlFor={htmlFor}>
                  {title}
                </label>
              ) : (
                <span className="settings-card__title">{title}</span>
              )}
              {tip ? (
                <span className="settings-card__tip" title={typeof tip === 'string' ? tip : undefined}>
                  {tip}
                </span>
              ) : null}
            </div>
          ) : null}
          {description ? <p className="settings-card__desc">{description}</p> : null}
        </div>
      ) : null}
      <div className="settings-card__control">
        {control}
        {hint ? <div className="settings-card__hint">{hint}</div> : null}
      </div>
      {children ? <div className="settings-card__body">{children}</div> : null}
    </div>
  );
}

/** Field-level inline error, bound to a control through aria-describedby. */
export function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  if (!children) return null;
  return (
    <span id={id} className="settings-field-error" role="alert">
      <AlertTriangle size={13} aria-hidden="true" />
      <span>{children}</span>
    </span>
  );
}

export default SettingsSection;
