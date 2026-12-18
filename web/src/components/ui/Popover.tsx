import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '@/i18n';
import { focusWithoutScroll } from '@/utils/focus';
import { cn } from '@/utils/cn';
import { getFocusableElements, useAnchoredLayer, type PopoverAlign, type PopoverSide } from './anchored';

export type { PopoverAlign, PopoverSide };

export interface PopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Element the panel is anchored to. Receives aria-expanded / aria-haspopup / aria-controls. */
  trigger: ReactElement;
  children: ReactNode | ((close: () => void) => ReactNode);
  align?: PopoverAlign;
  side?: PopoverSide;
  ariaLabel?: string;
  className?: string;
  /** Optional id for the panel; generated when omitted. */
  id?: string;
  /** Internal escape hatch (used by Menu) so a parent can inspect the panel element. */
  panelRef?: RefObject<HTMLDivElement | null>;
  /** ARIA popup kind announced on the trigger (default `dialog`; Menu uses `menu`). */
  hasPopup?: 'dialog' | 'menu';
  /** ARIA role of the floating panel itself (default `dialog`; Menu uses `menu`). */
  panelRole?: 'dialog' | 'menu';
}

type TriggerProps = Record<string, unknown> & {
  onClick?: (event: ReactMouseEvent<HTMLElement>) => void;
  ref?: unknown;
};

function assignRef(ref: unknown, node: HTMLElement | null) {
  if (typeof ref === 'function') {
    (ref as (value: HTMLElement | null) => void)(node);
  } else if (ref && typeof ref === 'object' && 'current' in (ref as object)) {
    try {
      (ref as { current: HTMLElement | null }).current = node;
    } catch {
      // Ignore read-only refs.
    }
  }
}

/**
 * Controlled anchored floating panel. Portals into the topmost open dialog
 * (so it stays in the top layer) or the body; closes on outside pointer press
 * and Esc; flips/clamps inside the viewport and scrolls internally when tall.
 * Esc restores focus to the trigger; the `close()` passed to a render-prop
 * child also restores focus.
 */
export function Popover({
  open,
  onOpenChange,
  trigger,
  children,
  align = 'start',
  side = 'bottom',
  ariaLabel,
  className,
  id,
  panelRef: externalPanelRef,
  hasPopup = 'dialog',
  panelRole = 'dialog',
}: PopoverProps) {
  const { t } = useI18n();
  const reactId = useId();
  const panelId = id ?? `${reactId}-popover`;
  const triggerRef = useRef<HTMLElement | null>(null);
  const internalPanelRef = useRef<HTMLDivElement | null>(null);
  const panelRef = externalPanelRef ?? internalPanelRef;
  const { container, position, close } = useAnchoredLayer({
    open,
    onOpenChange,
    triggerRef,
    panelRef,
    align,
    side,
  });

  // Move focus into the panel when it opens (first focusable, or the panel
  // itself when it has no focusable content). If a child already claimed focus
  // (e.g. an autoFocus input or the Menu's active item), leave it alone.
  useEffect(() => {
    if (!open || !container) return;
    const panel = panelRef.current;
    if (!panel) return;
    if (panel.contains(document.activeElement)) return;
    const first = getFocusableElements(panel)[0];
    focusWithoutScroll(first ?? panel);
  }, [open, container, panelRef]);

  let triggerElement: ReactNode = trigger;
  if (isValidElement(trigger)) {
    const originalProps = (trigger.props ?? {}) as TriggerProps;
    const originalRef = (trigger as unknown as { ref?: unknown }).ref ?? originalProps.ref;
    triggerElement = cloneElement(trigger as ReactElement<TriggerProps>, {
      ref: (node: HTMLElement | null) => {
        triggerRef.current = node;
        assignRef(originalRef, node);
      },
      onClick: (event: ReactMouseEvent<HTMLElement>) => {
        originalProps.onClick?.(event);
        if (event.defaultPrevented) return;
        onOpenChange(!open);
      },
      'aria-expanded': open,
      'aria-haspopup': hasPopup,
      'aria-controls': open ? panelId : undefined,
    } as Partial<TriggerProps>);
  }

  const content = typeof children === 'function' ? children(close) : children;

  return (
    <>
      {triggerElement}
      {open && container
        ? createPortal(
            <div
              ref={panelRef}
              id={panelId}
              role={panelRole}
              aria-label={ariaLabel ?? (panelRole === 'menu' ? t('ui.moreActions') : t('ui.popover'))}
              tabIndex={-1}
              className={cn('ui-popover', className)}
              style={{
                top: position?.top ?? 0,
                left: position?.left ?? 0,
                visibility: position ? 'visible' : 'hidden',
              }}
            >
              {content}
            </div>,
            container,
          )
        : null}
    </>
  );
}

export default Popover;
