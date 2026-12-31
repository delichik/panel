import { describe, expect, it, vi } from 'vitest';
import {
  assetExpiryStatus,
  assetUsageStatus,
  certificateState,
  certificateTone,
  selfSignedStatus,
  validateIssueCertificateForm,
  validateKeyAssetForm,
  validateSelfSignedForm,
} from './model';
import type { DomainCertificateDto, SelfSignedCertificateDto } from '@/types/certificates';
import type { KeyAssetDto } from '@/types/keyAssets';

const baseCert: DomainCertificateDto = {
  id: 'cert-1',
  name: 'cert',
  domainId: 'domain-1',
  domain: 'example.com',
  prefix: '',
  scope: 'single',
  domains: ['example.com'],
  issuer: 'letsencrypt',
  status: 'issued',
  autoRenew: true,
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-01T00:00:00.000Z',
};

const baseAsset: KeyAssetDto = {
  id: 'asset-1',
  type: 'tls_certificate',
  name: 'asset',
  algorithm: 'ed25519',
  dnsNames: [],
  ipAddresses: [],
  fingerprint: 'SHA256:test',
  hasCertificate: true,
  hasPrivateKey: true,
  hasPublicKey: false,
  downloadKinds: [],
  childCount: 0,
  referenceCount: 0,
  references: [],
  canReissue: true,
  canRegenerate: false,
  canDelete: true,
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-01T00:00:00.000Z',
};

const baseSelf: SelfSignedCertificateDto = {
  id: 'self-1',
  kind: 'ca',
  name: 'self',
  commonName: 'cn',
  dnsNames: [],
  ipAddresses: [],
  fingerprint: 'SHA256:test',
  notBefore: '2026-07-01T00:00:00.000Z',
  notAfter: '2031-07-01T00:00:00.000Z',
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-01T00:00:00.000Z',
};

describe('certificate page model', () => {
  it('marks failed certificates as dangerous before date checks', () => {
    const cert = { ...baseCert, status: 'failed', notAfter: '2027-01-01T00:00:00.000Z' };
    expect(certificateTone(cert)).toBe('danger');
    expect(certificateState(cert)).toBe('certificatesPage.statusFailed');
  });

  it('separates expired and expiring certificates', () => {
    vi.setSystemTime(new Date('2026-07-21T00:00:00.000Z'));
    expect(certificateState({ ...baseCert, notAfter: '2026-07-20T00:00:00.000Z' })).toBe('certificatesPage.statusExpired');
    expect(certificateTone({ ...baseCert, notAfter: '2026-07-30T00:00:00.000Z' })).toBe('warning');
    vi.useRealTimers();
  });

  it('reports key asset usage separately from its type', () => {
    expect(assetUsageStatus({ ...baseAsset, canDelete: false, referenceCount: 1 })).toEqual({
      labelKey: 'certificatesPage.statusReferenced',
      tone: 'info',
    });
    expect(assetUsageStatus(baseAsset)).toEqual({
      labelKey: 'certificatesPage.statusUnused',
      tone: 'neutral',
    });
  });

  it('derives expiry states for self-signed certificates and key assets', () => {
    vi.setSystemTime(new Date('2026-07-21T00:00:00.000Z'));
    expect(selfSignedStatus({ ...baseSelf, notAfter: '2026-07-20T00:00:00.000Z' })).toEqual({
      labelKey: 'certificatesPage.statusExpired',
      tone: 'danger',
    });
    expect(selfSignedStatus({ ...baseSelf, notAfter: '2026-07-30T00:00:00.000Z' })).toEqual({
      labelKey: 'certificatesPage.statusExpiring',
      tone: 'warning',
    });
    expect(selfSignedStatus({ ...baseSelf, kind: 'leaf' })).toEqual({
      labelKey: 'certificatesPage.statusValid',
      tone: 'success',
    });
    expect(assetExpiryStatus({ ...baseAsset, notAfter: '2026-07-20T00:00:00.000Z' })).toEqual({
      labelKey: 'certificatesPage.statusExpired',
      tone: 'danger',
    });
    expect(assetExpiryStatus(baseAsset)).toBeNull();
    vi.useRealTimers();
  });

  it('validates issue, self-signed, and key asset required fields locally', () => {
    expect(validateIssueCertificateForm({ name: '', domainId: '', coverage: [] })).toEqual({
      name: 'certificatesPage.validationNameRequired',
      domainId: 'certificatesPage.validationDomainRequired',
      coverage: 'certificatesPage.validationCoverageRequired',
    });
    expect(validateIssueCertificateForm({ name: 'web', domainId: 'd1', coverage: ['example.com'] })).toEqual({});
    expect(validateSelfSignedForm({ name: '', commonName: '', requireCa: true, caId: '' })).toEqual({
      name: 'certificatesPage.validationNameRequired',
      commonName: 'certificatesPage.validationCommonNameRequired',
      caId: 'certificatesPage.validationCaRequired',
    });
    expect(validateKeyAssetForm({ name: 'ssh', requireCommonName: false })).toEqual({});
    expect(validateKeyAssetForm({ name: '', commonName: '', requireCommonName: true, requireParent: true, parentAssetId: '' })).toEqual({
      name: 'certificatesPage.validationNameRequired',
      commonName: 'certificatesPage.validationCommonNameRequired',
      parentAssetId: 'certificatesPage.validationCaRequired',
    });
  });
});
