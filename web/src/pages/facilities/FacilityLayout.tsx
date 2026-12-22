import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Dialog } from '@/components/ui';
import { useI18n } from '@/i18n';

export interface FacilityLayoutProps {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  /** When true the body becomes a flush flex column so pinned tabs and scroll areas own their layout. */
  fill?: boolean;
  backTo?: string;
  onBack?: () => void;
  /** When false, Esc and close button are disabled (e.g. while saving). */
  dismissible?: boolean;
  /** Allow backdrop clicks to dismiss read-only facility views. */
  closeOnBackdrop?: boolean;
}

/** Shared floating card-page dialog frame for facility detail/config views. */
export function FacilityLayout({
  title,
  description,
  actions,
  children,
  fill,
  backTo = '/applications/facility-apps',
  onBack,
  dismissible = true,
  closeOnBackdrop = false,
}: FacilityLayoutProps) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const handleClose = () => {
    if (onBack) onBack();
    else navigate(backTo);
  };
  return (
    <Dialog
      variant="page"
      size="xl"
      bodyFlush={Boolean(fill)}
      open
      dismissible={dismissible}
      closeOnBackdrop={closeOnBackdrop}
      onOpenChange={(next) => {
        if (!next) handleClose();
      }}
      title={title}
      description={description}
      headerActions={actions}
      closeLabel={t('common.close')}
      className="fac-detail-dialog"
    >
      {fill ? <div className="fac-dialog-body">{children}</div> : children}
    </Dialog>
  );
}
