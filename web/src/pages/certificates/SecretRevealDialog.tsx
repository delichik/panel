import { useEffect, useState } from 'react';
import { Copy, Download, Eye, EyeOff } from '@/icons';
import { useI18n } from '@/i18n';
import { Button, Dialog, EmptyState, InfoBar, Spinner, useToast } from '@/components/ui';

export interface SecretRevealItem {
  key: string;
  label: string;
  value: string;
  /** Mask the value until the user explicitly reveals it (private keys). */
  masked?: boolean;
  /** Suggested filename for the download action. */
  filename?: string;
}

export interface SecretRevealDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  loading?: boolean;
  error?: string;
  errorTitle?: string;
  items?: SecretRevealItem[];
  onRetry?: () => void;
}

function maskValue(value: string) {
  const length = Math.min(32, Math.max(12, value.length));
  return '•'.repeat(length);
}

function saveTextFile(filename: string, value: string) {
  const blob = new Blob([value], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * Read-only reveal dialog for sensitive material (certificate/private key PEM,
 * API tokens). Private keys start masked; copy/download only act on the real
 * value. Secret material is never surfaced through toasts or the URL.
 */
export function SecretRevealDialog({
  open,
  onOpenChange,
  title,
  loading = false,
  error = '',
  errorTitle,
  items = [],
  onRetry,
}: SecretRevealDialogProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setRevealed({});
  }, [open, items, loading]);

  async function handleCopy(item: SecretRevealItem) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(item.value);
      toast.success(t('common.copied'));
    } catch {
      toast.error(t('common.copyFailed'));
    }
  }

  function handleDownload(item: SecretRevealItem) {
    try {
      const filename = item.filename || `${item.key}.txt`;
      saveTextFile(filename, item.value);
    } catch (downloadError) {
      toast.error(downloadError instanceof Error && downloadError.message ? downloadError.message : t('certificatesPage.downloadFailed'));
    }
  }

  const hasContent = items.length > 0;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      closeLabel={t('common.close')}
      footer={
        <div className="page-dialog-actions">
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            {t('common.close')}
          </Button>
        </div>
      }
    >
      <div className="secret-reveal">
        {loading ? (
          <div className="secret-reveal__status" role="status">
            <Spinner />
            <span>{t('common.loading')}</span>
          </div>
        ) : null}
        {!loading && error ? (
          <InfoBar
            tone="danger"
            title={errorTitle ?? t('certificatesPage.loadFailed')}
          >
            <p>{error}</p>
            {onRetry ? (
              <div className="secret-reveal__retry">
                <Button variant="secondary" size="sm" onClick={onRetry}>
                  {t('common.retry')}
                </Button>
              </div>
            ) : null}
          </InfoBar>
        ) : null}
        {!loading && !error && !hasContent ? (
          <EmptyState compact title={t('secrets.empty')} />
        ) : null}
        {!loading && !error && hasContent ? (
          <div className="secret-reveal__items">
            {items.map((item) => {
              const isMasked = Boolean(item.masked) && !revealed[item.key];
              return (
                <section key={item.key} className="secret-reveal__item" aria-label={item.label}>
                  <header className="secret-reveal__header">
                    <h3 className="secret-reveal__label">{item.label}</h3>
                    <div className="secret-reveal__actions">
                      {item.masked ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={revealed[item.key] ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                          aria-pressed={Boolean(revealed[item.key])}
                          onClick={() =>
                            setRevealed((previous) => ({ ...previous, [item.key]: !previous[item.key] }))
                          }
                        >
                          {revealed[item.key] ? t('secrets.hide') : t('secrets.show')}
                        </Button>
                      ) : null}
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<Copy aria-hidden="true" />}
                        onClick={() => void handleCopy(item)}
                      >
                        {t('common.copy')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<Download aria-hidden="true" />}
                        onClick={() => handleDownload(item)}
                      >
                        {t('common.download')}
                      </Button>
                    </div>
                  </header>
                  <pre className="secret-reveal__value" data-masked={isMasked ? 'true' : undefined}>
                    {isMasked ? maskValue(item.value) : item.value}
                  </pre>
                </section>
              );
            })}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

export default SecretRevealDialog;
