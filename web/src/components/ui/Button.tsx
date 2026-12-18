import type { ComponentPropsWithRef, ReactNode } from 'react';
import { LoaderCircle } from '@/icons';
import { useI18n } from '@/i18n';
import { cn } from '@/utils/cn';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'link';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface SpinnerProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  /** Accessible name for a standalone spinner. Defaults to the shared "Loading…" label. */
  label?: string;
  /** Decorative spinners sit inside a control that already exposes its busy state. */
  decorative?: boolean;
}

/** Small indeterminate activity indicator. */
export function Spinner({ size = 'md', className, label, decorative = false }: SpinnerProps) {
  const { t } = useI18n();
  return (
    <span
      className={cn('ui-spinner', `ui-spinner--${size}`, className)}
      {...(decorative
        ? { 'aria-hidden': true }
        : { role: 'status', 'aria-label': label ?? t('ui.loading') })}
    >
      <LoaderCircle aria-hidden="true" />
    </span>
  );
}

export interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  /** Leading icon (decorative; the button label carries the accessible name). */
  icon?: ReactNode;
  iconAfter?: ReactNode;
  block?: boolean;
}

/**
 * Primary action control. While `loading` the button stays labelled, keeps its
 * width and exposes `aria-busy`; it is disabled so repeated clicks cannot fire.
 */
export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  icon,
  iconAfter,
  block = false,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  const hasText = children !== undefined && children !== null && children !== false && children !== '';
  const overlaySpinner = loading && !icon;
  return (
    <button
      {...rest}
      type={type}
      className={cn(
        'ui-btn',
        `ui-btn--${variant}`,
        `ui-btn--${size}`,
        block && 'ui-btn--block',
        loading && 'is-loading',
        overlaySpinner && 'ui-btn--loading-overlay',
        !hasText && 'ui-btn--icon-only',
        className,
      )}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    >
      {loading && icon ? (
        <span className="ui-btn__icon" aria-hidden="true">
          <Spinner size="sm" decorative />
        </span>
      ) : icon ? (
        <span className="ui-btn__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      {hasText ? <span className="ui-btn__label">{children}</span> : null}
      {loading && overlaySpinner ? (
        <span className="ui-btn__spinner-overlay" aria-hidden="true">
          <Spinner size="sm" decorative />
        </span>
      ) : null}
      {iconAfter ? (
        <span className="ui-btn__icon ui-btn__icon--after" aria-hidden="true">
          {iconAfter}
        </span>
      ) : null}
    </button>
  );
}

export interface IconButtonProps extends Omit<ComponentPropsWithRef<'button'>, 'aria-label'> {
  /** Required accessible name, also used as the native tooltip. */
  label: string;
  icon?: ReactNode;
  variant?: 'ghost' | 'secondary' | 'primary' | 'danger';
  size?: ButtonSize;
  loading?: boolean;
}

/** Square icon-only button; `label` is mandatory so it never ships unnamed. */
export function IconButton({
  label,
  icon,
  variant = 'ghost',
  size = 'md',
  loading = false,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: IconButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      className={cn(
        'ui-btn',
        'ui-icon-btn',
        `ui-btn--${variant}`,
        `ui-btn--${size}`,
        'ui-btn--icon-only',
        loading && 'is-loading',
        className,
      )}
      aria-label={label}
      title={rest.title ?? label}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    >
      {loading ? (
        <span className="ui-btn__icon" aria-hidden="true">
          <Spinner size="sm" decorative />
        </span>
      ) : (
        <span className="ui-btn__icon" aria-hidden="true">
          {icon ?? children}
        </span>
      )}
    </button>
  );
}
