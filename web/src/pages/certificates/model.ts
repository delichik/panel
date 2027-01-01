import type { DomainCertificateDto, SelfSignedCertificateDto } from '@/types/certificates';
import type { KeyAssetDto } from '@/types/keyAssets';
import type { StatusTone } from '@/components/ui/statusTone';

/** Status text + tone shown beside the neutral type badge. */
export interface StatusView {
  labelKey: string;
  tone: StatusTone;
}

export type FieldErrors = Record<string, string>;

export function validateIssueCertificateForm(input: {
  name: string;
  domainId: string;
  coverage: string[];
}): FieldErrors {
  const errors: FieldErrors = {};
  if (!input.name.trim()) errors.name = 'certificatesPage.validationNameRequired';
  if (!input.domainId.trim()) errors.domainId = 'certificatesPage.validationDomainRequired';
  if (!input.coverage.some((item) => item.trim())) errors.coverage = 'certificatesPage.validationCoverageRequired';
  return errors;
}

export function validateSelfSignedForm(input: { name: string; commonName: string; caId?: string; requireCa?: boolean }): FieldErrors {
  const errors: FieldErrors = {};
  if (!input.name.trim()) errors.name = 'certificatesPage.validationNameRequired';
  if (!input.commonName.trim()) errors.commonName = 'certificatesPage.validationCommonNameRequired';
  if (input.requireCa && !(input.caId ?? '').trim()) errors.caId = 'certificatesPage.validationCaRequired';
  return errors;
}

export function validateKeyAssetForm(input: {
  name: string;
  commonName?: string;
  requireCommonName?: boolean;
  parentAssetId?: string;
  requireParent?: boolean;
}): FieldErrors {
  const errors: FieldErrors = {};
  if (!input.name.trim()) errors.name = 'certificatesPage.validationNameRequired';
  if (input.requireCommonName && !(input.commonName ?? '').trim()) errors.commonName = 'certificatesPage.validationCommonNameRequired';
  if (input.requireParent && !(input.parentAssetId ?? '').trim()) errors.parentAssetId = 'certificatesPage.validationCaRequired';
  return errors;
}

export function certificateTone(certificate: DomainCertificateDto) {
  if (certificate.status === 'failed') return 'danger';
  if (certificate.status === 'pending' || certificate.status === 'issuing') return 'info';
  if (isExpired(certificate.notAfter)) return 'danger';
  if (daysUntil(certificate.notAfter) <= 14) return 'warning';
  return 'success';
}

/** Renewal only makes sense once the current issuance attempt has settled. */
export function canRenewCertificate(certificate: DomainCertificateDto) {
  return certificate.status !== 'pending' && certificate.status !== 'issuing';
}

export function certificateState(certificate: DomainCertificateDto) {
  if (certificate.status === 'failed') return 'certificatesPage.statusFailed';
  if (certificate.status === 'pending') return 'certificatesPage.statusPending';
  if (certificate.status === 'issuing') return 'certificatesPage.statusIssuing';
  if (isExpired(certificate.notAfter)) return 'certificatesPage.statusExpired';
  if (daysUntil(certificate.notAfter) <= 14) return 'certificatesPage.statusExpiring';
  return 'certificatesPage.statusIssued';
}

export function selfSignedStatus(certificate: SelfSignedCertificateDto): StatusView {
  if (isExpired(certificate.notAfter)) return { labelKey: 'certificatesPage.statusExpired', tone: 'danger' };
  if (daysUntil(certificate.notAfter) <= 30) return { labelKey: 'certificatesPage.statusExpiring', tone: 'warning' };
  return { labelKey: 'certificatesPage.statusValid', tone: 'success' };
}

/** Expiry state of a key asset; SSH key pairs have no expiry date (null). */
export function assetExpiryStatus(asset: KeyAssetDto): StatusView | null {
  if (!asset.notAfter) return null;
  if (isExpired(asset.notAfter)) return { labelKey: 'certificatesPage.statusExpired', tone: 'danger' };
  if (daysUntil(asset.notAfter) <= 30) return { labelKey: 'certificatesPage.statusExpiring', tone: 'warning' };
  return { labelKey: 'certificatesPage.statusValid', tone: 'success' };
}

export function assetNoExpiryStatus(): StatusView {
  return { labelKey: 'certificatesPage.statusNoExpiry', tone: 'neutral' };
}

/** Whether any resource references the asset. */
export function assetUsageStatus(asset: KeyAssetDto): StatusView {
  return (asset.referenceCount ?? 0) > 0
    ? { labelKey: 'certificatesPage.statusReferenced', tone: 'info' }
    : { labelKey: 'certificatesPage.statusUnused', tone: 'neutral' };
}

export function daysUntil(value?: string) {
  if (!value) return Number.POSITIVE_INFINITY;
  return Math.ceil((new Date(value).getTime() - Date.now()) / 86400000);
}

function isExpired(value?: string) {
  return daysUntil(value) < 0;
}
