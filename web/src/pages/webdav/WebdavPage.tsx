import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from '@/icons';
import { Button, EmptyState, Skeleton } from '@/components/ui';
import { Page, PageBody, PageHeader } from '@/components/layout/Page';
import { settingsApi } from '@/api/settings';
import { useI18n } from '@/i18n';
import type { RuntimeSettings } from '@/types/settings';
import WebDAVSettingsSection, {
  type WebDAVSettingsSectionHandle,
} from '@/pages/settings/components/WebDAVSettingsSection';
import { SettingsCard, SettingsSection } from '@/pages/settings/SettingsPrimitives';
import '@/pages/settings/settings.css';

/**
 * Independent read-only WebDAV page. Loads the runtime settings and hosts the
 * shared WebDAV partition; the section owns its auto-save controller.
 */
export default function WebdavPage() {
  const { t } = useI18n();
  const [runtime, setRuntime] = useState<RuntimeSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const requestSeq = useRef(0);
  const sectionRef = useRef<WebDAVSettingsSectionHandle | null>(null);

  const load = useCallback(async (): Promise<RuntimeSettings | null> => {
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
  }, [t]);

  async function refresh() {
    const next = await load();
    if (next) sectionRef.current?.reload(next.webdav);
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
    <Page width="form" className="webdav-page">
      <PageHeader
        title={t('routes.webdav.title')}
        description={t('routes.webdav.description')}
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
        {loading && !runtime ? (
          <div className="settings-stack" aria-busy="true">
            <SettingsSection title={t('settingsPage.webdav.serviceTitle')}>
              <SettingsCard title={t('settingsPage.webdav.enabled')} control={<Skeleton className="ui-skeleton--switch" />} />
              <SettingsCard title={t('settingsPage.webdav.endpoint')} control={<Skeleton className="settings-input" />} />
            </SettingsSection>
          </div>
        ) : error && !runtime ? (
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
          <WebDAVSettingsSection
            ref={sectionRef}
            webdavSettings={runtime?.webdav}
            onUpdated={(next) => setRuntime(next)}
          />
        )}
      </PageBody>
    </Page>
  );
}
