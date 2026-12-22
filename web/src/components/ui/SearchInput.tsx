import { useRef, type ComponentPropsWithRef } from 'react';
import { Search, X } from '@/icons';
import { useI18n } from '@/i18n';
import { cn } from '@/utils/cn';

export interface SearchInputProps
  extends Omit<ComponentPropsWithRef<'input'>, 'value' | 'onChange' | 'type' | 'placeholder' | 'className'> {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  onEnter?: () => void;
  className?: string;
}

/**
 * Search field with a leading glyph and a clear button. Enter calls `onEnter`
 * (for explicit search); Escape clears the value when non-empty.
 */
export function SearchInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
  onEnter,
  className,
  onKeyDown,
  disabled,
  ...rest
}: SearchInputProps) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const resolvedPlaceholder = placeholder ?? t('ui.searchPlaceholder');
  return (
    <div className={cn('ui-search', disabled && 'is-disabled', value && 'has-value', className)}>
      <Search className="ui-search__icon" aria-hidden="true" />
      <input
        {...rest}
        ref={inputRef}
        type="search"
        className="ui-search__control"
        value={value}
        placeholder={resolvedPlaceholder}
        aria-label={ariaLabel ?? resolvedPlaceholder}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.defaultPrevented) return;
          if (event.key === 'Enter') {
            event.preventDefault();
            onEnter?.();
          } else if (event.key === 'Escape' && value) {
            event.preventDefault();
            onChange('');
          }
        }}
      />
      {value && !disabled ? (
        <button
          type="button"
          className="ui-search__clear"
          disabled={disabled}
          aria-label={t('ui.clearSearch')}
          title={t('ui.clearSearch')}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            onChange('');
            inputRef.current?.focus();
          }}
        >
          <X aria-hidden="true" />
        </button>
      ) : !disabled ? (
        <kbd className="ui-search__kbd" aria-hidden="true">
          /
        </kbd>
      ) : null}
    </div>
  );
}
