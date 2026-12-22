import { Children, Fragment, isValidElement, useState, type ComponentPropsWithRef, type ReactNode } from 'react';
import { ChevronDown, Eye, EyeOff } from '@/icons';
import { useI18n } from '@/i18n';
import { cn } from '@/utils/cn';

export interface InputProps extends Omit<ComponentPropsWithRef<'input'>, 'prefix'> {
  invalid?: boolean;
  prefix?: ReactNode;
  suffix?: ReactNode;
}

/**
 * Single-line text field. Password inputs get a built-in show/hide toggle with
 * an accessible name from the shared labels. `className` styles the field
 * shell (width, grow, …) while native props go to the `<input>`.
 */
export function Input({
  invalid = false,
  prefix,
  suffix,
  className,
  type = 'text',
  disabled,
  ...rest
}: InputProps) {
  const { t } = useI18n();
  const [revealed, setRevealed] = useState(false);
  const isPassword = type === 'password';
  const resolvedType = isPassword && revealed ? 'text' : type;
  return (
    <div
      className={cn(
        'ui-input',
        invalid && 'is-invalid',
        disabled && 'is-disabled',
        prefix != null && 'has-prefix',
        suffix != null && 'has-suffix',
        className,
      )}
    >
      {prefix != null ? (
        <span className="ui-input__affix ui-input__affix--prefix" aria-hidden="true">
          {prefix}
        </span>
      ) : null}
      <input
        {...rest}
        type={resolvedType}
        disabled={disabled}
        className="ui-input__control"
        aria-invalid={invalid || rest['aria-invalid'] ? true : undefined}
      />
      {isPassword ? (
        <button
          type="button"
          className="ui-input__toggle"
          aria-label={revealed ? t('ui.hidePassword') : t('ui.showPassword')}
          aria-pressed={revealed}
          onClick={() => setRevealed((value) => !value)}
        >
          {revealed ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
        </button>
      ) : null}
      {suffix != null ? (
        <span className="ui-input__affix ui-input__affix--suffix">{suffix}</span>
      ) : null}
    </div>
  );
}

export interface TextareaProps extends ComponentPropsWithRef<'textarea'> {
  invalid?: boolean;
}

/** Multi-line text field; scrolls internally when it grows past its box. */
export function Textarea({ invalid = false, className, rows = 4, disabled, ...rest }: TextareaProps) {
  return (
    <div className={cn('ui-textarea-wrap', invalid && 'is-invalid', disabled && 'is-disabled', className)}>
      <textarea
        {...rest}
        rows={rows}
        disabled={disabled}
        className="ui-textarea"
        aria-invalid={invalid || rest['aria-invalid'] ? true : undefined}
      />
    </div>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends Omit<ComponentPropsWithRef<'select'>, 'prefix'> {
  invalid?: boolean;
  options?: SelectOption[];
  placeholder?: string;
  className?: string;
}

function childrenHaveEmptyOption(node: ReactNode): boolean {
  return Children.toArray(node).some((child) => {
    if (!isValidElement<{ value?: unknown; children?: ReactNode }>(child)) return false;
    if (child.type === 'option' && child.props.value === '') return true;
    if ((child.type === Fragment || child.type === 'optgroup') && child.props.children) {
      return childrenHaveEmptyOption(child.props.children);
    }
    return false;
  });
}

/**
 * Native select with a styled shell and chevron. Accepts either `options` or
 * `<option>` children; a disabled placeholder option is shown when the value
 * is empty or `placeholder` is provided.
 */
export function Select({
  invalid = false,
  options,
  placeholder,
  className,
  children,
  value,
  disabled,
  ...rest
}: SelectProps) {
  const { t } = useI18n();
  const hasEmptyOption = options
    ? options.some((option) => option.value === '')
    : childrenHaveEmptyOption(children);
  const showPlaceholder = placeholder !== undefined || (value === '' && !hasEmptyOption);
  const placeholderLabel = placeholder ?? t('ui.selectPlaceholder');
  return (
    <div className={cn('ui-select', invalid && 'is-invalid', disabled && 'is-disabled', className)}>
      <select
        {...rest}
        value={value}
        disabled={disabled}
        className="ui-select__control"
        aria-invalid={invalid || rest['aria-invalid'] ? true : undefined}
      >
        {showPlaceholder ? (
          <option value="" disabled>
            {placeholderLabel}
          </option>
        ) : null}
        {options
          ? options.map((option) => (
              <option key={option.value} value={option.value} disabled={option.disabled}>
                {option.label}
              </option>
            ))
          : children}
      </select>
      <ChevronDown className="ui-select__chevron" aria-hidden="true" />
    </div>
  );
}
