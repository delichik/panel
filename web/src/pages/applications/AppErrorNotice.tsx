import { InfoBar } from '@/components/ui';
import { useI18n } from '@/i18n';
import { describeAppError, type AppErrorInput } from './statusText';

export interface AppErrorTextProps {
  error: AppErrorInput;
  className?: string;
}

/** Inline error text: readable summary, with the raw text behind a disclosure when summarized. */
export function AppErrorText({ error, className }: AppErrorTextProps) {
  const { t } = useI18n();
  const description = describeAppError(error, t);
  if (!description) return null;
  if (!description.raw.length) {
    return <span className={className ?? 'apps-error-inline'}>{description.summary}</span>;
  }
  return (
    <details className={className ? `apps-error-details ${className}` : 'apps-error-details'}>
      <summary>{description.summary}</summary>
      <code className="apps-error-raw">{description.raw.join('\n')}</code>
    </details>
  );
}

export interface AppErrorInfoBarProps {
  error: AppErrorInput;
  /** Optional section heading; when omitted the readable summary is the heading. */
  title?: string;
  tone?: 'danger' | 'warning';
}

/** InfoBar variant of an error: readable summary first, original text expandable. */
export function AppErrorInfoBar({ error, title, tone = 'danger' }: AppErrorInfoBarProps) {
  const { t } = useI18n();
  const description = describeAppError(error, t);
  if (!description) return null;
  return (
    <InfoBar tone={tone} title={title ?? description.summary}>
      {title ? <p className="apps-error-summary">{description.summary}</p> : null}
      {description.raw.length ? (
        <details className="apps-error-details">
          <summary>{t('appsUi.error.details')}</summary>
          <code className="apps-error-raw">{description.raw.join('\n')}</code>
        </details>
      ) : null}
    </InfoBar>
  );
}
