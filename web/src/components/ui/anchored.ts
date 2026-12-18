import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { focusWithoutScroll } from '@/utils/focus';
import { getModalContainer, isTopLayer, pushLayer, removeLayer } from './modal';

export type PopoverAlign = 'start' | 'end';
export type PopoverSide = 'bottom' | 'top';

export interface AnchoredPosition {
  top: number;
  left: number;
}

export const ANCHOR_GAP = 6;
export const VIEWPORT_PADDING = 8;

/** Standard tabbable-element selector used for initial focus inside floating panels. */
export const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/** Visible, enabled tabbable elements inside `root`, in DOM order. */
export function getFocusableElements(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((element) => {
    if (element.hasAttribute('disabled') || element.getAttribute('aria-hidden') === 'true') return false;
    if (element.closest('[hidden], [aria-hidden="true"]')) return false;
    return true;
  });
}

/**
 * Compute fixed-position coordinates for a floating panel anchored to a
 * trigger. Flips to the opposite side when the preferred side lacks room and
 * clamps horizontally inside the viewport; the panel scrolls internally if it
 * is taller than the viewport.
 */
export function computeAnchoredPosition(
  trigger: HTMLElement,
  panel: HTMLElement,
  align: PopoverAlign = 'start',
  side: PopoverSide = 'bottom',
): AnchoredPosition {
  const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 1024;
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 768;
  const triggerRect = trigger.getBoundingClientRect();
  const panelWidth = panel.offsetWidth;
  const panelHeight = panel.offsetHeight;

  let resolvedSide: PopoverSide = side;
  const spaceBelow = viewportHeight - triggerRect.bottom - ANCHOR_GAP;
  const spaceAbove = triggerRect.top - ANCHOR_GAP;
  if (side === 'bottom' && panelHeight > spaceBelow && spaceAbove > spaceBelow) resolvedSide = 'top';
  else if (side === 'top' && panelHeight > spaceAbove && spaceBelow > spaceAbove) resolvedSide = 'bottom';

  const rawTop =
    resolvedSide === 'bottom'
      ? triggerRect.bottom + ANCHOR_GAP
      : triggerRect.top - ANCHOR_GAP - panelHeight;
  const maxTop = Math.max(VIEWPORT_PADDING, viewportHeight - VIEWPORT_PADDING - panelHeight);
  const top = Math.min(Math.max(rawTop, VIEWPORT_PADDING), maxTop);

  const rawLeft = align === 'end' ? triggerRect.right - panelWidth : triggerRect.left;
  const maxLeft = Math.max(VIEWPORT_PADDING, viewportWidth - VIEWPORT_PADDING - panelWidth);
  const left = Math.min(Math.max(rawLeft, VIEWPORT_PADDING), maxLeft);

  return { top: Math.round(top), left: Math.round(left) };
}

export interface UseAnchoredLayerOptions {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  triggerRef: RefObject<HTMLElement | null>;
  panelRef: RefObject<HTMLElement | null>;
  align?: PopoverAlign;
  side?: PopoverSide;
  /** Return focus to the trigger when Esc closes the layer (default true). */
  restoreFocusOnEscape?: boolean;
}

export interface AnchoredLayer {
  /** Where the panel should portal to: topmost open dialog, else body. */
  container: HTMLElement | null;
  position: AnchoredPosition | null;
  close: (options?: { restoreFocus?: boolean }) => void;
}

/**
 * Positioning + dismissal for anchored floating panels. Only the topmost layer
 * reacts to Esc (so a popover inside a dialog closes before the dialog does);
 * an outside pointer press closes the layer without stealing focus from the
 * clicked target. Closing through `close()` restores focus to the trigger.
 */
export function useAnchoredLayer({
  open,
  onOpenChange,
  triggerRef,
  panelRef,
  align = 'start',
  side = 'bottom',
  restoreFocusOnEscape = true,
}: UseAnchoredLayerOptions): AnchoredLayer {
  const [position, setPosition] = useState<AnchoredPosition | null>(null);
  const tokenRef = useRef<object>({});
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const alignRef = useRef(align);
  alignRef.current = align;
  const sideRef = useRef(side);
  sideRef.current = side;
  const restoreOnEscapeRef = useRef(restoreFocusOnEscape);
  restoreOnEscapeRef.current = restoreFocusOnEscape;

  // Read during render so the panel mounts in the right container on the same
  // pass in which `open` flips to true.
  const container = open ? getModalContainer() : null;

  useLayoutEffect(() => {
    if (!open || !container) {
      setPosition(null);
      return undefined;
    }
    const update = () => {
      const trigger = triggerRef.current;
      const panel = panelRef.current;
      if (!trigger || !panel) return;
      const next = computeAnchoredPosition(trigger, panel, alignRef.current, sideRef.current);
      setPosition((previous) =>
        previous && previous.top === next.top && previous.left === next.left ? previous : next,
      );
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(update);
      if (triggerRef.current) observer.observe(triggerRef.current);
      if (panelRef.current) observer.observe(panelRef.current);
    }
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      observer?.disconnect();
    };
  }, [open, container, triggerRef, panelRef]);

  useEffect(() => {
    if (!open) return undefined;
    const token = tokenRef.current;
    pushLayer(token);

    const handleOutsidePointer = (event: Event) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      onOpenChangeRef.current(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !isTopLayer(token)) return;
      event.preventDefault();
      event.stopPropagation();
      onOpenChangeRef.current(false);
      if (restoreOnEscapeRef.current) focusWithoutScroll(triggerRef.current ?? undefined);
    };

    document.addEventListener('pointerdown', handleOutsidePointer, true);
    document.addEventListener('mousedown', handleOutsidePointer, true);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      removeLayer(token);
      document.removeEventListener('pointerdown', handleOutsidePointer, true);
      document.removeEventListener('mousedown', handleOutsidePointer, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open, triggerRef, panelRef]);

  const close = useCallback(
    (options?: { restoreFocus?: boolean }) => {
      onOpenChangeRef.current(false);
      if (options?.restoreFocus !== false) focusWithoutScroll(triggerRef.current ?? undefined);
    },
    [triggerRef],
  );

  return { container, position, close };
}
