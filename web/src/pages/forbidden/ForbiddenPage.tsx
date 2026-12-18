import { useNavigate } from 'react-router-dom';
import { ShieldOff } from '@/icons';
import { Page, PageBody, PageHeader } from '@/components/layout/Page';
import { Button, EmptyState } from '@/components/ui';
import { useI18n } from '@/i18n';

/** In-route 403 shown inside the authenticated shell (UI-SHELL permission outcome). */
export default function ForbiddenPage() {
  const { t } = useI18n();
  const navigate = useNavigate();

  return (
    <Page>
      <PageHeader title={t('routes.forbidden.title')} />
      <PageBody>
        <EmptyState
          icon={<ShieldOff />}
          title={t('forbidden.title')}
          description={t('forbidden.description')}
          action={
            <Button variant="primary" onClick={() => void navigate('/overview')}>
              {t('forbidden.back')}
            </Button>
          }
        />
      </PageBody>
    </Page>
  );
}
