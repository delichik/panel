import { CircleAlert, FileText } from '@/icons';
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  InfoBar,
  PropertyList,
  Skeleton,
} from '@/components/ui';
import { translateEventSummary, useI18n } from '@/i18n';
import { formatDateTime } from '@/utils/datetime';
import type { Event } from '@/types/events';
import { eventTone, operationTone } from '@/pages/activity/model';
import {
  eventLogsPath,
  eventState,
  eventStateLabel,
  eventSummaryTone,
  levelLabel,
  originLabel,
  pairedLogKinds,
  pairedLogsPath,
} from './eventsModel';

export interface EventDetailDialogProps {
  open: boolean;
  /** Id from the URL (`eventId` / legacy `streamId`). */
  eventId: string;
  /** Record from the list when present; otherwise fetched by id. */
  event: Event | null;
  loading: boolean;
  error: string;
  onClose: () => void;
  onRetry: () => void;
  onOpenLogs: (path: string) => void;
}

/**
 * Event detail overlay (UI-EVT-004). A modal Dialog over the still-visible
 * list: state, failure summary, correlation ids and the two paired log entries.
 * It intentionally has no steps tree, timeline, context or evidence section.
 */
export function EventDetailDialog({
  open,
  eventId,
  event,
  loading,
  error,
  onClose,
  onRetry,
  onOpenLogs,
}: EventDetailDialogProps) {
  const { t } = useI18n();

  const title = event
    ? translateEventSummary(
        t,
        event.title || event.summary || event.operationId || event.id || eventId,
      )
    : eventId || t('ops.events.detailTitle');

  const state = event ? eventState(event) : '';
  const summaryTone = event ? eventSummaryTone(event) : 'neutral';
  const summaryInfoTone =
    summaryTone === 'danger' ? 'danger' : summaryTone === 'warning' ? 'warning' : 'info';
  const summary = event?.summary ? translateEventSummary(t, event.summary) : '';
  const range = { from: event?.startedAt || null, to: event?.finishedAt || null };
  const pairedKinds = event ? pairedLogKinds(event) : [];
  const startsAt = event?.startedAt || event?.updatedAt || event?.finishedAt;
  const notAvailable = t('common.notAvailable');

  const footer = (
    <div className="ops-dialog__footer-actions">
      <Button variant="secondary" onClick={onClose}>
        {t('common.close')}
      </Button>
      <Button
        variant="primary"
        icon={<FileText aria-hidden="true" />}
        disabled={!event}
        onClick={() => {
          if (event) onOpenLogs(eventLogsPath(event, range));
        }}
      >
        {t('eventsPage.viewLogs')}
      </Button>
    </div>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={title}
      size="xl"
      variant="page"
      closeOnBackdrop
      className="ev-detail-dialog"
      footer={footer}
    >
      {loading && !event ? (
        <div className="ev-detail__loading" aria-busy="true">
          <Skeleton height={24} width="46%" />
          <Skeleton lines={2} />
          <Skeleton lines={4} />
        </div>
      ) : null}

      {error && !event && !loading ? (
        <EmptyState
          icon={<CircleAlert aria-hidden="true" />}
          title={t('common.loadFailed')}
          description={error}
          compact
          action={
            <Button variant="secondary" onClick={onRetry}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : null}

      {event ? (
        <div className="ev-detail">
          <div className="ev-detail__badges">
            <Badge tone={operationTone(event.state)}>{eventStateLabel(t, state)}</Badge>
            {event.hadError ? (
              <Badge tone={summaryTone === 'danger' ? 'danger' : 'warning'}>
                {t('activity.hadError')}
              </Badge>
            ) : null}
            {event.level ? (
              <Badge tone={eventTone(event.level)}>{levelLabel(t, event.level)}</Badge>
            ) : null}
          </div>

          <InfoBar tone={summaryInfoTone}>
            {summary || (
              <span className="ev-detail__muted">{t('eventsPage.noFailureSummary')}</span>
            )}
          </InfoBar>

          <PropertyList
            columns={2}
            items={[
              {
                label: t('eventsPage.module'),
                value: event.module || notAvailable,
              },
              {
                label: t('eventsPage.origin'),
                value: originLabel(t, event.origin),
              },
              {
                label: t('eventsPage.time'),
                value: formatDateTime(startsAt, notAvailable),
              },
              ...(event.operationId
                ? [{ label: 'operationId', value: event.operationId, mono: true }]
                : []),
              ...(event.executionId
                ? [{ label: 'executionId', value: event.executionId, mono: true }]
                : []),
            ]}
          />

          {pairedKinds.length > 0 ? (
            <div className="ev-detail__paired">
              {pairedKinds.map((kind) => (
                <Button
                  key={kind}
                  variant="secondary"
                  icon={<FileText aria-hidden="true" />}
                  onClick={() => onOpenLogs(pairedLogsPath(event, kind, range))}
                >
                  {kind === 'operation'
                    ? t('eventsPage.viewOperationLogs')
                    : t('eventsPage.viewExecutionLogs')}
                </Button>
              ))}
            </div>
          ) : null}

          <p className="ev-detail__hint">{t('eventsPage.diagnoseHint')}</p>
        </div>
      ) : null}
    </Dialog>
  );
}

export default EventDetailDialog;
