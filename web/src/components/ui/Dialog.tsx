import { useId, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { X } from '@/icons';
import { useI18n } from '@/i18n';
import { cn } from '@/utils/cn';
import { IconButton } from './Button';
import { useModalDialog } from './modal';

export type DialogSize = 'sm' | 'md' | 'lg' | 'xl';
export type DialogVariant = 'default' | 'page';

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: ReactNode;
  description?: ReactNode;
  /**
   * sm = 400px, md = 548px, lg = 1024px, xl = 超大详情浮窗 (1280×920 max,
   * filling the viewport minus 32px; body scrolls inside the fixed-height
   * panel). Use `xl` for read-only detail views (server / event / log /
   * container file preview) so every detail surface shares one large shape.
   * Forms and confirmations keep `md`/`lg`/`sm`.
   */
  size?: DialogSize;
  /** Visual framing preset. `page` renders the server-detail style floating card page. */
  variant?: DialogVariant;
  /** Action controls rendered inside the header before the close button. */
  headerActions?: ReactNode;
  /** Remove default body padding and turn the body into a flex container for split/pinned layouts. */
  bodyFlush?: boolean;
  footer?: ReactNode;
  closeLabel?: string;
  /**
   * Whether clicking the backdrop closes the dialog. Defaults to `false` per
   * UI-SHELL-039 (a backdrop click keeps ordinary dialogs open); Esc and the
   * close button still close. Pass `true` only for special confirm-style flows.
   */
  closeOnBackdrop?: boolean;
  children: ReactNode;
  className?: string;
  /** Optional extra class on the inner panel. */
  panelClassName?: string;
  /** Hide the header close button (e.g. custom footer actions only). */
  hideCloseButton?: boolean;
  /** When false, Esc is ignored too (e.g. while a submit is in flight). */
  dismissible?: boolean;
  /** Optional element to focus right after the dialog opens (defaults to the panel). */
  initialFocusRef?: RefObject<HTMLElement | null>;
}

/**
 * Modal dialog built on native `<dialog>.showModal()`: top-layer stacking,
 * inert background, focus containment and Esc handling come from the browser.
 * Focus returns to the opener when the dialog closes; long bodies scroll inside
 * the panel and never grow the page.
 *
 * The `<dialog>` is portaled to `document.body` so a dialog opened from inside
 * another dialog or drawer (e.g. the container log viewer inside the server
 * detail dialog, or a confirm dialog inside a form dialog) is not styled by
 * the ancestor's scoped CSS selectors such as
 * `.srv-detail-dialog .ui-dialog__body`. It keeps the shared dialog chrome;
 * top-layer stacking and nested popovers (modal.ts) are unaffected.
 */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  size,
  variant = 'default',
  headerActions,
  bodyFlush = false,
  footer,
  closeLabel,
  closeOnBackdrop = false,
  children,
  className,
  panelClassName,
  hideCloseButton = false,
  dismissible = true,
  initialFocusRef,
}: DialogProps) {
  const { t } = useI18n();
  const titleId = useId();
  const descriptionId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const { dialogRef, handleCancel, handlePointerDown, handleClick } = useModalDialog({
    open,
    onOpenChange,
    dismissible,
    closeOnBackdrop,
    initialFocusRef: initialFocusRef ?? panelRef,
  });
  const resolvedSize = size ?? (variant === 'page' ? 'xl' : 'md');
  const resolvedCloseLabel = closeLabel ?? t('ui.closeDialog');
  const hasHeader = Boolean(title) || Boolean(description) || Boolean(headerActions) || !hideCloseButton;

  return createPortal(
    <dialog
      ref={dialogRef}
      className={cn('ui-dialog', `ui-dialog--${resolvedSize}`, variant === 'page' && 'ui-dialog--page', className)}
      aria-modal={open ? 'true' : undefined}
      aria-labelledby={title ? titleId : undefined}
      aria-describedby={description ? descriptionId : undefined}
      aria-label={title ? undefined : t('ui.focusRegion')}
      onCancel={handleCancel}
      onPointerDown={handlePointerDown}
      onClick={handleClick}
    >
      <div ref={panelRef} tabIndex={-1} className={cn('ui-dialog__panel', panelClassName)}>
        {hasHeader ? (
          <header className={cn('ui-dialog__header', !title && !description && !headerActions && 'ui-dialog__header--bare')}>
            {title || description ? (
              <div className="ui-dialog__heading">
                {title ? (
                  <h2 id={titleId} className="ui-dialog__title">
                    {title}
                  </h2>
                ) : null}
                {description ? (
                  <p id={descriptionId} className="ui-dialog__description">
                    {description}
                  </p>
                ) : null}
              </div>
            ) : (
              <span className="ui-dialog__heading-spacer" />
            )}
            {headerActions ? <div className="ui-dialog__header-actions">{headerActions}</div> : null}
            {!hideCloseButton ? (
              <IconButton
                className="ui-dialog__close"
                label={resolvedCloseLabel}
                icon={<X aria-hidden="true" />}
                size="sm"
                variant="ghost"
                disabled={!dismissible}
                onClick={() => {
                  if (dismissible) onOpenChange(false);
                }}
              />
            ) : null}
          </header>
        ) : null}
        <div className={cn('ui-dialog__body', bodyFlush && 'ui-dialog__body--flush')}>{children}</div>
        {footer ? <footer className="ui-dialog__footer">{footer}</footer> : null}
      </div>
    </dialog>,
    document.body,
  );
}

export default Dialog;
