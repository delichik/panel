import { Children, cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from 'react';
import { AlertCircle } from '@/icons';
import { useI18n } from '@/i18n';
import { cn } from '@/utils/cn';

export interface FormFieldProps {
  label?: ReactNode;
  /** Id of the control. When omitted the control id is derived from the child or generated. */
  htmlFor?: string;
  hint?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  optional?: boolean;
  className?: string;
  children: ReactElement;
}

type ControlProps = Record<string, unknown> & { id?: string };

/**
 * Label + control + hint/error wiring. Clones its single child control to add
 * `id`, `aria-describedby`, `aria-invalid` and `required`, so error text is
 * always programmatically bound to the field.
 */
export function FormField({
  label,
  htmlFor,
  hint,
  error,
  required = false,
  optional = false,
  className,
  children,
}: FormFieldProps) {
  const { t } = useI18n();
  const generatedId = useId();
  const child = Children.only(children);
  const isValid = isValidElement(child);
  const childProps = (isValid ? child.props : {}) as ControlProps;
  const controlId =
    htmlFor ?? childProps.id ?? `ui-field-${generatedId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const hasError = error !== undefined && error !== null && error !== false && error !== '';
  const hasHint = hint !== undefined && hint !== null && hint !== false && hint !== '';
  const errorId = `${controlId}-error`;
  const hintId = `${controlId}-hint`;

  let control: ReactNode = children;
  if (isValid) {
    const existingDescribedBy = typeof childProps['aria-describedby'] === 'string' ? childProps['aria-describedby'] : undefined;
    const describedBy = [existingDescribedBy, hasError ? errorId : null, hasHint ? hintId : null]
      .filter(Boolean)
      .join(' ');
    const nextProps: Record<string, unknown> = {
      id: controlId,
      'aria-describedby': describedBy || undefined,
    };
    if (hasError) nextProps['aria-invalid'] = true;
    if (required) nextProps.required = true;
    control = cloneElement(child as ReactElement<Record<string, unknown>>, nextProps);
  }

  return (
    <div className={cn('ui-field', hasError && 'is-invalid', className)}>
      {label !== undefined && label !== null && label !== false ? (
        <label className="ui-field__label" htmlFor={controlId}>
          <span className="ui-field__label-text">{label}</span>
          {required ? (
            <>
              <span className="ui-field__required" aria-hidden="true">
                *
              </span>
              <span className="sr-only"> ({t('ui.required')})</span>
            </>
          ) : null}
          {optional && !required ? (
            <span className="ui-field__optional">{t('ui.optional')}</span>
          ) : null}
        </label>
      ) : null}
      {control}
      {hasError ? (
        <p className="ui-field__error" id={errorId} role="alert">
          <AlertCircle aria-hidden="true" />
          <span>{error}</span>
        </p>
      ) : null}
      {hasHint ? (
        <p className="ui-field__hint" id={hintId}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}
