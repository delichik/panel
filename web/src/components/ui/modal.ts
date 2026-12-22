import { useCallback, useEffect, useRef, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject, type SyntheticEvent } from 'react';
import { focusWithoutScroll } from '@/utils/focus';

/**
 * Native `<dialog>.showModal()` plumbing shared by Dialog / ConfirmDialog /
 * Drawer. The browser top layer handles stacking and inertness, so there is
 * no z-index bookkeeping here: we only track open dialogs so teleported
 * popovers know which dialog (if any) to mount inside, and so background
 * scrolling is locked exactly once while any modal is open.
 */
const modalStack: HTMLDialogElement[] = [];
let scrollLocked = false;
let savedHtmlOverflow = '';
let savedBodyOverflow = '';

function lockBackgroundScroll() {
  if (scrollLocked || typeof document === 'undefined') return;
  const html = document.documentElement;
  const body = document.body;
  savedHtmlOverflow = html.style.overflow;
  savedBodyOverflow = body.style.overflow;
  html.style.overflow = 'hidden';
  body.style.overflow = 'hidden';
  scrollLocked = true;
}

function unlockBackgroundScroll() {
  if (!scrollLocked || typeof document === 'undefined') return;
  document.documentElement.style.overflow = savedHtmlOverflow;
  document.body.style.overflow = savedBodyOverflow;
  scrollLocked = false;
}

/** Open a dialog in the top layer (with a safe fallback for non-supporting test DOMs). */
export function showModalDialog(dialog: HTMLDialogElement): void {
  if (dialog.open) return;
  if (typeof dialog.showModal === 'function') {
    try {
      dialog.showModal();
      return;
    } catch {
      // e.g. jsdom without a showModal implementation — fall through to `open`.
    }
  }
  dialog.setAttribute('open', '');
}

/** Close a dialog previously opened via `showModalDialog`. */
export function closeModalDialog(dialog: HTMLDialogElement): void {
  if (dialog.getAttribute('open') === null) return;
  if (typeof dialog.close === 'function') {
    try {
      dialog.close();
      return;
    } catch {
      // fall through
    }
  }
  dialog.removeAttribute('open');
}

export function registerModal(dialog: HTMLDialogElement): void {
  if (modalStack.includes(dialog)) return;
  modalStack.push(dialog);
  lockBackgroundScroll();
}

export function unregisterModal(dialog: HTMLDialogElement): void {
  const index = modalStack.indexOf(dialog);
  if (index >= 0) modalStack.splice(index, 1);
  if (modalStack.length === 0) unlockBackgroundScroll();
}

/**
 * Where floating panels (Popover / Menu) should mount: inside the topmost open
 * dialog so they participate in the same top layer, otherwise `document.body`.
 */
export function getModalContainer(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const top = modalStack[modalStack.length - 1];
  if (top && top.isConnected) return top;
  return document.body;
}

/** Simple "topmost floating layer" stack so only the last Esc target reacts. */
const layerTokens: object[] = [];

export function pushLayer(token: object): void {
  if (!layerTokens.includes(token)) layerTokens.push(token);
}

export function removeLayer(token: object): void {
  const index = layerTokens.indexOf(token);
  if (index >= 0) layerTokens.splice(index, 1);
}

export function isTopLayer(token: object): boolean {
  return layerTokens[layerTokens.length - 1] === token;
}

export function hasOpenLayers(): boolean {
  return layerTokens.length > 0;
}

export interface UseModalDialogOptions {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** When false, Esc is ignored (e.g. while submitting). */
  dismissible?: boolean;
  /** When true, clicking the backdrop closes the dialog (default false, UI-SHELL-039). */
  closeOnBackdrop?: boolean;
  /** Element focused right after the dialog enters the top layer. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Return focus to the previously focused element when the dialog closes. */
  restoreFocus?: boolean;
}

export interface ModalDialogBindings {
  dialogRef: RefObject<HTMLDialogElement | null>;
  handleCancel: (event: SyntheticEvent<HTMLDialogElement>) => void;
  handlePointerDown: (event: ReactPointerEvent<HTMLDialogElement>) => void;
  handleClick: (event: ReactMouseEvent<HTMLDialogElement>) => void;
}

/**
 * Declarative wrapper around a native dialog element. While `open` is true the
 * dialog is shown with `showModal()`, focus is placed inside, and on close the
 * previous focus target is restored. Esc maps to `onCancel` → `onOpenChange(false)`.
 */
export function useModalDialog({
  open,
  onOpenChange,
  dismissible = true,
  closeOnBackdrop = false,
  initialFocusRef,
  restoreFocus = true,
}: UseModalDialogOptions): ModalDialogBindings {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const pointerDownOnBackdrop = useRef(false);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const dismissibleRef = useRef(dismissible);
  dismissibleRef.current = dismissible;
  const closeOnBackdropRef = useRef(closeOnBackdrop);
  closeOnBackdropRef.current = closeOnBackdrop;
  const initialFocusRefRef = useRef(initialFocusRef);
  initialFocusRefRef.current = initialFocusRef;

  useEffect(() => {
    if (!open) return undefined;
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
    showModalDialog(dialog);
    registerModal(dialog);
    const preferred = initialFocusRefRef.current?.current;
    if (preferred) focusWithoutScroll(preferred);
    return () => {
      unregisterModal(dialog);
      closeModalDialog(dialog);
      const opener = openerRef.current;
      openerRef.current = null;
      if (restoreFocus && opener && opener.isConnected) focusWithoutScroll(opener);
    };
  }, [open, restoreFocus]);

  const handleCancel = useCallback((event: SyntheticEvent<HTMLDialogElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (dismissibleRef.current) onOpenChangeRef.current(false);
  }, []);

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLDialogElement>) => {
    pointerDownOnBackdrop.current = event.target === event.currentTarget;
  }, []);

  const handleClick = useCallback((event: ReactMouseEvent<HTMLDialogElement>) => {
    const clickedBackdrop = event.target === event.currentTarget;
    const startedOnBackdrop = pointerDownOnBackdrop.current;
    pointerDownOnBackdrop.current = false;
    if (
      clickedBackdrop &&
      (startedOnBackdrop || event.detail === 0) &&
      dismissibleRef.current &&
      closeOnBackdropRef.current
    ) {
      onOpenChangeRef.current(false);
    }
  }, []);

  return { dialogRef, handleCancel, handlePointerDown, handleClick };
}
