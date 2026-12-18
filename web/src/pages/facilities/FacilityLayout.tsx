import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft } from '@/icons';
import { Button } from '@/components/ui';
import { Page, PageBody, PageHeader } from '@/components/layout/Page';
import { useI18n } from '@/i18n';

export interface FacilityLayoutProps {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  /** When true the body becomes a flex column and children own their scroll. */
  fill?: boolean;
  backTo?: string;
  onBack?: () => void;
}

/** Shared page frame for facility detail/config pages. */
export function FacilityLayout({ title, description, actions, children, fill, backTo = '/applications/facility-apps', onBack }: FacilityLayoutProps) {
  const { t } = useI18n();
  const navigate = useNavigate();
  return (
    <Page className="fac-page">
      <PageHeader
        title={title}
        description={description}
        back={
          <Button
            size="sm"
            variant="ghost"
            icon={<ArrowLeft aria-hidden="true" />}
            onClick={() => {
              if (onBack) onBack();
              else navigate(backTo);
            }}
            aria-label={t('facilitiesPage.backToCatalog')}
          >
            {t('common.back')}
          </Button>
        }
        actions={actions}
      />
      <PageBody fill={fill} className="fac-body">
        {children}
      </PageBody>
    </Page>
  );
}
