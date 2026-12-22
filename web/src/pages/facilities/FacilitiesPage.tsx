import { useEffect, useRef, useState } from 'react';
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
  const isKnownKind = Boolean(kind && (FACILITY_KINDS as readonly string[]).includes(kind));

  const [catalogRefreshToken, setCatalogRefreshToken] = useState(0);
  const previousKindRef = useRef<string | null>(kind);

  useEffect(() => {
    const previous = previousKindRef.current;
    previousKindRef.current = kind;
    if (previous && (FACILITY_KINDS as readonly string[]).includes(previous) && !kind) {
      setCatalogRefreshToken((value) => value + 1);
    }
  }, [kind]);

  if (!kind) return <FacilityCatalog refreshToken={catalogRefreshToken} />;

  if (isKnownKind) {
    const overlay =
      kind === 'reverse-proxy' ? (
        <ReverseProxyFacility configure={configure} />
      ) : kind === 'network-probe' ? (
        <NetworkProbeFacility configure={configure} />
      ) : kind === 'metrics' ? (
        <MetricsFacility configure={configure} />
      ) : (
        <StorageShareFacility configure={configure} />
      );
    return (
      <>
        <FacilityCatalog refreshToken={catalogRefreshToken} />
        {overlay}
      </>
    );
  }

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
