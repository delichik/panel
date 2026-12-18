import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from '@/icons';
import { Button, EmptyState, Skeleton } from '@/components/ui';
import { Page, PageBody, PageHeader } from '@/components/layout/Page';
import { settingsApi } from '@/api/settings';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import type { RuntimeSettings } from '@/types/settings';
import { SettingsCard, SettingsSection } from '@/pages/settings/SettingsPrimitives';
import BackupSettingsSection, {
  type BackupSettingsSectionHandle,
} from '@/pages/settings/components/BackupSettingsSection';
import '@/pages/settings/settings.css';

/**
 * Backups page: hosts the unified backup partition (policy auto-save, backup
 * repository, restore from record / uploaded archive). Full parity with the
 * legacy `/backups` page, including permission-gated runtime loading.
 */
export default function BackupsPage() {
  const { t } = useI18n();
  const session = useSessionStore();
  const [runtime, setRuntime] = useState<RuntimeSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const requestSeq = useRef(0);
  const sectionRef = useRef<BackupSettingsSectionHandle | null>(null);
  const canReadRuntime = !session.ready || session.can('settings.view');

  const load = useCallback(async (): Promise<RuntimeSettings | null> => {
    if (!canReadRuntime) {
      setError('');
      setLoading(false);
      return null;
    }
    const token = ++requestSeq.current;
    setLoading(true);
    setError('');
    try {
      const next = await settingsApi.runtime();
      if (token !== requestSeq.current) return null;
      setRuntime(next);
      return next;
    } catch (err) {
      if (token !== requestSeq.current) return null;
      setError(err instanceof Error && err.message ? err.message : t('common.loadFailed'));
      return null;
    } finally {
      if (token === requestSeq.current) setLoading(false);
    }
  }, [canReadRuntime, t]);

  async function refresh() {
    const next = await load();
    if (next) sectionRef.current?.reload(next.backup);
    else if (!canReadRuntime) sectionRef.current?.reload();
  }

  useEffect(() => {
    void load();
    return () => {
      requestSeq.current += 1;
      sectionRef.current?.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Page width="form" className="backups-page">
      <PageHeader
        title={t('routes.backups.title')}
        description={t('routes.backups.description')}
        actions={
          <Button
            size="sm"
            variant="secondary"
            icon={<RefreshCw size={14} aria-hidden="true" />}
            loading={loading}
            onClick={() => void refresh()}
          >
            {t('common.refresh')}
          </Button>
        }
      />
      <PageBody>
        {canReadRuntime && loading && !runtime ? (
          <div className="settings-stack" aria-busy="true">
            <SettingsSection title={t('settingsPage.backupPolicyTitle')}>
              <SettingsCard
                title={t('settingsPage.backupEncryptionPassword')}
                control={<Skeleton className="settings-input" />}
              />
              <SettingsCard
                title={t('settingsPage.backupSystemScheduled')}
                control={<Skeleton className="ui-skeleton--switch" />}
              />
            </SettingsSection>
          </div>
        ) : canReadRuntime && error && !runtime ? (
          <EmptyState
            icon={<RefreshCw size={22} aria-hidden="true" />}
            title={t('common.loadFailed')}
            description={error}
            action={
              <Button size="sm" loading={loading} onClick={() => void load()}>
                {t('common.retry')}
              </Button>
            }
          />
        ) : (
          <BackupSettingsSection
            ref={sectionRef}
            backupSettings={runtime?.backup}
            onUpdated={(next) => setRuntime(next)}
          />
        )}
      </PageBody>
    </Page>
  );
}
