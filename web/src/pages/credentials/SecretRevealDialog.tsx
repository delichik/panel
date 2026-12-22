import { useEffect, useState } from 'react';
import { Download, Eye, EyeOff } from '@/icons';
import { Button, CopyButton, Dialog, InfoBar, Skeleton } from '@/components/ui';
import { useI18n } from '@/i18n';
import { saveBlobDownload } from '@/api/download';

export interface SecretRevealItem {
  key: string;
  label: string;
  value: string;
  multiline?: boolean;
  filename?: string;
  masked?: boolean;
}

export interface SecretRevealDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  credentialName: string;
  loading: boolean;
  error?: string;
  items: SecretRevealItem[];
  onRetry: () => void;
}

const MASK_INLINE = '•'.repeat(16);
const MASK_MULTILINE = '•'.repeat(32);

/**
 * One-time secret material viewer. Values are masked by default and only
 * revealed per item on explicit request; copied secrets are never logged or
 * stored, and the visible state resets whenever the dialog closes.
 */
export function SecretRevealDialog({
  open,
  onOpenChange,
  credentialName,
  loading,
  error,
  items,
  onRetry,
}: SecretRevealDialogProps) {
  const { t } = useI18n();
  const [visibleKeys, setVisibleKeys] = useState<string[]>([]);

  useEffect(() => {
    if (open) return;
    setVisibleKeys([]);
  }, [open]);

  function toggleVisible(key: string) {
    setVisibleKeys((current) => (current.includes(key) ? current.filter((item) => item !== key) : [...current, key]));
  }

  function downloadValue(item: SecretRevealItem) {
    const filename = item.filename || `${item.key}.txt`;
    saveBlobDownload({ blob: new Blob([item.value], { type: 'text/plain;charset=utf-8' }), filename });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title={t('credentialsPage.revealDialogTitle', { name: credentialName })}
      footer={
        <Button variant="secondary" onClick={() => onOpenChange(false)}>
          {t('common.close')}
        </Button>
      }
    >
      <div className="cred-secret" data-testid="credential-secret-dialog">
        {loading ? (
          <div className="cred-secret__loading" role="status" aria-busy="true" aria-label={t('common.loading')}>
            <Skeleton width={140} height={12} />
            <Skeleton width="100%" height={38} radius={8} />
            <Skeleton width={120} height={12} />
            <Skeleton width="100%" height={38} radius={8} />
          </div>
        ) : error ? (
          <InfoBar tone="danger" title={t('common.loadFailed')}>
            <div className="cred-secret__error">
              <p>{error}</p>
              <Button variant="secondary" size="sm" onClick={onRetry}>
                {t('common.retry')}
              </Button>
            </div>
          </InfoBar>
        ) : items.length === 0 ? (
          <p className="cred-secret__empty">{t('secrets.empty')}</p>
        ) : (
          <ul className="cred-secret__list">
            {items.map((item) => {
              const masked = item.masked !== false;
              const visible = !masked || visibleKeys.includes(item.key);
              const display = visible ? item.value : item.multiline ? MASK_MULTILINE : MASK_INLINE;
              return (
                <li key={item.key} className="cred-secret__item">
                  <div className="cred-secret__head">
                    <span className="cred-secret__label">{item.label}</span>
                    <div className="cred-secret__actions">
                      {masked ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={visible ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                          aria-label={visible ? t('credentialsPage.hideSecret', { label: item.label }) : t('credentialsPage.showSecret', { label: item.label })}
                          onClick={() => toggleVisible(item.key)}
                        >
                          {visible ? t('secrets.hide') : t('secrets.show')}
                        </Button>
                      ) : null}
                      <CopyButton
                        value={item.value}
                        variant="ghost"
                        size="sm"
                        label={t('common.copy')}
                        ariaLabel={t('credentialsPage.copySecret', { label: item.label })}
                        copiedLabel={t('common.copied')}
                      />
                      {item.filename ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<Download size={14} aria-hidden="true" />}
                          aria-label={t('credentialsPage.downloadSecret', { label: item.label })}
                          onClick={() => downloadValue(item)}
                        >
                          {t('common.download')}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  {item.multiline ? (
                    <pre className="cred-secret__block cred-secret__block--multi">{display}</pre>
                  ) : (
                    <code className="cred-secret__block">{display}</code>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
