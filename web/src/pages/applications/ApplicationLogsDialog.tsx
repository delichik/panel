import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCcw, ScrollText } from '@/icons';
import { applicationsApi } from '@/api/applications';
import type { ApplicationRuntimeInstance } from '@/types/applications';
import { Button, Dialog, EmptyState, FormField, InfoBar, Select, Skeleton } from '@/components/ui';
import { useI18n } from '@/i18n';
import { AppErrorText } from './AppErrorNotice';
import { instanceStatusLabel, type TranslateFn } from './statusText';

export interface ApplicationLogsDialogProps {
  open: boolean;
  applicationId: string;
  applicationName: string;
  onOpenChange: (open: boolean) => void;
}

function instanceIdOf(instance: ApplicationRuntimeInstance): string {
  return instance.instanceId || instance.id || '';
}

function instanceReadable(instance: ApplicationRuntimeInstance): boolean {
  const status = (instance.status || instance.state || '').toLowerCase();
  return Boolean(instanceIdOf(instance)) && !['missing', 'purged', 'deleted', 'removed'].includes(status);
}

function instanceLabel(instance: ApplicationRuntimeInstance, t: TranslateFn): string {
  const node = instance.serverName || instance.serverId || '—';
  const container = instance.containerName || instance.containerId || instance.instanceId || instance.id || '—';
  const status = instanceStatusLabel(instance.status || instance.state || '', t);
  return status ? `${node} - ${container} - ${status}` : `${node} - ${container}`;
}

/**
 * Container logs dialog (UI-APP-007).
 *
 * Loads the application runtime instances for the target picker, auto-loads a
 * single readable instance, and reads logs for the selected instance only
 * (`instanceId`, `tail=240`). Errors stay inline; stale responses are dropped
 * and requests aborted when the selection changes or the dialog closes.
 */
