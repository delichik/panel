import { useEffect, useRef, useState } from 'react';
import { Check, Download, Eye } from '@/icons';
import { Button, Dialog, InfoBar, Skeleton } from '@/components/ui';
import { saveBlobDownload } from '@/api/download';
import './secretReveal.css';

export interface SecretRevealItem {
  key: string;
  label: string;
  value: string;
  multiline?: boolean;
  filename?: string;
  /** When false the value is shown directly (e.g. a public certificate). Defaults to true. */
  masked?: boolean;
}

export interface SecretRevealDialogProps {
  open: boolean;
  title: string;
  loading?: boolean;
  error?: string;
  items: SecretRevealItem[];
  closeLabel: string;
  showLabel: string;
  hideLabel: string;
  copyLabel: string;
  copiedLabel: string;
  downloadLabel: string;
  emptyLabel?: string;
  onOpenChange?: (open: boolean) => void;
}

const MASK_MULTILINE = '•'.repeat(32);
const MASK_INLINE = '•'.repeat(16);

/**
 * Secret/certificate reveal dialog: masked by default, with per-item reveal,
 * copy and download. Closing clears visibility and copy state so plaintext is
 * never left behind for the next open. Ported from the legacy
 * `SecretRevealDialog` pattern (settings backup password + certificates).
 */
export function SecretRevealDialog({
  open,
  title,
  loading = false,
  error = '',
  items,
  closeLabel,
  showLabel,
  hideLabel,
  copyLabel,
  copiedLabel,
  downloadLabel,
  emptyLabel = '',
  onOpenChange,
}: SecretRevealDialogProps) {
  const [visibleKeys, setVisibleKeys] = useState<Record<string, boolean>>({});
  const [copiedKey, setCopiedKey] = useState('');
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [copyError, setCopyError] = useState('');

  useEffect(() => {
    if (open) return;
    setVisibleKeys({});
    setCopiedKey('');
    setCopyError('');
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
    copiedTimer.current = undefined;
  }, [open]);

  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );

  const isVisible = (item: SecretRevealItem) => (item.masked === false ? true : Boolean(visibleKeys[item.key]));

  function toggleVisible(item: SecretRevealItem) {
    setVisibleKeys((prev) => ({ ...prev, [item.key]: !(item.masked === false ? true : Boolean(prev[item.key])) }));
  }

  async function copyItem(item: SecretRevealItem) {
    if (!item.value) return;
    try {
      await navigator.clipboard.writeText(item.value);
      setCopyError('');
      setCopiedKey(item.key);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopiedKey(''), 1800);
    } catch {
      setCopyError(copyLabel);
    }
  }

  function downloadItem(item: SecretRevealItem) {
    if (!item.value) return;
    const filename = item.filename || `${item.key}.txt`;
    saveBlobDownload({
      blob: new Blob([item.value], { type: 'text/plain;charset=utf-8' }),
      filename,
    });
  }

  return (
    <Dialog
      open={open}
      title={title}
      closeLabel={closeLabel}
      size="md"
      onOpenChange={(next) => onOpenChange?.(next)}
      footer={
        <div className="settings-inline-actions">
          <Button variant="secondary" onClick={() => onOpenChange?.(false)}>
            {closeLabel}
          </Button>
        </div>
      }
    >
      <div className="secret-reveal">
        {loading ? (
          <>
            <Skeleton height={42} />
            <Skeleton height={96} />
          </>
        ) : error ? (
          <InfoBar tone="danger">{error}</InfoBar>
        ) : !items.length ? (
          <p className="secret-reveal__empty">{emptyLabel}</p>
        ) : (
          items.map((item) => {
            const visible = isVisible(item);
            const copied = copiedKey === item.key;
            return (
              <div key={item.key} className="secret-reveal__item">
                <div className="secret-reveal__head">
                  <span className="secret-reveal__label">{item.label}</span>
                  <div className="secret-reveal__actions">
                    {item.masked !== false ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<Eye size={14} aria-hidden="true" />}
                        aria-pressed={visible}
                        onClick={() => toggleVisible(item)}
                      >
                        {visible ? hideLabel : showLabel}
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={copied ? <Check size={14} aria-hidden="true" /> : undefined}
                      onClick={() => void copyItem(item)}
                    >
                      {copied ? copiedLabel : copyLabel}
                    </Button>
                    {item.filename ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<Download size={14} aria-hidden="true" />}
                        onClick={() => downloadItem(item)}
                      >
                        {downloadLabel}
                      </Button>
                    ) : null}
                  </div>
                </div>
                {item.multiline ? (
                  <pre className="secret-reveal__value secret-reveal__value--multiline">{visible ? item.value : MASK_MULTILINE}</pre>
                ) : (
                  <code className="secret-reveal__value">{visible ? item.value : MASK_INLINE}</code>
                )}
              </div>
            );
          })
        )}
        {copyError ? (
          <InfoBar tone="warning">{copyError}</InfoBar>
        ) : null}
      </div>
    </Dialog>
  );
}

export default SecretRevealDialog;
