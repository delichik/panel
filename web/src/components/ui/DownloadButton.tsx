import { Download } from '@/icons';
import { saveBlobDownload } from '@/api/download';
import { useI18n } from '@/i18n';
import { Button, type ButtonSize, type ButtonVariant } from './Button';

export interface DownloadButtonProps {
  /** Suggested filename; the browser may adjust it when auto-downloading. */
  filename: string;
  /** Text or binary payload to save. */
  content: string | Blob;
  /** MIME type used for string payloads; defaults to UTF-8 text. */
  mimeType?: string;
  label?: string;
  ariaLabel?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  className?: string;
  onDownloaded?: () => void;
}

/**
 * Shared download control: saves an in-memory payload via the same blob helper
 * as server downloads so every surface uses one download affordance
 * (UI-LOG-001, UI-SHELL-061).
 */
export function DownloadButton({
  filename,
  content,
  mimeType = 'text/plain;charset=utf-8',
  label,
  ariaLabel,
  variant = 'secondary',
  size = 'sm',
  disabled = false,
  className,
  onDownloaded,
}: DownloadButtonProps) {
  const { t } = useI18n();
  const empty = typeof content === 'string' ? content.length === 0 : content.size === 0;
  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      className={className}
      disabled={disabled || empty}
      aria-label={ariaLabel}
      icon={<Download size={size === 'sm' ? 14 : 16} aria-hidden="true" />}
      onClick={() => {
        const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
        saveBlobDownload({ blob, filename });
        onDownloaded?.();
      }}
    >
      {label ?? t('common.download')}
    </Button>
  );
}

export default DownloadButton;
