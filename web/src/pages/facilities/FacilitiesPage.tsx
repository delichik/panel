import { useLocation } from 'react-router-dom';
import { EmptyState } from '@/components/ui';
import { useI18n } from '@/i18n';
import { FacilityLayout } from './FacilityLayout';
import FacilityCatalog from './FacilityCatalog';
import { ReverseProxyFacility } from './ReverseProxyFacility';
import { NetworkProbeFacility } from './NetworkProbeFacility';
import { MetricsFacility } from './MetricsFacility';
import { StorageShareFacility } from './StorageShareFacility';
import './facilities.css';

export const FACILITY_KINDS = ['reverse-proxy', 'storage-share', 'network-probe', 'metrics'] as const;
export type FacilityKind = (typeof FACILITY_KINDS)[number];

interface ParsedRoute {
  kind: string | null;
  configure: boolean;
}

/** Parse `/applications/facility-apps[/:kind[/config]]` without relying on nested route params. */
export function parseFacilityRoute(pathname: string): ParsedRoute {
  const match = /^\/applications\/facility-apps(?:\/([^/]+))?(?:\/(config))?\/?$/.exec(pathname);
  return { kind: match?.[1] ? decodeURIComponent(match[1]) : null, configure: Boolean(match?.[2]) };
}

export default function FacilitiesPage() {
  const { pathname } = useLocation();
  const { t } = useI18n();
  const { kind, configure } = parseFacilityRoute(pathname);

  if (!kind) return <FacilityCatalog />;

  if (kind === 'reverse-proxy') return <ReverseProxyFacility configure={configure} />;
  if (kind === 'network-probe') return <NetworkProbeFacility configure={configure} />;
  if (kind === 'metrics') return <MetricsFacility configure={configure} />;
  if (kind === 'storage-share') return <StorageShareFacility configure={configure} />;

  return (
    <FacilityLayout title={t('applicationsPage.facilityUnavailable')} description={t('applicationsPage.facilityUnavailableDescription', { kind })}>
      <EmptyState
        icon={<span aria-hidden="true">?</span>}
        title={t('applicationsPage.facilityUnavailable')}
        description={t('applicationsPage.facilityUnavailableDescription', { kind })}
      />
    </FacilityLayout>
  );
}
