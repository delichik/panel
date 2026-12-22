import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from '@/icons';
import { useI18n } from '@/i18n';
import { cn } from '@/utils/cn';
import { Button, IconButton, type ButtonSize, type ButtonVariant } from './Button';

export interface CopyButtonProps {
  /** Text copied to the system clipboard when activated. */
  value: string;
  /** Button label (or accessible label when `iconOnly` is true). */
  label?: string;
  /** Accessible label override when the visible label is generic (e.g. "Copy"). */
  ariaLabel?: string;
  /** Feedback label shown briefly after copying succeeds. */
  copiedLabel?: string;
  /** Render a square icon-only button instead of icon + text. */
  iconOnly?: boolean;
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  className?: string;
  onCopied?: () => void;
  onError?: (error: unknown) => void;
}

const RESET_DELAY_MS = 1600;

/**
 * Shared clipboard copy control with transient in-place check confirmation.
 */
export function CopyButton({
  value,
  label,
  ariaLabel,
  copiedLabel,
  iconOnly = false,
  variant = 'secondary',
  size = 'sm',
  disabled = false,
  className,
  onCopied,
  onError,
}: CopyButtonProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const resolvedLabel = label ?? t('common.copy');
  const resolvedCopiedLabel = copiedLabel ?? t('common.copied');

  const handleCopy = async () => {
    if (disabled || !value) return;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(value);
      setCopied(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, RESET_DELAY_MS);
      onCopied?.();
    } catch (error) {
      onError?.(error);
    }
  };

  const iconSize = size === 'sm' ? 14 : 16;
  const glyph = copied ? <Check size={iconSize} aria-hidden="true" /> : <Copy size={iconSize} aria-hidden="true" />;
  const classes = cn('ui-copy-btn', copied && 'is-copied', className);

  if (iconOnly) {
    const iconVariant = variant === 'link' ? 'ghost' : variant;
    return (
      <IconButton
        label={copied ? resolvedCopiedLabel : ariaLabel ?? resolvedLabel}
        variant={iconVariant}
        size={size}
        disabled={disabled || !value}
        className={classes}
        onClick={() => void handleCopy()}
        icon={glyph}
      />
    );
  }

  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      disabled={disabled || !value}
      aria-label={copied ? undefined : ariaLabel}
      className={classes}
      icon={glyph}
      onClick={() => void handleCopy()}
    >
      {copied ? resolvedCopiedLabel : resolvedLabel}
    </Button>
  );
}

export default CopyButton;
