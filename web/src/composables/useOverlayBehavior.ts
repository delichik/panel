import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { focusWithoutScroll } from '@/utils/focus';

export interface OverlayBehaviorOptions {
  open: boolean | (() => boolean);
  containerRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  lockScroll?: boolean;
  initialFocus?: string | (() => HTMLElement | null);
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

let bodyScrollLocks = 0;
let savedBodyOverflow = '';

function lockBodyScroll() {
  if (bodyScrollLocks === 0) savedBodyOverflow = document.body.style.overflow;
  bodyScrollLocks += 1;
  document.body.style.overflow = 'hidden';
}

function unlockBodyScroll() {
  bodyScrollLocks = Math.max(0, bodyScrollLocks - 1);
  if (bodyScrollLocks === 0) document.body.style.overflow = savedBodyOverflow;
}

interface OverlayEntry { token: symbol; container: () => HTMLElement | null }
const overlayStack: OverlayEntry[] = [];

function isVisible(element: HTMLElement) {
  if (element.hasAttribute('hidden')) return false;
  if (element.getAttribute('aria-hidden') === 'true') return false;
  if (element.closest('[inert]')) return false;
  const style = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
    ? window.getComputedStyle(element)
    : null;
  if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
  return true;
}

export function useOverlayBehavior({ open, containerRef, onClose, lockScroll = false, initialFocus }: OverlayBehaviorOptions) {
  const tokenRef = useRef(Symbol('panel-overlay'));
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const scrollLockedRef = useRef(false);
  const registeredRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const openValue = typeof open === 'function' ? open() : open;
  const optionsRef = useRef({ lockScroll, initialFocus });
  optionsRef.current = { lockScroll, initialFocus };

  const isTopmost = () => overlayStack[overlayStack.length - 1]?.token === tokenRef.current;

  const focusableElements = useCallback(() => {
    if (!containerRef.current) return [];
    return Array.from(containerRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isVisible);
  }, [containerRef]);

  const resolveInitialFocus = useCallback((): HTMLElement | null => {
    const { initialFocus: focusOption } = optionsRef.current;
    if (typeof focusOption === 'function') return focusOption();
    if (typeof focusOption === 'string') return containerRef.current?.querySelector<HTMLElement>(focusOption) ?? null;
    return focusableElements()[0] ?? containerRef.current;
  }, [containerRef, focusableElements]);

  const onDocumentKeydown = useCallback((event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !isTopmost()) return;
    const target = event.target as Node | null;
    if (target && overlayStack.some((entry) => entry.container()?.contains(target))) return;
    event.preventDefault();
    onCloseRef.current();
  }, []);

  useEffect(() => {
    const token = tokenRef.current;
    if (openValue) {
      restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (!registeredRef.current) {
        registeredRef.current = true;
        overlayStack.push({ token, container: () => containerRef.current });
        document.addEventListener('keydown', onDocumentKeydown);
      }
      if (optionsRef.current.lockScroll && !scrollLockedRef.current) {
        scrollLockedRef.current = true;
        lockBodyScroll();
      }
      const focusTimer = window.setTimeout(() => {
        focusWithoutScroll(resolveInitialFocus() ?? containerRef.current);
      }, 0);
      return () => {
        window.clearTimeout(focusTimer);
        const index = overlayStack.findIndex((entry) => entry.token === token);
        if (index >= 0) overlayStack.splice(index, 1);
        document.removeEventListener('keydown', onDocumentKeydown);
        registeredRef.current = false;
        if (scrollLockedRef.current) {
          scrollLockedRef.current = false;
          unlockBodyScroll();
        }
        const restore = restoreFocusRef.current?.isConnected ? restoreFocusRef.current : null;
        restoreFocusRef.current = null;
        window.setTimeout(() => focusWithoutScroll(restore), 0);
      };
    }
    return undefined;
  }, [openValue, containerRef, resolveInitialFocus, onDocumentKeydown]);

  const onKeydown = useCallback((event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onCloseRef.current();
      return;
    }
    if (event.key !== 'Tab') return;
    const elements = focusableElements();
    if (!elements.length) {
      event.preventDefault();
      focusWithoutScroll(containerRef.current);
      return;
    }
    const first = elements[0];
    const last = elements[elements.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === containerRef.current)) {
      event.preventDefault();
      focusWithoutScroll(last);
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      focusWithoutScroll(first);
    }
  }, [containerRef, focusableElements]);

  return { onKeydown };
}
