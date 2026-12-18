import type { ComponentPropsWithRef, ReactNode } from 'react';
import { AlertTriangle, CircleCheck, CircleX, Info, X } from '@/icons';
import { useI18n } from '@/i18n';
import { cn } from '@/utils/cn';

export interface InfoBarProps extends Omit<ComponentPropsWithRef<'div'>, 'title'> {
  tone?: 'info' | 'success' | 'warning' | 'danger';
  title?: ReactNode;
  closable?: boolean;
  closeLabel?: string;
  onClose?: () => void;
  children?: ReactNode;
}

const TONE_ICONS: Record<NonNullable<InfoBarProps['tone']>, ReactNode> = {
  info: <Info />,
  success: <CircleCheck />,
  warning: <AlertTriangle />,
  danger: <CircleX />,
};

/**
 * Inline page/card feedback. Info and success announce politely, while warning
 * and danger use `role="alert"`. Text and an icon accompany the tone colour.
 */
export function InfoBar({
  tone = 'info',
  title,
  closable = false,
  closeLabel,
  onClose,
  children,
  className,
  ...rest
}: InfoBarProps) {
  const { t } = useI18n();
  return (
    <div
      {...rest}
      className={cn('ui-infobar', `ui-infobar--${tone}`, className)}
      role={tone === 'warning' || tone === 'danger' ? 'alert' : 'status'}
    >
      <span className="ui-infobar__icon" aria-hidden="true">
        {TONE_ICONS[tone]}
      </span>
      <div className="ui-infobar__content">
        {title !== undefined && title !== null && title !== '' ? (
          <p className="ui-infobar__title">{title}</p>
        ) : null}
        {children !== undefined && children !== null && children !== false && children !== '' ? (
          <div className="ui-infobar__body">{children}</div>
        ) : null}
      </div>
      {closable ? (
        <button
          type="button"
          className="ui-infobar__close"
          aria-label={closeLabel ?? t('ui.dismiss')}
          title={closeLabel ?? t('ui.dismiss')}
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
