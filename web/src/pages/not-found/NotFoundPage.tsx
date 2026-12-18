import { useNavigate } from 'react-router-dom';
import { Compass } from '@/icons';
import { Page, PageBody, PageHeader } from '@/components/layout/Page';
import { Button, EmptyState } from '@/components/ui';
import { useI18n } from '@/i18n';

/** In-route 404 shown for unknown paths inside the authenticated shell. */
export default function NotFoundPage() {
  const { t } = useI18n();
  const navigate = useNavigate();

  return (
    <Page>
      <PageHeader
        title={t('routes.notFound.title')}
        description={t('routes.notFound.description')}
      />
      <PageBody>
        <EmptyState
          icon={<Compass />}
          title={t('routes.notFound.emptyTitle')}
          description={t('routes.notFound.emptyDescription')}
          action={
            <Button variant="primary" onClick={() => navigate('/overview')}>
              {t('routes.notFound.backToOverview')}
            </Button>
          }
        />
      </PageBody>
    </Page>
  );
}
