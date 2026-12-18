import { useEffect, useId, useRef, type ComponentPropsWithRef, type ReactNode } from 'react';
import { Check, Minus } from '@/icons';
import { cn } from '@/utils/cn';

export interface CheckboxProps extends Omit<ComponentPropsWithRef<'input'>, 'type'> {
  label?: ReactNode;
  description?: ReactNode;
  indeterminate?: boolean;
}

/** Native checkbox with a custom mark; supports checked, mixed and disabled states. */
export function Checkbox({
  label,
  description,
  indeterminate = false,
  className,
  id,
  disabled,
  ...rest
}: CheckboxProps) {
  const generatedId = useId();
  const inputId = id ?? `ui-checkbox-${generatedId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const ref = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate, rest.checked]);

  return (
    <label
      className={cn('ui-checkbox', disabled && 'is-disabled', !label && !description && 'ui-checkbox--bare', className)}
      htmlFor={inputId}
    >
      <span className="ui-checkbox__box">
        <input
          {...rest}
          ref={ref}
          id={inputId}
          type="checkbox"
          className="ui-checkbox__input"
          disabled={disabled}
          aria-checked={indeterminate ? 'mixed' : undefined}
        />
        <span className="ui-checkbox__mark" aria-hidden="true">
          <Check className="ui-checkbox__check" />
          <Minus className="ui-checkbox__dash" />
        </span>
      </span>
      {label || description ? (
        <span className="ui-checkbox__text">
          {label ? <span className="ui-checkbox__label">{label}</span> : null}
          {description ? <span className="ui-checkbox__description">{description}</span> : null}
        </span>
      ) : null}
    </label>
  );
}

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  id?: string;
  className?: string;
  required?: boolean;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false';
  'aria-label'?: string;
}

/** Binary switch (role="switch") with an optional label and description. */
export function Switch({
  checked,
  onChange,
  label,
  description,
  disabled = false,
  id,
  className,
  required,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  'aria-label': ariaLabel,
}: SwitchProps) {
  const generatedId = useId();
  const controlId = id ?? `ui-switch-${generatedId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const labelId = `${controlId}-label`;
  const descriptionId = `${controlId}-description`;
  const hasText = Boolean(label || description);
  return (
    <div className={cn('ui-switch', disabled && 'is-disabled', className)}>
      <button
        type="button"
        id={controlId}
        role="switch"
        aria-checked={checked}
        aria-label={!hasText ? ariaLabel : undefined}
        aria-labelledby={hasText && label ? labelId : undefined}
        aria-describedby={[ariaDescribedBy, hasText && description ? descriptionId : null].filter(Boolean).join(' ') || undefined}
        aria-invalid={ariaInvalid === true || ariaInvalid === 'true' ? true : undefined}
        aria-required={required || undefined}
        disabled={disabled}
        className="ui-switch__control"
        onClick={() => onChange(!checked)}
      >
        <span className="ui-switch__thumb" aria-hidden="true" />
      </button>
      {hasText ? (
        <span
          className="ui-switch__text"
          onClick={disabled ? undefined : () => onChange(!checked)}
        >
          {label ? (
            <span className="ui-switch__label" id={labelId}>
              {label}
            </span>
          ) : null}
          {description ? (
            <span className="ui-switch__description" id={descriptionId}>
              {description}
            </span>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

export interface RadioOption {
  value: string;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
}

export interface RadioGroupProps {
  name: string;
  value: string;
  onChange: (value: string) => void;
  options: RadioOption[];
  orientation?: 'vertical' | 'horizontal';
  className?: string;
  id?: string;
  required?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false';
}

/** Native radio group; arrow-key navigation and grouping come from the browser. */
export function RadioGroup({
  name,
  value,
  onChange,
  options,
  orientation = 'vertical',
  className,
  id,
  required,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
}: RadioGroupProps) {
  return (
    <div
      id={id}
      role="radiogroup"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-describedby={ariaDescribedBy}
      aria-invalid={ariaInvalid === true || ariaInvalid === 'true' ? true : undefined}
      aria-required={required || undefined}
      className={cn('ui-radio-group', `ui-radio-group--${orientation}`, className)}
    >
      {options.map((option) => {
        const optionId = `${name}-${option.value}`.replace(/[^a-zA-Z0-9_-]/g, '-');
        return (
          <label
            key={option.value}
            className={cn('ui-radio', option.disabled && 'is-disabled')}
            htmlFor={optionId}
          >
            <input
              id={optionId}
              type="radio"
              className="ui-radio__input"
              name={name}
              value={option.value}
              checked={value === option.value}
              disabled={option.disabled}
              required={required}
              onChange={() => onChange(option.value)}
            />
            <span className="ui-radio__mark" aria-hidden="true">
              <span className="ui-radio__dot" />
            </span>
            <span className="ui-radio__text">
              <span className="ui-radio__label">{option.label}</span>
              {option.description ? (
                <span className="ui-radio__description">{option.description}</span>
              ) : null}
            </span>
          </label>
        );
      })}
    </div>
  );
}
