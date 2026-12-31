import { useEffect, useRef, useState } from 'react';
import { Trash2 } from '@/icons';
import { Button, Checkbox, Dialog } from '@/components/ui';
import { useI18n } from '@/i18n';

export interface ClearRuntimeDataDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A cleanup run is already in progress (or its status is forcing confirm off). */
  running: boolean;
  /** A POST for this dialog is in flight. */
  submitting: boolean;
  /** Performs the POST; resolves once the attempt settled (success or failure). */
  onConfirm: () => Promise<boolean>;
}

/**
 * Danger confirmation for the runtime-data cleanup. The destructive action
 * stays disabled until the acknowledgement checkbox is ticked, as required by
 * UI-DBG-007; initial focus rests on Cancel. While the request is in flight the
 * dialog cannot be dismissed, so it cannot be submitted twice.
 */
export function ClearRuntimeDataDialog({
  open,
  onOpenChange,
  running,
  submitting,
  onConfirm,
}: ClearRuntimeDataDialogProps) {
  const { t } = useI18n();
  const [checked, setChecked] = useState(false);
  const [localSubmitting, setLocalSubmitting] = useState(false);
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (open) setChecked(false);
  }, [open]);

  const busy = submitting || localSubmitting;
  const blocked = busy || running;

  async function handleConfirm() {
    if (!checked || blocked) return;
    setLocalSubmitting(true);
    try {
      const succeeded = await onConfirm();
      if (succeeded) onOpenChange(false);
    } finally {
      setLocalSubmitting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        onOpenChange(next);
      }}
      title={t('debugPage.clearRuntimeDataTitle')}
      description={t('debugPage.clearRuntimeDataDescription')}
      size="sm"
      hideCloseButton
      dismissible={!busy}
      initialFocusRef={cancelRef}
      className="ops-clear-dialog"
      footer={
        <div className="ops-dialog-actions">
          <Button
            ref={cancelRef}
            variant="secondary"
            disabled={busy}
            onClick={() => {
              if (!busy) onOpenChange(false);
            }}
          >
            {t('common.cancel')}
          </Button>
          <Button
            variant="danger"
            icon={<Trash2 size={16} aria-hidden="true" />}
            loading={busy}
            disabled={!checked || blocked}
            onClick={() => void handleConfirm()}
          >
            {t('debugPage.clearRuntimeDataConfirm')}
          </Button>
        </div>
      }
    >
      <div className="ops-clear-dialog__body">
        <p className="ops-clear-dialog__impact">{t('debugPage.clearRuntimeDataImpact')}</p>
        <Checkbox
          checked={checked}
          onChange={(event) => setChecked(event.target.checked)}
          disabled={busy}
          label={t('debugPage.clearRuntimeDataCheckbox')}
        />
      </div>
    </Dialog>
  );
}

export default ClearRuntimeDataDialog;
