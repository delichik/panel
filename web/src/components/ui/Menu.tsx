import {
  Fragment,
  cloneElement,
  isValidElement,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useI18n } from '@/i18n';
import { focusWithoutScroll } from '@/utils/focus';
import { cn } from '@/utils/cn';
import { Popover } from './Popover';

export interface MenuItem {
  label: ReactNode;
  icon?: ReactNode;
  onSelect?: () => void;
  href?: string;
  danger?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
}

export interface MenuProps {
  trigger: ReactElement;
  items: MenuItem[];
  align?: 'start' | 'end';
  ariaLabel?: string;
  className?: string;
}

function getMenuItems(panel: HTMLElement | null): HTMLElement[] {
  if (!panel) return [];
  return Array.from(panel.querySelectorAll<HTMLElement>('[role="menuitem"]')).filter(
    (item) =>
      !item.hasAttribute('disabled') &&
      item.getAttribute('aria-disabled') !== 'true' &&
      !item.closest('[hidden]'),
  );
}

type TriggerProps = Record<string, unknown> & {
  onKeyDown?: (event: ReactKeyboardEvent<HTMLElement>) => void;
};

/**
 * Dropdown action menu with an internal open state. Items are roving
 * `menuitem`s: ArrowUp/ArrowDown/Home/End move focus, Enter/Space activates,
 * Esc closes and returns focus to the trigger, outside clicks close, and Tab
 * closes the menu and returns focus to the trigger. `href` items render real
 * anchors; `onSelect` runs before closing.
 */
export function Menu({ trigger, items, align = 'start', ariaLabel, className }: MenuProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const pendingFocusRef = useRef<'first' | 'last' | null>(null);

  // Move focus to the first enabled item (or the last one when opened with ArrowUp).
  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (!panel) return;
    const menuItems = getMenuItems(panel);
    const direction = pendingFocusRef.current ?? 'first';
    pendingFocusRef.current = null;
    const target = direction === 'last' ? menuItems[menuItems.length - 1] : menuItems[0];
    if (target) focusWithoutScroll(target);
  }, [open]);

  let decoratedTrigger: ReactElement = trigger;
  if (isValidElement(trigger)) {
    const originalProps = (trigger.props ?? {}) as TriggerProps;
    decoratedTrigger = cloneElement(trigger as ReactElement<TriggerProps>, {
      onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
        originalProps.onKeyDown?.(event);
        if (event.defaultPrevented) return;
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        const direction = event.key === 'ArrowDown' ? 'first' : 'last';
        if (open) {
          const menuItems = getMenuItems(panelRef.current);
          const target = direction === 'last' ? menuItems[menuItems.length - 1] : menuItems[0];
          if (target) focusWithoutScroll(target);
        } else {
          pendingFocusRef.current = direction;
          setOpen(true);
        }
      },
    } as Partial<TriggerProps>);
  }

  function handleListKeyDown(event: ReactKeyboardEvent<HTMLDivElement>, close: () => void) {
    const menuItems = getMenuItems(panelRef.current);
    if (menuItems.length === 0) return;
    const activeIndex = menuItems.indexOf(document.activeElement as HTMLElement);
    let nextIndex: number | null = null;
    switch (event.key) {
      case 'ArrowDown':
        nextIndex = activeIndex < 0 ? 0 : (activeIndex + 1) % menuItems.length;
        break;
      case 'ArrowUp':
        nextIndex = activeIndex < 0 ? menuItems.length - 1 : (activeIndex - 1 + menuItems.length) % menuItems.length;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = menuItems.length - 1;
        break;
      case 'Tab':
        // Close the menu and park focus back on the trigger; the next Tab continues from there.
        event.preventDefault();
        close();
        return;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    focusWithoutScroll(menuItems[nextIndex]);
  }

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger={decoratedTrigger}
      align={align}
      ariaLabel={ariaLabel ?? t('ui.moreActions')}
      className={cn('ui-menu', className)}
      panelRole="menu"
      hasPopup="menu"
      panelRef={panelRef}
    >
      {(close) => (
        <div className="ui-menu__list" role="presentation" onKeyDown={(event) => handleListKeyDown(event, close)}>
          {items.map((item, index) => (
            <Fragment key={index}>
              {item.separatorBefore ? <div role="separator" className="ui-menu__separator" /> : null}
              {item.href ? (
                <a
                  role="menuitem"
                  href={item.href}
                  tabIndex={-1}
                  aria-disabled={item.disabled || undefined}
                  className={cn(
                    'ui-menu__item',
                    item.danger && 'ui-menu__item--danger',
                    item.disabled && 'is-disabled',
                  )}
                  onClick={(event) => {
                    if (item.disabled) {
                      event.preventDefault();
                      return;
                    }
                    item.onSelect?.();
                    close();
                  }}
                >
                  {item.icon ? (
                    <span className="ui-menu__icon" aria-hidden="true">
                      {item.icon}
                    </span>
                  ) : null}
                  <span className="ui-menu__label">{item.label}</span>
                </a>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  disabled={item.disabled}
                  aria-disabled={item.disabled || undefined}
                  className={cn('ui-menu__item', item.danger && 'ui-menu__item--danger')}
                  onClick={() => {
                    if (item.disabled) return;
                    item.onSelect?.();
                    close();
                  }}
                >
                  {item.icon ? (
                    <span className="ui-menu__icon" aria-hidden="true">
                      {item.icon}
                    </span>
                  ) : null}
                  <span className="ui-menu__label">{item.label}</span>
                </button>
              )}
            </Fragment>
          ))}
        </div>
      )}
    </Popover>
  );
}

export default Menu;
