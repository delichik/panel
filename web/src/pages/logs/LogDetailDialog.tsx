import { Badge, Button, CopyButton, Dialog, DownloadButton, PropertyList } from '@/components/ui';
import { useI18n } from '@/i18n';
import { formatDateTime } from '@/utils/datetime';
import { eventTone } from '@/pages/activity/model';
import type { LogLine } from '@/types/events';
import { levelLabel } from '@/pages/events/eventsModel';
import { lineField, lineMessage, lineTimestamp } from './logsModel';

interface LogDetailDialogProps {
  open: boolean;
  line: LogLine | null;
  eventId: string;
  onClose: () => void;
  onFilterByEvent: (eventId: string) => void;
}

/**
 * Log line detail dialog (UI-LOG-001). The list behind it stays visible and
 * its filters/cursor are untouched; closing clears the selection and returns
 * focus to the row trigger.
 */
export function LogDetailDialog({
  open,
  line,
  eventId,
  onClose,
  onFilterByEvent,
}: LogDetailDialogProps) {
  const { t } = useI18n();
  const notAvailable = t('common.notAvailable');

  const level = line ? lineField(line, 'level') : '';
  const lineEventId = line ? lineField(line, 'eventId') || eventId : eventId;
  const operationId = line ? lineField(line, 'operationId') : '';
  const executionId = line ? lineField(line, 'executionId') : '';
  const errorCode = line ? lineField(line, 'errorCode') : '';
  const error = line ? lineField(line, 'error') : '';
  const detail = line ? lineField(line, 'detail') : '';
  const ts = line ? lineTimestamp(line) : undefined;
  const message = line ? lineMessage(line) : '';

  const optionalValue = (value: string, mono = false) => (
    <span className={mono ? 'ops-mono ops-break' : 'ops-break'} title={value}>
      {value}
    </span>
  );

  const metaItems = [
    {
      label: t('eventsPage.time'),
      value: (
        <span className="ops-mono">
          {formatDateTime(ts, notAvailable)}
        </span>
      ),
    },
    ...(level
      ? [{
          label: t('activity.level'),
          value: <Badge tone={eventTone(level)}>{levelLabel(t, level)}</Badge>,
        }]
      : []),
    ...(lineEventId
      ? [{ label: t('logsPage.eventId'), value: optionalValue(lineEventId, true) }]
      : []),
    ...(operationId
      ? [{ label: t('logsPage.operationId'), value: optionalValue(operationId, true) }]
      : []),
    ...(executionId
      ? [{ label: t('logsPage.executionId'), value: optionalValue(executionId, true) }]
      : []),
    ...(errorCode
      ? [{ label: t('logsPage.errorCode'), value: optionalValue(errorCode, true) }]
      : []),
    ...(error ? [{ label: t('logsPage.error'), value: optionalValue(error) }] : []),
    ...(detail ? [{ label: t('logsPage.detail'), value: optionalValue(detail) }] : []),
  ];

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
      title={t('logsPage.detailTitle')}
      size="xl"
      variant="page"
      closeOnBackdrop
      closeLabel={t('common.close')}
      footer={
        <div className="ops-dialog__footer-actions">
          <Button variant="secondary" onClick={onClose}>
            {t('common.close')}
          </Button>
          {line && lineEventId ? (
            <Button
              variant="secondary"
              onClick={() => {
                onFilterByEvent(lineEventId);
                onClose();
              }}
            >
              {t('logsPage.filterByEvent')}
            </Button>
          ) : null}
        </div>
      }
    >
      {line ? (
        <div className="ops-log-detail">
          <PropertyList items={metaItems} columns={2} />
          <div className="ops-log-message-section">
            <div className="ops-log-message-head">
              <span className="ops-log-message-label">{t('logsPage.message')}</span>
              <div className="ops-log-message-actions">
                <CopyButton
                  value={message}
                  variant="ghost"
                  size="sm"
                  label={t('common.copy')}
                  ariaLabel={t('logsPage.copyMessage')}
                />
                <DownloadButton
                  filename={`${lineEventId || 'log'}-line.json`}
                  content={line ? JSON.stringify(line, null, 2) : ''}
                  mimeType="application/json"
                  variant="ghost"
                  size="sm"
                  label={t('common.download')}
                  ariaLabel={t('logsPage.downloadLine')}
                />
              </div>
            </div>
            <pre className="ops-pre ops-log-message" tabIndex={0}>
              {message || notAvailable}
            </pre>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
