import { useRef, useState, type ReactNode } from 'react';
import { useI18n } from '@/i18n';
import { Button } from './Button';
import { Dialog } from './Dialog';

export type ConfirmDialogTone = 'primary' | 'danger';

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  /** `danger` for destructive actions: solid danger confirm, initial focus on Cancel. */
  tone?: ConfirmDialogTone;
  loading?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void | Promise<void>;
  children?: ReactNode;
}

/**
 * Confirmation modal for destructive or irreversible actions. Built on
 * `Dialog`, so it inherits native top-layer focus containment, Esc handling and
 * focus return. While loading, the dialog cannot be dismissed and the Cancel
 * button is disabled.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  tone = 'danger',
  loading = false,
  confirmDisabled = false,
  onConfirm,
  children,
}: ConfirmDialogProps) {
  const { t } = useI18n();
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const [pending, setPending] = useState(false);
  const busy = loading || pending;

  async function handleConfirm() {
    if (busy || confirmDisabled) return;
    try {
      const result = onConfirm();
      if (result && typeof (result as Promise<void>).then === 'function') {
        setPending(true);
        try {
          await result;
        } catch {
          // The caller is responsible for reporting the failure (error dialog / toast);
          // keep the confirmation open so the user can retry or cancel.
        } finally {
          setPending(false);
        }
      }
    } catch {
      // Synchronous failure: the caller reports it; leave the dialog open.
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      size="sm"
      className="ui-confirm-dialog"
      hideCloseButton
      dismissible={!busy}
      closeOnBackdrop={!busy}
      initialFocusRef={tone === 'danger' ? cancelRef : confirmRef}
      footer={
        <div className="ui-confirm-dialog__actions">
          <Button
            ref={cancelRef}
            variant="secondary"
            disabled={busy}
            onClick={() => {
              if (!busy) onOpenChange(false);
            }}
          >
            {cancelLabel}
          </Button>
          <Button
            ref={confirmRef}
            variant={tone === 'danger' ? 'danger' : 'primary'}
            loading={busy}
            disabled={busy || confirmDisabled}
            aria-busy={busy || undefined}
            onClick={handleConfirm}
          >
            {confirmLabel}
          </Button>
        </div>
      }
    >
      {children ? (
        <div className="ui-confirm-dialog__content">{children}</div>
      ) : (
        <span className="sr-only">{t('ui.focusRegion')}</span>
      )}
    </Dialog>
  );
}

export default ConfirmDialog;
