import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, RefreshCw, RotateCw, ServerCog, ShieldCheck, Upload } from '@/icons';
import { Link } from 'react-router-dom';
import { serversApi } from '@/api/servers';
import { tasksApi } from '@/api/tasks';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  InfoBar,
  PropertyList,
  Skeleton,
  StatusBadge,
  resolveStatusTone,
  useToast,
} from '@/components/ui';
import { useI18n } from '@/i18n';
import type { ServerDto } from '@/types/servers';
import type { TaskDto } from '@/types/tasks';
import { formatDateTime } from '@/utils/datetime';
import {
  canRunPrivilegedOperation,
  reportDisconnectCount1h,
  reportStabilityStatusKey,
  reportStreamStatusKey,
} from './model';
import { ACTIVE_TASK_STATUSES, errorText, useVisibleInterval } from './tabUtils';

const STAGE_KEYS: Record<string, string> = {
  preparing: 'serversPage.agentTaskStagePreparing',
  checking: 'serversPage.agentTaskStageChecking',
  uploading: 'serversPage.agentTaskStageUploading',
  downloading: 'serversPage.agentTaskStageDownloading',
  configuring: 'serversPage.agentTaskStageConfiguring',
  starting: 'serversPage.agentTaskStageStarting',
  restarting: 'serversPage.agentTaskStageRestarting',
  collecting: 'serversPage.agentTaskStageCollecting',
  completed: 'serversPage.agentTaskStageCompleted',
};

const RECENT_LOG_LIMIT = 20;

function statusKeyOf(status: string): string {
  switch (status) {
    case 'queued':
    case 'scheduled':
    case 'running':
    case 'completed':
    case 'failed':
    case 'failed_retryable':
    case 'blocked':
    case 'cancelled':
      return `tasksPage.status.${status}`;
    default:
      return 'tasksPage.status.unknown';
  }
}

function stageLabel(stage: string | undefined, t: (key: string) => string): string {
  if (!stage) return t('serversPage.agentTaskLoading');
  const key = STAGE_KEYS[stage];
  return key ? t(key) : stage;
}

interface LogLine {
  cursor: number;
  time: string;
  stream: string;
  line: string;
}