export function ApplicationLogsDialog({ open, applicationId, applicationName, onOpenChange }: ApplicationLogsDialogProps) {
  const { t } = useI18n();
  const [instances, setInstances] = useState<ApplicationRuntimeInstance[]>([]);
  const [selected, setSelected] = useState('');
  const [text, setText] = useState('');
  const [instancesError, setInstancesError] = useState('');
  const [logsError, setLogsError] = useState('');
  const [instancesLoading, setInstancesLoading] = useState(false);
  const [logsLoading, setLogsLoading] = useState(false);
  const requestSeq = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const instanceSeq = useRef(0);

  const readable = useMemo(() => instances.filter(instanceReadable), [instances]);
  const options = useMemo(() => readable.map((instance) => ({ value: instanceIdOf(instance), label: instanceLabel(instance, t) })), [readable, t]);

  const loadInstances = useCallback(async () => {
    const seq = ++instanceSeq.current;
    abortRef.current?.abort();
    setInstancesLoading(true);
    setInstancesError('');
    setInstances([]);
    setSelected('');
    setText('');
    setLogsError('');
    try {
      const runtime = await applicationsApi.runtime(applicationId);
      if (seq !== instanceSeq.current || !open) return;
      const list = runtime.instances ?? [];
      setInstances(list);
      const readableList = list.filter(instanceReadable);
      if (readableList.length === 1) setSelected(instanceIdOf(readableList[0]));
    } catch (err) {
      if (seq !== instanceSeq.current || !open) return;
      setInstancesError(err instanceof Error ? err.message : t('appsUi.logs.instancesFailed'));
    } finally {
      if (seq === instanceSeq.current) setInstancesLoading(false);
    }
  }, [applicationId, open, t]);

  useEffect(() => {
    if (open) void loadInstances();
    return () => {
      instanceSeq.current += 1;
      requestSeq.current += 1;
      abortRef.current?.abort();
    };
  }, [open, loadInstances]);

  const readLogs = useCallback(async (instanceId: string) => {
    if (!instanceId) return;
    const seq = ++requestSeq.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLogsLoading(true);
    setLogsError('');
    try {
      const result = await applicationsApi.logs(applicationId, { instanceId, tail: 240 }, { signal: controller.signal });
      if (seq !== requestSeq.current) return;
      setText(result.logs || '');
    } catch (err) {
      if (seq !== requestSeq.current) return;
      if (controller.signal.aborted) return;
      setLogsError(err instanceof Error ? err.message : t('appsUi.logs.loadFailed'));
    } finally {
      if (seq === requestSeq.current) setLogsLoading(false);
    }
  }, [applicationId, t]);

  useEffect(() => {
    if (!open) return;
    if (selected) {
      void readLogs(selected);
    } else {
      requestSeq.current += 1;
      abortRef.current?.abort();
      setText('');
      setLogsError('');
    }
  }, [open, selected, readLogs]);

  const loadingInstances = instancesLoading;

  return (
    <Dialog
      open={open}
      title={`${t('applicationsPage.logs')} - ${applicationName}`}
      description={t('appsUi.logs.description')}
      size="xl"
      onOpenChange={onOpenChange}
      footer={<Button variant="secondary" onClick={() => onOpenChange(false)}>{t('v3.common.close')}</Button>}
    >
      <div className="apps-logs" data-testid="application-logs-dialog">
        <div className="apps-logs__toolbar">
          <FormField label={t('appsUi.logs.instance')}>
            <Select
              value={selected}
              options={options}
              placeholder={t('appsUi.logs.selectInstance')}
              disabled={loadingInstances || !options.length}
              onChange={(event) => setSelected(event.target.value)}
            />
          </FormField>
          <Button
            size="sm"
            variant="secondary"
            icon={<RefreshCcw size={14} />}
            loading={loadingInstances}
            onClick={() => void loadInstances()}
          >
            {t('appsUi.logs.refreshInstances')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<RefreshCcw size={14} />}
            loading={logsLoading}
            disabled={!selected}
            onClick={() => void readLogs(selected)}
          >
            {t('v3.common.refresh')}
          </Button>
        </div>

        {instancesError ? (
          <InfoBar tone="danger" title={t('appsUi.logs.instancesFailed')}>
            <div className="apps-inline-error">
              <AppErrorText error={instancesError} />
              <Button size="sm" variant="secondary" onClick={() => void loadInstances()}>{t('v3.common.retry')}</Button>
            </div>
          </InfoBar>
        ) : null}

        {!instancesError && loadingInstances ? (
          <div className="apps-logs__skeleton" aria-busy="true" aria-label={t('v3.common.loading')}>
            <Skeleton height={36} />
            <Skeleton height={220} />
          </div>
        ) : null}

        {!instancesError && !loadingInstances && !readable.length ? (
          <EmptyState
            icon={<ScrollText size={20} />}
            title={t('appsUi.logs.noInstances')}
            description={t('appsUi.logs.noInstancesHint')}
            action={<Button size="sm" variant="secondary" icon={<RefreshCcw size={14} />} loading={loadingInstances} onClick={() => void loadInstances()}>{t('v3.common.refresh')}</Button>}
          />
        ) : null}

        {!instancesError && !loadingInstances && readable.length > 0 && !selected ? (
          <EmptyState
            compact
            icon={<ScrollText size={20} />}
            title={t('appsUi.logs.chooseInstance')}
            description={t('appsUi.logs.chooseInstanceHint')}
          />
        ) : null}

        {selected ? (
          <div className="apps-logs__output">
            <div className="apps-logs__output-head">
              <span className="apps-logs__output-title">{t('appsUi.logs.output')}</span>
            </div>
            {logsError ? (
              <InfoBar tone="danger" title={t('applicationsPage.logsFailed')}>
                <div className="apps-inline-error">
                  <AppErrorText error={logsError} />
                  <Button size="sm" variant="secondary" onClick={() => void readLogs(selected)}>{t('v3.common.retry')}</Button>
                </div>
              </InfoBar>
            ) : logsLoading && !text ? (
              <Skeleton height={220} />
            ) : (
              <pre className="apps-log-pre" aria-label={t('appsUi.logs.output')} tabIndex={0}>
                {text || t('appsUi.logs.empty')}
              </pre>
            )}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

export default ApplicationLogsDialog;
