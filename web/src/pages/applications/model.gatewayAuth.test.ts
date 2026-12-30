import { describe, expect, it } from 'vitest';
import type { ApplicationDto, ReverseProxyRule } from '@/types/applications';
import type { ConfigRecord, FacilityRouteDomain } from '@/types/facilityApps';
import {
  cloneFacilityDomain,
  cloneProxyRules,
  draftFromApplication,
  facilityDomainSaveInput,
  facilityRecordDraftFromRecord,
  facilitySaveInputFromDraft,
  makeFacilityDomain,
  makeProxyRule,
  saveInputFromDraft,
  validateApplicationDraft,
} from './model';

function facilityDomain(patch: Partial<FacilityRouteDomain> = {}): FacilityRouteDomain {
  return {
    ...makeFacilityDomain(),
    domain: 'shop.example.test',
    originServerIds: ['srv-1'],
    paths: [{ path: '/', ruleType: 'proxy_pass', sourceType: '', proxyUrl: 'http://127.0.0.1:8080' }],
    ...patch,
  };
}

function rule(patch: Partial<ReverseProxyRule> = {}): ReverseProxyRule {
  return {
    ...makeProxyRule(),
    domain: 'shop.example.test',
    targetPort: 8080,
    paths: [{ path: '/' }],
    ...patch,
  };
}

function application(rules: ReverseProxyRule[]): ApplicationDto {
  return {
    id: 'app-1',
    version: 1,
    kind: 'application',
    name: 'storefront',
    enabled: true,
    specYaml: 'name: storefront\nimage: nginx:1.28-alpine\n',
    deploymentMode: 'all',
    deploymentServers: [],
    reverseProxy: rules,
    generation: 1,
    specHash: 'sha',
    imageUpdateAvailable: false,
    jobId: 'panel-app-1',
    namespace: 'default',
    createdAt: '2026-12-29T00:00:00Z',
    updatedAt: '2026-12-29T00:00:00Z',
  };
}

describe('gateway-auth fields in reverse-proxy models', () => {
  it('defaults new facility domains and proxy rules to authentication off, version 1, 5-minute grace', () => {
    expect(makeFacilityDomain()).toMatchObject({
      authEnabled: false,
      authVer: 1,
      authStrictOffline: false,
    });
    expect(makeProxyRule()).toMatchObject({
      authEnabled: false,
      authVer: 1,
      authStrictOffline: false,
    });
  });

  it('round-trips loaded auth fields through facility cloning and save payloads', () => {
    const loaded = facilityDomain({
      authEnabled: true,
      authVer: 4,
      authStrictOffline: true,
    });
    const cloned = cloneFacilityDomain(loaded);
    expect(cloned).toMatchObject({ authEnabled: true, authVer: 4, authStrictOffline: true });

    const payload = facilityDomainSaveInput(cloned);
    expect(payload).toMatchObject({ authEnabled: true, authVer: 4, authStrictOffline: true });

    const bulk = facilitySaveInputFromDraft({
      deploymentServers: ['srv-1'],
      domains: [cloned],
    });
    expect(bulk.domains[0]).toMatchObject({ authEnabled: true, authVer: 4, authStrictOffline: true });
  });

  it('defaults missing auth fields from older payloads instead of dropping them on save', () => {
    const legacy = facilityDomain({ authEnabled: undefined, authVer: undefined, authStrictOffline: undefined });
    const cloned = cloneFacilityDomain(legacy);
    expect(cloned).toMatchObject({ authEnabled: false, authVer: 1, authStrictOffline: false });
  });

  it('round-trips auth fields through application rule cloning and the application save payload', () => {
    const loaded = rule({ authEnabled: true, authVer: 3, authStrictOffline: true });
    expect(cloneProxyRules([loaded])[0]).toMatchObject({
      authEnabled: true,
      authVer: 3,
      authStrictOffline: true,
    });

    const draft = draftFromApplication(application([loaded]));
    const input = saveInputFromDraft(draft);
    expect(input.reverseProxy[0]).toMatchObject({
      authEnabled: true,
      authVer: 3,
      authStrictOffline: true,
    });
  });

  it('keeps auth fields when seeding the facility record editor draft', () => {
    const record: ConfigRecord = {
      recordId: 'shop.example.test',
      kind: 'facility_domain',
      version: 7,
      domain: facilityDomain({ authEnabled: true, authVer: 5, authStrictOffline: true }),
      updatedAt: '2026-12-29T00:00:00Z',
    };
    expect(facilityRecordDraftFromRecord(record)).toMatchObject({
      authEnabled: true,
      authVer: 5,
      authStrictOffline: true,
    });
  });

  it('rejects platform authentication when HTTPS is disabled', () => {
    const draft = draftFromApplication(
      application([rule({ authEnabled: true, httpsEnabled: false, authStrictOffline: true })]),
    );
    draft.name = 'storefront';
    draft.image = 'nginx:1.28-alpine';
    const errors = validateApplicationDraft(draft);
    expect(errors.gatewayAuth).toBe('gatewayAuth.httpsRequired');
  });
});
