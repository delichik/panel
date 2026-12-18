import { useId, useRef, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { X } from '@/icons';
import { useI18n } from '@/i18n';
import { cn } from '@/utils/cn';
import { IconButton } from './Button';
import { useModalDialog } from './modal';

export type DrawerSide = 'right' | 'left';

export interface DrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  /** Panel width in px on desktop (default 440); capped to the viewport on narrow screens. */
  width?: number;
  /** Which edge the sheet docks to (default 'right'). */
  side?: DrawerSide;
  closeLabel?: string;
  /** Backdrop click closes only when explicitly enabled (default false, UI-SHELL-039). */
  closeOnBackdrop?: boolean;
  children: ReactNode;
  className?: string;
  panelClassName?: string;
  hideCloseButton?: boolean;
  /** When false, Esc and the close button are ignored (e.g. while submitting). */
  dismissible?: boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
}

/**
 * Full-height side sheet built on the same native `<dialog>.showModal()` layer
 * as Dialog, so nested dialogs/drawers stack in the top layer without z-index
 * hacks and focus returns to the opener on close. Header and footer stay fixed
 * while the body scrolls internally.
 */
export function Drawer({
  open,
  onOpenChange,
  title,
  description,
  footer,
  width = 440,
  side = 'right',
  closeLabel,
  closeOnBackdrop = false,
  children,
  className,
  panelClassName,
  hideCloseButton = false,
  dismissible = true,
  initialFocusRef,
}: DrawerProps) {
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
  const resolvedCloseLabel = closeLabel ?? t('ui.closeDrawer');
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 440;
  const style = { '--ui-drawer-width': `${safeWidth}px` } as CSSProperties;

  return (
    <dialog
      ref={dialogRef}
      className={cn('ui-drawer', `ui-drawer--${side}`, className)}
      style={style}
      data-side={side}
      aria-modal={open ? 'true' : undefined}
      aria-labelledby={title ? titleId : undefined}
      aria-describedby={description ? descriptionId : undefined}
      aria-label={title ? undefined : t('ui.focusRegion')}
      onCancel={handleCancel}
      onPointerDown={handlePointerDown}
      onClick={handleClick}
    >
      <div ref={panelRef} tabIndex={-1} className={cn('ui-drawer__panel', panelClassName)}>
        <header className="ui-drawer__header">
          {title || description ? (
            <div className="ui-drawer__heading">
              {title ? (
                <h2 id={titleId} className="ui-drawer__title">
                  {title}
                </h2>
              ) : null}
              {description ? (
                <p id={descriptionId} className="ui-drawer__description">
                  {description}
                </p>
              ) : null}
            </div>
          ) : (
            <span className="ui-drawer__heading-spacer" />
          )}
          {!hideCloseButton ? (
            <IconButton
              className="ui-drawer__close"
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
        <div className="ui-drawer__body">{children}</div>
        {footer ? <footer className="ui-drawer__footer">{footer}</footer> : null}
      </div>
    </dialog>
  );
}

export default Drawer;
