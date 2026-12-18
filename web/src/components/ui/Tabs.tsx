import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { focusWithoutScroll } from '@/utils/focus';
import { cn } from '@/utils/cn';

export interface TabItem {
  value: string;
  label: ReactNode;
  icon?: ReactNode;
  badge?: ReactNode;
  disabled?: boolean;
}

export interface TabsProps {
  tabs: TabItem[];
  value: string;
  onChange: (value: string) => void;
  ariaLabel?: string;
  variant?: 'line' | 'pill';
  className?: string;
  /** Id prefix for tab buttons; defaults to `ui-tab` so ids are `ui-tab-${value}`. */
  idPrefix?: string;
}

/**
 * Tab bar only. Roving tab index: only the selected tab is in the tab order;
 * Arrow keys (cyclic), Home and End move focus and selection. Disabled tabs
 * are skipped. The panel should use `aria-labelledby={`${idPrefix}-${value}`}`.
 */
export function Tabs({
  tabs,
  value,
  onChange,
  ariaLabel,
  variant = 'line',
  className,
  idPrefix = 'ui-tab',
}: TabsProps) {
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const listRef = useRef<HTMLDivElement | null>(null);
  const enabledTabs = tabs.filter((tab) => !tab.disabled);
  const selectedEnabled = enabledTabs.some((tab) => tab.value === value);
  const fallbackValue = enabledTabs[0]?.value;
  const activeValue = selectedEnabled ? value : fallbackValue;

  // Sliding indicator: measure the active tab (relative to the scrolling
  // tablist) and hand the offsets to CSS. The transition lives in ui.css so it
  // is disabled automatically under prefers-reduced-motion.
  const [indicator, setIndicator] = useState<{ left: number; top: number; width: number; ready: boolean }>({
    left: 0,
    top: 0,
    width: 0,
    ready: false,
  });

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || activeValue === undefined) return;

    let frame = 0;
    let disposed = false;

    const measure = () => {
      if (disposed) return;
      const button = buttonRefs.current[activeValue];
      if (!button) return;
      const left = button.offsetLeft;
      const top = button.offsetTop + button.offsetHeight - 2;
      const width = button.offsetWidth;
      setIndicator((previous) => {
        if (previous.ready && previous.left === left && previous.top === top && previous.width === width) return previous;
        return { left, top, width, ready: true };
      });
    };

    const schedule = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };

    measure();

    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure);
      observer.observe(list);
      Object.values(buttonRefs.current).forEach((button) => {
        if (button) observer?.observe(button);
      });
    }
    window.addEventListener('resize', measure);
    // Web fonts can change label widths after first paint.
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(schedule).catch(() => undefined);
    }

    return () => {
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [activeValue, tabs, variant]);

  const indicatorStyle = {
    '--ui-tab-left': `${indicator.left}px`,
    '--ui-tab-top': `${indicator.top}px`,
    '--ui-tab-width': `${indicator.width}px`,
    '--ui-tab-ready': indicator.ready ? '1' : '0',
  } as CSSProperties;

  function tabId(tabValue: string) {
    return `${idPrefix}-${tabValue}`;
  }

  function select(tab: TabItem) {
    if (tab.disabled) return;
    onChange(tab.value);
    focusWithoutScroll(buttonRefs.current[tab.value]);
  }

  function selectRelative(currentValue: string, delta: 1 | -1 | 'first' | 'last') {
    if (!enabledTabs.length) return;
    let next: TabItem | undefined;
    if (delta === 'first') next = enabledTabs[0];
    else if (delta === 'last') next = enabledTabs[enabledTabs.length - 1];
    else {
      const index = enabledTabs.findIndex((tab) => tab.value === currentValue);
      const nextIndex = (index + delta + enabledTabs.length) % enabledTabs.length;
      next = enabledTabs[nextIndex];
    }
    if (next) select(next);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, tab: TabItem) {
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        event.preventDefault();
        selectRelative(tab.value, 1);
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        event.preventDefault();
        selectRelative(tab.value, -1);
        break;
      case 'Home':
        event.preventDefault();
        selectRelative(tab.value, 'first');
        break;
      case 'End':
        event.preventDefault();
        selectRelative(tab.value, 'last');
        break;
      default:
        break;
    }
  }

  return (
    <div
      ref={listRef}
      className={cn('ui-tabs', `ui-tabs--${variant}`, className)}
      style={indicatorStyle}
      role="tablist"
      aria-label={ariaLabel}
      aria-orientation="horizontal"
    >
      {tabs.map((tab) => {
        const selected = tab.value === value;
        const tabbable = selected ? true : !selectedEnabled && tab.value === fallbackValue;
        return (
          <button
            key={tab.value}
            ref={(node) => {
              buttonRefs.current[tab.value] = node;
            }}
            type="button"
            role="tab"
            id={tabId(tab.value)}
            className={cn('ui-tabs__tab', selected && 'is-selected')}
            aria-selected={selected}
            tabIndex={tabbable ? 0 : -1}
            disabled={tab.disabled}
            onClick={() => {
              if (!selected) onChange(tab.value);
            }}
            onKeyDown={(event) => handleKeyDown(event, tab)}
          >
            {tab.icon ? (
              <span className="ui-tabs__icon" aria-hidden="true">
                {tab.icon}
              </span>
            ) : null}
            <span className="ui-tabs__label">{tab.label}</span>
            {tab.badge !== undefined && tab.badge !== null ? (
              <span className="ui-tabs__badge">{tab.badge}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
