import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '@/utils/cn';

export interface SegmentedControlOption {
  value: string;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface SegmentedControlProps {
  value: string;
  onChange: (value: string) => void;
  options: SegmentedControlOption[];
  ariaLabel: string;
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * Compact single-choice switcher. Buttons keep `aria-pressed`, the selected
 * option is the only tab stop and Arrow/Home/End move the selection.
 */
export function SegmentedControl({
  value,
  onChange,
  options,
  ariaLabel,
  size = 'md',
  className,
}: SegmentedControlProps) {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const enabledIndexes = options.map((option, index) => (option.disabled ? -1 : index)).filter((index) => index >= 0);
  const selectedIndex = options.findIndex((option) => option.value === value && !option.disabled);
  const tabbableIndex = selectedIndex >= 0 ? selectedIndex : (enabledIndexes[0] ?? -1);

  function move(fromIndex: number, direction: 1 | -1 | 'first' | 'last') {
    if (enabledIndexes.length === 0) return;
    let nextIndex: number;
    if (direction === 'first') nextIndex = enabledIndexes[0];
    else if (direction === 'last') nextIndex = enabledIndexes[enabledIndexes.length - 1];
    else {
      const position = enabledIndexes.indexOf(fromIndex);
      const base = position >= 0 ? position : 0;
      nextIndex = enabledIndexes[(base + direction + enabledIndexes.length) % enabledIndexes.length];
    }
    const next = options[nextIndex];
    if (!next) return;
    onChange(next.value);
    buttonRefs.current[nextIndex]?.focus({ preventScroll: true });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (options[index]?.disabled) return;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        event.preventDefault();
        move(index, 1);
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        event.preventDefault();
        move(index, -1);
        break;
      case 'Home':
        event.preventDefault();
        move(index, 'first');
        break;
      case 'End':
        event.preventDefault();
        move(index, 'last');
        break;
      default:
        break;
    }
  }

  return (
    <div
      className={cn('ui-segmented', `ui-segmented--${size}`, className)}
      role="group"
      aria-label={ariaLabel}
    >
      {options.map((option, index) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            ref={(node) => {
              buttonRefs.current[index] = node;
            }}
            type="button"
            className={cn('ui-segmented__item', selected && 'is-selected')}
            aria-pressed={selected}
            tabIndex={index === tabbableIndex ? 0 : -1}
            disabled={option.disabled}
            onClick={() => {
              if (!selected) onChange(option.value);
            }}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {option.icon ? (
              <span className="ui-segmented__icon" aria-hidden="true">
                {option.icon}
              </span>
            ) : null}
            <span className="ui-segmented__label">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