/** Live task progress + recent log lines (UI-SRV-009). Polls every 2 s while active and visible. */
function AgentTaskPanel({ taskId, onSettled }: { taskId: string; onSettled: () => void }) {
  const { t } = useI18n();
  const [task, setTask] = useState<TaskDto | null>(null);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [logsLoaded, setLogsLoaded] = useState(false);
  const cursorRef = useRef(0);
  const taskRef = useRef<TaskDto | null>(null);
  const settledRef = useRef(false);
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  taskRef.current = task;

  const fetchLogs = useCallback(async (reset: boolean) => {
    if (reset) cursorRef.current = 0;
    try {
      const result = await tasksApi.logs(taskId, reset ? 0 : cursorRef.current);
      const incoming = result.logs ?? [];
      cursorRef.current = result.nextCursor ?? cursorRef.current;
      setLogsLoaded(true);
      setLogsError(null);
      if (incoming.length) {
        setLogs((previous) => {
          const merged = reset ? incoming : [...previous, ...incoming];
          return merged.slice(-200);
        });
      } else if (reset) {
        setLogs([]);
      }
    } catch (cause) {
      setLogsLoaded(true);
      setLogsError(errorText(cause, t('serversPage.agentTaskLoadFailed')));
    }
  }, [taskId, t]);

  const fetchTask = useCallback(async (silent: boolean) => {
    if (!silent) setLoading(true);
    try {
      const next = await tasksApi.get(taskId);
      setTask(next);
      setError(null);
      if (!ACTIVE_TASK_STATUSES.has(next.status)) {
        await fetchLogs(false);
        if (!settledRef.current) {
          settledRef.current = true;
          onSettledRef.current();
        }
      }
    } catch (cause) {
      setError(errorText(cause, t('serversPage.agentTaskLoadFailed')));
    } finally {
      setLoading(false);
    }
  }, [taskId, t, fetchLogs]);

  useEffect(() => {
    settledRef.current = false;
    cursorRef.current = 0;
    setTask(null);
    setLogs([]);
    setLogsLoaded(false);
    setError(null);
    setLogsError(null);
    void fetchTask(false);
    void fetchLogs(true);
    return () => { settledRef.current = true; };
  }, [taskId, fetchTask, fetchLogs]);

  const active = task ? ACTIVE_TASK_STATUSES.has(task.status) : false;
  useVisibleInterval(active, 2000, async () => {
    await fetchTask(true);
    await fetchLogs(false);
  });

  const reload = () => {
    void fetchTask(Boolean(task));
    void fetchLogs(Boolean(logsLoaded && !logs.length));
  };

  const status = task?.status ?? 'unknown';
  const recentLogs = logs.slice(-RECENT_LOG_LIMIT);

  return (
    <section className="srv-detail-section srv-agent-task" data-testid="agent-task-panel" aria-label={t('serversPage.tab.agent')}>
      <header className="srv-detail-section__head">
        <h3 className="srv-detail-section__title">
          <ServerCog size={15} aria-hidden="true" />
          {t('serversPage.agent')}
          {task ? <Badge tone={resolveStatusTone('task', task.status)}>{t(statusKeyOf(task.status))}</Badge> : null}
        </h3>
        <div className="srv-agent-task__aside">
          <Link className="srv-link" to={`/events?executionId=${encodeURIComponent(taskId)}`}>
            {t('serversPage.viewTaskActivity')}
            <ArrowUpRight size={14} aria-hidden="true" />
          </Link>
          <Button variant="ghost" size="sm" icon={<RefreshCw size={14} />} loading={loading} onClick={reload}>
            {t('common.refresh')}
          </Button>
        </div>
      </header>

      {error ? (
        <InfoBar tone={task ? 'warning' : 'danger'} title={t('serversPage.agentTaskLoadFailed')}>
          <div className="srv-inline-error">
            <span>{error}</span>
            <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} loading={loading} onClick={reload}>
              {t('common.retry')}
            </Button>
          </div>
        </InfoBar>
      ) : null}

      {loading && !task ? (
        <div className="srv-agent-task__skeleton">
          <Skeleton width={220} height={16} />
          <Skeleton width="60%" height={14} />
        </div>
      ) : task ? (
        <div className="srv-agent-task__body">
          {task.status === 'failed' || task.status === 'failed_retryable' || task.status === 'blocked' || task.error ? (
            <InfoBar tone="danger" title={t(statusKeyOf(task.status))}>
              {task.error || task.summary}
            </InfoBar>
          ) : null}
          <dl className="srv-agent-task__facts">
            <div>
              <dt>{t('serversPage.agentTaskCurrentStage')}</dt>
              <dd>{stageLabel(task.stage, t)}</dd>
            </div>
            <div>
              <dt>{t('serversPage.agent')}</dt>
              <dd>{task.summary || task.type}</dd>
            </div>
            <div>
              <dt>{t('common.status')}</dt>
              <dd><StatusBadge status={task.status} domain="task" label={t(statusKeyOf(task.status))} /></dd>
            </div>
            <div>
              <dt>{t('serversPage.updatedAt')}</dt>
              <dd className="u-tabular">{formatDateTime(task.finishedAt || task.startedAt || task.createdAt, t('common.never'))}</dd>
            </div>
          </dl>
          <div className="srv-task-logs" data-testid="agent-task-logs">
            <div className="srv-task-logs__head">
              <span className="srv-detail-section__subtitle">{t('serversPage.agentTaskRecentLogs')}</span>
              {active ? <Badge tone="info">{t('tasksPage.status.running')}</Badge> : null}
            </div>
            {logsError ? (
              <InfoBar tone="warning" title={t('serversPage.agentTaskLoadFailed')}>
                <div className="srv-inline-error">
                  <span>{logsError}</span>
                  <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} onClick={() => { void fetchLogs(!logsLoaded); }}>
                    {t('common.retry')}
                  </Button>
                </div>
              </InfoBar>
            ) : null}
            {recentLogs.length ? (
              <ol className="srv-task-logs__list">
                {recentLogs.map((line) => (
                  <li key={`${line.cursor}-${line.stream}`} className="srv-task-logs__line">
                    <span className="srv-task-logs__time">{formatDateTime(line.time, '')}</span>
                    <span className={`srv-task-logs__stream srv-task-logs__stream--${line.stream === 'stderr' ? 'stderr' : 'stdout'}`}>
                      {line.stream || 'stdout'}
                    </span>
                    <code className="srv-task-logs__text u-break">{line.line}</code>
                  </li>
                ))}
              </ol>
            ) : logsLoaded ? (
              <EmptyState compact icon={<ServerCog size={20} />} title={t('serversPage.agentTaskNoLogs')} />
            ) : (
              <Skeleton width="100%" height={16} lines={3} />
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}

export interface AgentTabProps {
  server: ServerDto;
  onReload: () => void | Promise<void>;
  refreshToken?: number;
}

/**
 * System → Agent tab (UI-SRV-009 / UI-SRV-010 / UI-SRV-020): report stream and
 * stability, agent traits, deploy/restart/trust actions and live task progress.
 */
export function AgentTab({ server, onReload, refreshToken = 0 }: AgentTabProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [taskId, setTaskId] = useState<string | null>(null);
  const [busy, setBusy] = useState<'deploy' | 'restart' | 'trust' | null>(null);
  const [restartOpen, setRestartOpen] = useState(false);
  const [trustOpen, setTrustOpen] = useState(false);
  const [trustChecked, setTrustChecked] = useState(false);

  useEffect(() => {
    if (refreshToken > 0) void onReload();
    // Only react to explicit parent refresh tokens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken]);

  const canRun = canRunPrivilegedOperation(server);
  const agentVersion = server.traits?.['agent.version'];
  const disconnects = reportDisconnectCount1h(server);
  const items = [
    { label: t('serversPage.agentVersion', { version: agentVersion || t('common.notAvailable') }), value: agentVersion || t('common.notAvailable'), mono: true },
    { label: t('serversPage.reachable'), value: server.reachable ? t('common.yes') : t('common.no') },
    { label: t('serversPage.privileged'), value: server.privilege?.privileged ? t('common.yes') : t('common.no') },
    { label: t('serversPage.passwordlessSudo'), value: server.sudo?.passwordless ? t('common.yes') : t('common.no') },
    { label: t('serversPage.reportStream.label'), value: t(reportStreamStatusKey(server)) },
    {
      label: t('serversPage.reportStability.label'),
      value:
        t(reportStabilityStatusKey(server)) +
        (disconnects !== null ? ` · ${t('serversPage.reportStability.disconnects1h', { count: disconnects })}` : ''),
    },
    { label: t('serversPage.lastChecked'), value: formatDateTime(server.lastCheckedAt, t('common.never')) },
    { label: t('serversPage.updatedAt'), value: formatDateTime(server.updatedAt, t('common.never')) },
  ];

  const deploy = async () => {
    if (busy) return;
    setBusy('deploy');
    try {
      const result = await serversApi.deployAgent(server.id);
      setTaskId(result.taskId);
      toast.success(t('serversPage.agentTaskAccepted', { taskId: result.taskId }));
      await onReload();
    } catch (cause) {
      toast.error(errorText(cause, t('common.operationFailed')), t('serversPage.deployAgent'));
    } finally {
      setBusy(null);
    }
  };

  const restart = async () => {
    if (busy) return;
    setBusy('restart');
    try {
      const result = await serversApi.restart(server.id);
      setTaskId(result.taskId);
      setRestartOpen(false);
      toast.success(t('serversPage.restartAccepted', { taskId: result.taskId }));
      await onReload();
    } catch (cause) {
      toast.error(errorText(cause, t('common.operationFailed')), t('serversPage.restart'));
    } finally {
      setBusy(null);
    }
  };

  const trust = async () => {
    if (busy || !trustChecked) return;
    setBusy('trust');
    try {
      await serversApi.trustHostKey(server.id);
      setTrustOpen(false);
      setTrustChecked(false);
      toast.success(t('serversPage.trustHostKeySucceeded', { name: server.name }));
      await onReload();
    } catch (cause) {
      toast.error(errorText(cause, t('common.operationFailed')), t('serversPage.trustHostKey'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="srv-tab srv-agent" data-testid="server-agent-tab">
      <div className="srv-tab__scroll">
        <section className="srv-detail-section" aria-label={t('serversPage.agent')}>
          <header className="srv-detail-section__head">
            <h3 className="srv-detail-section__title">
              <ServerCog size={15} aria-hidden="true" />
              {t('serversPage.agent')}
            </h3>
            <div className="srv-tab__actions">
              <Button
                variant="secondary"
                size="sm"
                icon={<Upload size={14} />}
                loading={busy === 'deploy'}
                disabled={!canRun || Boolean(busy)}
                onClick={() => { void deploy(); }}
              >
                {t('serversPage.deployAgent')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={<RotateCw size={14} />}
                disabled={!canRun || Boolean(busy)}
                onClick={() => setRestartOpen(true)}
              >
                {t('serversPage.restart')}
              </Button>
              {server.hostKeyMismatch ? (
                <Button
                  variant="danger"
                  size="sm"
                  icon={<ShieldCheck size={14} />}
                  disabled={Boolean(busy)}
                  onClick={() => { setTrustChecked(false); setTrustOpen(true); }}
                >
                  {t('serversPage.trustHostKey')}
                </Button>
              ) : null}
            </div>
          </header>
          {!canRun ? (
            <InfoBar tone="info">{t('serversPage.agentNeedsPrivilege')}</InfoBar>
          ) : null}
          {server.hostKeyMismatch ? (
            <InfoBar tone="warning" title={t('serversPage.hostKeyMismatchTitle')}>
              {t('serversPage.hostKeyMismatchDescription')}
            </InfoBar>
          ) : null}
          <PropertyList items={items} columns={2} />
        </section>

        {taskId ? <AgentTaskPanel taskId={taskId} onSettled={() => { void onReload(); }} /> : null}
      </div>

      <ConfirmDialog
        open={restartOpen}
        onOpenChange={(open) => { if (!busy) setRestartOpen(open); }}
        title={t('serversPage.confirmRestartTitle')}
        description={t('serversPage.confirmRestartDescription', { name: server.name })}
        confirmLabel={t('serversPage.restart')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={busy === 'restart'}
        onConfirm={restart}
      >
        <p className="srv-confirm-impact">{t('serversPage.confirmRestartImpact', { name: server.name })}</p>
        {server.isPanelHost ? (
          <div className="srv-confirm-warning">
            <InfoBar
              tone="warning"
              title={t('serversPage.confirmRestartPanelHostTitle')}
              data-testid="restart-panel-host-warning"
            >
              {t('serversPage.confirmRestartPanelHostWarning')}
            </InfoBar>
          </div>
        ) : null}
      </ConfirmDialog>

      <ConfirmDialog
        open={trustOpen}
        onOpenChange={(open) => { if (!busy) { setTrustOpen(open); if (!open) setTrustChecked(false); } }}
        title={t('serversPage.confirmTrustHostKeyTitle')}
        description={t('serversPage.confirmTrustHostKeyDescription', { name: server.name })}
        confirmLabel={t('serversPage.trustHostKey')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={busy === 'trust'}
        confirmDisabled={!trustChecked}
        onConfirm={trust}
      >
        <p className="srv-confirm-impact">{t('serversPage.confirmTrustHostKeyImpact')}</p>
        <Checkbox
          checked={trustChecked}
          onChange={(event) => setTrustChecked(event.target.checked)}
          label={t('serversPage.trustHostKeyCheckbox')}
        />
      </ConfirmDialog>
    </div>
  );
}

export default AgentTab;
