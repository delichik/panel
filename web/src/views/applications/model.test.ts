import { describe, expect, it } from 'vitest';
import { reactive } from 'vue';
import {
  applicationFileMountOptions,
  applicationNodeCounts,
  applicationRuntimePollDelay,
  applicationStatus,
  applicationPlanningError,
  cloneFacilityDomain,
  cloneFacilityDomains,
  cloneFacilityPath,
  cloneProxyPath,
  cloneProxyRules,
  diffApplications,
  diffFacility,
  diffFacilityRecord,
  domainClientMaxBodySize,
  domainHstsMode,
  domainHttpPortMode,
  domainTransportSwitches,
  draftFromApplication,
  effectiveDomainTransport,
  facilityDraftFromConfig,
  facilityDomainSaveInput,
  facilityRecordDraftFromRecord,
  facilitySaveInputFromDraft,
  formatCustomDirectives,
  hstsEnabledFromMode,
  instanceOperationStatus,
  isValidDomainClientMaxBodySize,
  isValidDomainHstsMode,
  isValidDomainHttpPortMode,
  isValidImageUpdateIntervalSeconds,
  isValidNginxClientMaxBodySize,
  makeFacilityDomain,
  makeFacilityPath,
  makeKeyValueRow,
  makeNewFacilityDomainRecord,
  makePortRow,
  makeProxyRule,
  normalizeImageUpdateIntervalSeconds,
  normalizedCustomDirectives,
  panelFileMountOptions,
  parseCustomDirectivesText,
  saveInputFromDraft,
  shouldPollApplicationRuntime,
  specYamlFromDraft,
  statusTone,
  validateApplicationDraft,
  validateCustomDirectives,
  validateCustomDirectiveLine,
  validateFileName,
  validateFacilityDraft,
  validateFacilityDomainFields,
  validateFacilityPathFields,
  validateFacilityRecordDraft,
} from './model';
import type { ApplicationDto } from '@/types/applications';
import type { ConfigRecord, ReverseProxyConfig } from '@/types/facilityApps';

const app = {
  id: 'app-1',
  version: 1,
  kind: 'application',
  name: 'api',
  enabled: true,
  specYaml: 'name: api\nimage: nginx\nports:\n  - label: http\n    to: 8080\n',
  deploymentMode: 'selected',
  deploymentServers: ['srv-1'],
  reverseProxy: [{ domain: 'api.example.test', targetPort: 8080, originServerIds: ['srv-1'], anyAccess: { enabled: false }, paths: [{ path: '/' }] }],
  generation: 1,
  specHash: 'hash',
  imageUpdateAvailable: false,
  jobId: 'job',
  namespace: 'default',
  createdAt: '',
  updatedAt: '',
} satisfies ApplicationDto;

describe('application editor model', () => {
  it('keeps application primary status as enable/disable while planning errors stay separate', () => {
    const planningError = { code: 'application_file_name_invalid', message: 'Invalid file name', retryable: false, operationId: 'plan-1', occurredAt: '', configVersion: 1 };
    const snapshot = { ...app, runtimeStatus: 'running', planningError };
    expect(applicationStatus(snapshot)).toBe('enabled');
    expect(statusTone('planning_failed')).toBe('danger');
    const runtime = { applicationId: app.id, runtimeId: 'runtime-1', status: 'running', instances: [], observedAt: '', planningError };
    expect(shouldPollApplicationRuntime(runtime)).toBe(true);
    expect(applicationPlanningError(snapshot, { ...runtime, planningError: undefined })).toBeUndefined();
    expect(applicationStatus({ ...app, enabled: false })).toBe('disabled');
  });

  it('surfaces automatic result verification on node operations without changing app primary status', () => {
    const operation = { id: 'job-1', applicationId: app.id, type: 'apply', status: 'running', errorClass: 'uncertainty', generation: 1, createdAt: '', updatedAt: '' };
    const runtime = {
      applicationId: app.id,
      runtimeId: 'runtime-1',
      status: 'deploying',
      instances: [{ instanceId: 'inst-1', serverId: 'srv-1', status: 'pending', operation }],
      observedAt: '',
      deployingInstanceCount: 1,
    };
    expect(applicationStatus(app, runtime)).toBe('enabled');
    expect(instanceOperationStatus(runtime.instances[0])).toBe('result_unknown');
    expect(statusTone('result_unknown')).toBe('warning');
    expect(shouldPollApplicationRuntime(runtime)).toBe(true);
    expect(instanceOperationStatus({ operation: { ...operation, errorClass: '' } })).toBe('running');
    const monitoring = { operation: { ...operation, stage: 'ensure_image', errorCode: 'execution_monitoring' } };
    expect(instanceOperationStatus(monitoring)).toBe('running');
  });

  it('offers application files by stable name and preserves a missing legacy reference', () => {
    expect(applicationFileMountOptions([{ name: 'app.conf' }, { name: 'public' }])).toEqual([
      { label: 'app.conf', value: 'app.conf' },
      { label: 'public', value: 'public' },
    ]);
    expect(applicationFileMountOptions([{ name: 'app.conf' }], 'deleted.conf', (name) => `${name} (missing)`)).toEqual([
      { label: 'deleted.conf (missing)', value: 'deleted.conf', disabled: true },
      { label: 'app.conf', value: 'app.conf' },
    ]);
    expect(applicationFileMountOptions([{ name: 'app.conf' }], 'app.conf')).toHaveLength(1);
  });

  it('offers catalogued Seamark files by stable source and preserves a missing reference', () => {
    const files = [{ name: 'deploy-key', kind: 'private_key', resourceType: 'key_asset', source: 'key_asset:key-1:private_key' }];
    expect(panelFileMountOptions(files, '', (file) => `${file.name} / ${file.kind}`)).toEqual([
      { label: 'deploy-key / private_key', value: 'key_asset:key-1:private_key' },
    ]);
    expect(panelFileMountOptions(files, 'certificate:gone:certificate', undefined, (source) => `${source} (missing)`)).toEqual([
      { label: 'certificate:gone:certificate (missing)', value: 'certificate:gone:certificate', disabled: true },
      { label: 'deploy-key', value: 'key_asset:key-1:private_key' },
    ]);
  });

  it('keeps reconcile-stopped apps enabled in the primary badge', () => {
    expect(applicationStatus({ ...app, reconcileStopped: true })).toBe('enabled');
    expect(statusTone('attention')).toBe('warning');
    expect(applicationStatus({ ...app, reconcileStopped: false, enabled: false })).toBe('disabled');
  });

  // UI-APP-002: runtime polling follows any active per-node job.
  it('polls while any instance operation is active and ignores app-level operation alone', () => {
    const idle = { applicationId: 'app-1', runtimeId: 'runtime-1', status: 'failed_retryable', instances: [], observedAt: '' };
    expect(applicationStatus(app, idle)).toBe('enabled');
    expect(shouldPollApplicationRuntime(idle)).toBe(false);
    expect(shouldPollApplicationRuntime({
      ...idle,
      status: 'deployed',
      operation: { id: 'job-1', applicationId: 'app-1', type: 'apply', status: 'running', generation: 2, createdAt: '', updatedAt: '' },
    })).toBe(false);
    expect(shouldPollApplicationRuntime({
      ...idle,
      status: 'deployed',
      instances: [{ instanceId: 'inst-1', serverId: 'srv-1', status: 'pending', operation: { id: 'job-1', applicationId: 'app-1', type: 'apply', status: 'running', generation: 2, createdAt: '', updatedAt: '' } }],
    })).toBe(true);
    expect(shouldPollApplicationRuntime({
      ...idle,
      status: 'deploying',
      instances: [{ instanceId: 'inst-1', serverId: 'srv-1', status: 'running', operation: { id: 'job-1', applicationId: 'app-1', type: 'apply', status: 'succeeded', generation: 2, createdAt: '', updatedAt: '' } }],
    })).toBe(false);
  });

  it('backs off runtime polling until the earliest instance retry without exceeding 30 seconds', () => {
    const runtime = {
      applicationId: 'app-1',
      runtimeId: 'runtime-1',
      status: 'failed_retryable',
      observedAt: '',
      instances: [{
        instanceId: 'inst-1',
        serverId: 'srv-1',
        status: 'failed',
        operation: { id: 'job-1', applicationId: 'app-1', type: 'apply', status: 'failed_retryable', generation: 2, nextRunAt: '2026-09-11T00:00:20.000Z', createdAt: '', updatedAt: '' },
      }],
    };
    expect(applicationRuntimePollDelay(runtime, Date.parse('2026-09-11T00:00:00.000Z'))).toBe(20250);
    expect(applicationRuntimePollDelay({
      ...runtime,
      instances: [{
        ...runtime.instances[0],
        operation: { ...runtime.instances[0].operation!, nextRunAt: '2026-09-11T00:02:00.000Z' },
      }],
    }, Date.parse('2026-09-11T00:00:00.000Z'))).toBe(30000);
  });

  it('prefers runtime node counts over summary fields when both are present', () => {
    const summary = { ...app, healthyInstanceCount: 1, abnormalInstanceCount: 2, deployingInstanceCount: 3 };
    expect(applicationNodeCounts(summary)).toEqual({ healthy: 1, abnormal: 2, deploying: 3 });
    expect(applicationNodeCounts(summary, {
      applicationId: app.id,
      runtimeId: 'runtime-1',
      status: 'running',
      observedAt: '',
      instances: [],
      healthyInstanceCount: 4,
      abnormalInstanceCount: 0,
      deployingInstanceCount: 1,
    })).toEqual({ healthy: 4, abnormal: 0, deploying: 1 });
  });

  it('builds save input from structured editor draft without storing display text', () => {
    const draft = draftFromApplication(app);
    draft.env.push(makeKeyValueRow('PORT', '8080'));

    const input = saveInputFromDraft(draft);

    expect(input.name).toBe('api');
    expect(input.deploymentServers).toEqual(['srv-1']);
    expect(input.reverseProxy[0].domain).toBe('api.example.test');
    expect(input.specYaml).toContain('PORT: "8080"');
  });

  it('defaults legacy ports to TCP without firewall management and omits both defaults when saved', () => {
    const draft = draftFromApplication(app);

    expect(draft.ports[0]).toMatchObject({ protocol: 'tcp', openFirewall: false });
    draft.ports[0].staticPort = '8080';
    const yaml = specYamlFromDraft(draft);
    expect(yaml).not.toContain('protocol:');
    expect(yaml).not.toContain('openFirewall:');
    expect(makePortRow()).toMatchObject({ protocol: 'tcp', openFirewall: false });
  });

  it('serializes UDP and Seamark-managed firewall access for a static host port', () => {
    const draft = draftFromApplication(app);
    Object.assign(draft.ports[0], { staticPort: '8080', protocol: 'udp', openFirewall: true });

    const yaml = specYamlFromDraft(draft);
    expect(yaml).toContain('static: 8080');
    expect(yaml).toContain('protocol: udp');
    expect(yaml).toContain('openFirewall: true');
  });

  it('requires a static host port before firewall management can be enabled', () => {
    const draft = draftFromApplication(app);
    draft.ports[0].openFirewall = true;

    expect(validateApplicationDraft(draft).ports).toBe('applicationsPage.validationFirewallStaticPort');
    expect(specYamlFromDraft(draft)).not.toContain('openFirewall:');
  });

  it('reports no pending changes for a freshly opened editor', () => {
    const draft = draftFromApplication(app);
    expect(diffApplications(app, draft)).toEqual({ added: 0, changed: 0, removed: 0, warnings: 0 });
  });

  it('ignores YAML formatting differences when comparing the saved app', () => {
    const formatted = { ...app, specYaml: 'name: api\n\nimage: nginx\n\nports:\n  - label: http\n    to: 8080\n\n' };
    const draft = draftFromApplication(formatted);
    expect(diffApplications(formatted, draft)).toEqual({ added: 0, changed: 0, removed: 0, warnings: 0 });
  });

  it('reports a change when a route option is edited', () => {
    const draft = draftFromApplication(app);
    draft.reverseProxy[0].paths[0].options!.gzipMode = 'off';
    expect(diffApplications(app, draft).changed).toBe(1);
  });

  it('reports changes including forced disable when the last deployment server is removed', () => {
    const multiApp = { ...app, deploymentServers: ['srv-1', 'srv-2'] };
    const multiDraft = draftFromApplication(multiApp);
    multiDraft.deploymentServers = ['srv-1'];
    expect(diffApplications(multiApp, multiDraft).changed).toBe(1);

    const draft = draftFromApplication(app);
    draft.deploymentServers = [];
    // Removing the last deployment node reports a diff change and forces enabled -> false.
    expect(diffApplications(app, draft).changed).toBe(1);
    expect(saveInputFromDraft(draft).enabled).toBe(false);
    expect(validateApplicationDraft(draft).deploymentServers).toBeUndefined();
  });

  it('forces enabled to false when loading a zero-node selected application', () => {
    const zeroNodeApp = { ...app, enabled: true, deploymentMode: 'selected' as const, deploymentServers: [] };
    const draft = draftFromApplication(zeroNodeApp);
    expect(draft.enabled).toBe(false);
    expect(saveInputFromDraft(draft).enabled).toBe(false);
  });

  it('preserves uncovered spec fields like capAdd through structured edits', () => {
    const withCap = {
      ...app,
      specYaml: 'name: api\nimage: nginx\ncapAdd:\n  - NET_ADMIN\n  - SYS_PTRACE\nresources:\n  memoryMb: 256\n  limits:\n    cpus: "1.5"\n',
    };
    const draft = draftFromApplication(withCap);
    draft.image = 'nginx:2';

    const yaml = specYamlFromDraft(draft);
    expect(yaml).toContain('NET_ADMIN');
    expect(yaml).toContain('SYS_PTRACE');
    expect(yaml).toContain('memoryMb: 256');
    expect(yaml).toContain('cpus:');
    expect(yaml).toContain('1.5');
    expect(yaml).toContain('image: nginx:2');

    const input = saveInputFromDraft(draft);
    expect(input.specYaml).toContain('NET_ADMIN');
    expect(input.specYaml).toContain('SYS_PTRACE');
  });

  it('reports no pending changes when uncovered spec fields are preserved', () => {
    const withCap = { ...app, specYaml: 'name: api\nimage: nginx\ncapAdd:\n  - NET_ADMIN\n' };
    const draft = draftFromApplication(withCap);
    expect(diffApplications(withCap, draft)).toEqual({ added: 0, changed: 0, removed: 0, warnings: 0 });
  });

  it('rejects non-numeric or negative CPU and memory values', () => {
    const draft = draftFromApplication(app);
    draft.cpu = 'fast';
    draft.memoryMb = 'lots';
    const errors = validateApplicationDraft(draft);
    expect(errors.cpu).toBe('applicationsPage.validationNumber');
    expect(errors.memoryMb).toBe('applicationsPage.validationNumber');

    draft.cpu = '-1';
    draft.memoryMb = '-64';
    const negativeErrors = validateApplicationDraft(draft);
    expect(negativeErrors.cpu).toBe('applicationsPage.validationNumber');
    expect(negativeErrors.memoryMb).toBe('applicationsPage.validationNumber');
  });

  it('treats blank and zero CPU/memory as unlimited without pending changes', () => {
    const unlimitedApp = {
      ...app,
      specYaml: 'name: api\nimage: nginx\nresources:\n  cpu: 0\n  memoryMb: 0\n',
    };
    const draft = draftFromApplication(unlimitedApp);
    expect(draft.cpu).toBe('');
    expect(draft.memoryMb).toBe('');
    expect(diffApplications(unlimitedApp, draft)).toEqual({ added: 0, changed: 0, removed: 0, warnings: 0 });
    expect(specYamlFromDraft(draft)).not.toContain('resources:');

    draft.cpu = '0';
    draft.memoryMb = '0';
    expect(validateApplicationDraft(draft)).toEqual({});
    expect(specYamlFromDraft(draft)).not.toContain('resources:');
  });

  it('round-trips entrypoint and workdir and omits them when cleared', () => {
    const withExec = {
      ...app,
      specYaml: 'name: api\nimage: nginx\nentrypoint:\n  - /bin/sh\n  - -c\nworkdir: /app\n',
    };
    const draft = draftFromApplication(withExec);
    expect(draft.entrypointRows.map((row) => row.value)).toEqual(['/bin/sh', '-c']);
    expect(draft.workdir).toBe('/app');
    expect(diffApplications(withExec, draft)).toEqual({ added: 0, changed: 0, removed: 0, warnings: 0 });

    const yaml = specYamlFromDraft(draft);
    expect(yaml).toContain('entrypoint:');
    expect(yaml).toContain('- /bin/sh');
    expect(yaml).toContain('workdir: /app');

    draft.entrypointRows = [];
    draft.workdir = '';
    const clearedYaml = specYamlFromDraft(draft);
    expect(clearedYaml).not.toContain('entrypoint');
    expect(clearedYaml).not.toContain('workdir');
  });

  it('validates workdir as an absolute Linux path when provided', () => {
    const draft = draftFromApplication(app);
    draft.workdir = 'relative/path';
    expect(validateApplicationDraft(draft).workdir).toBe('applicationsPage.validationWorkdir');

    draft.workdir = '/srv/app';
    expect(validateApplicationDraft(draft).workdir).toBeUndefined();

    draft.workdir = '';
    expect(validateApplicationDraft(draft).workdir).toBeUndefined();
  });

  it('validates application file names like the backend', () => {
    expect(validateFileName('config.yaml')).toBeNull();
    expect(validateFileName('../secret')).toBe('applicationsPage.validationFileName');
    expect(validateFileName('a/b')).toBe('applicationsPage.validationFileName');
    expect(validateFileName('a\\b')).toBe('applicationsPage.validationFileName');
    expect(validateFileName('bad\u0000name')).toBe('applicationsPage.validationFileName');
    expect(validateFileName('')).toBe('applicationsPage.validationFileName');
  });

  it('starts create drafts blank without sample defaults', () => {
    const draft = draftFromApplication();
    expect(draft.name).toBe('');
    expect(draft.image).toBe('');
    expect(draft.ports).toEqual([]);
    expect(draft.entrypointRows).toEqual([]);
    expect(draft.commandRows).toEqual([]);
    expect(draft.workdir).toBe('');
    expect(draft.cpu).toBe('');
    expect(draft.memoryMb).toBe('');
    expect(draft.env).toEqual([]);
    expect(draft.mounts).toEqual([]);
    expect(draft.reverseProxy).toEqual([]);

    const yaml = specYamlFromDraft(draft);
    expect(yaml).not.toContain('nginx');
    expect(yaml).not.toContain('name: web');
  });

  it('keeps dialog drafts independent until saved', () => {
    const domain = makeFacilityDomain();
    domain.domain = 'static.example.test';
    const draftCopy = cloneFacilityDomains([domain])[0];
    draftCopy.domain = 'changed.example.test';

    expect(domain.domain).toBe('static.example.test');
    expect(draftCopy.domain).toBe('changed.example.test');
  });

  it('preserves AnyAccess relay servers when cloning rules and domains', () => {
    const rule = cloneProxyRules([{ domain: 'api.example.test', targetPort: 8080, originServerIds: ['srv-1'], anyAccess: { enabled: true, strategy: 'round_robin', relayServerIds: ['srv-2'] }, paths: [{ path: '/' }] }])[0];
    expect(rule.anyAccess.relayServerIds).toEqual(['srv-2']);
    const domain = cloneFacilityDomains([{ domain: 'example.test', originServerIds: ['srv-1'], anyAccess: { enabled: true, strategy: 'round_robin', relayServerIds: ['srv-2'] }, paths: [] }])[0];
    expect(domain.anyAccess.relayServerIds).toEqual(['srv-2']);
  });

  it('validates application sections before preview and commit', () => {
    const draft = draftFromApplication();
    draft.name = '';
    draft.image = '';
    draft.deploymentMode = 'selected';
    draft.deploymentServers = [];

    const errors = validateApplicationDraft(draft);

    expect(errors.name).toBe('applicationsPage.validationName');
    expect(errors.image).toBe('applicationsPage.validationImage');
    // Zero selected servers is permitted so users can save the application in disabled state.
    expect(errors.deploymentServers).toBeUndefined();
  });

  it('serializes facility config and reports preview diff', () => {
    const base = {
      id: 'reverse_proxy',
      version: 1,
      deploymentServers: ['srv-1'],
      domains: [],
      staticAssets: [],
      routeSummaries: [],
      applicationRoutes: [],
      updatedAt: '',
      routes: 0,
      enabledServers: ['srv-1'],
    } satisfies ReverseProxyConfig;
    const draft = facilityDraftFromConfig(base);
    draft.domains.push({ domain: 'static.example.test', originServerIds: ['srv-1'], anyAccess: { enabled: false }, paths: [{ path: '/', ruleType: 'static', sourceType: 'uploaded_file', assetName: 'index.html' }] });

    expect(validateFacilityDraft(draft)).toEqual({});
    expect(diffFacility(base, draft)).toMatchObject({ added: 1, changed: 0 });
  });

  it('classifies facility additions, removals, and content changes without double counting', () => {
    const existingDomain: ReverseProxyConfig['domains'][number] = {
      domain: 'static.example.test',
      originServerIds: ['srv-1'],
      anyAccess: { enabled: false },
      paths: [{ path: '/', ruleType: 'static', sourceType: 'uploaded_file', assetName: 'index.html' }],
    };
    const base = {
      id: 'reverse_proxy',
      version: 1,
      deploymentServers: ['srv-1'],
      domains: [existingDomain],
      staticAssets: [],
      routeSummaries: [],
      applicationRoutes: [],
      updatedAt: '',
      routes: 1,
      enabledServers: ['srv-1'],
    } satisfies ReverseProxyConfig;

    expect(diffFacility(base, facilityDraftFromConfig(base))).toEqual({ added: 0, changed: 0, removed: 0, warnings: 0 });

    const added = facilityDraftFromConfig(base);
    added.domains.push({ ...cloneFacilityDomains([existingDomain])[0], domain: 'new.example.test' });
    expect(diffFacility(base, added)).toEqual({ added: 1, changed: 0, removed: 0, warnings: 0 });

    const removed = facilityDraftFromConfig(base);
    removed.domains = [];
    expect(diffFacility(base, removed)).toEqual({ added: 0, changed: 0, removed: 1, warnings: 0 });

    const changed = facilityDraftFromConfig(base);
    changed.domains[0].paths[0].assetName = 'changed.html';
    expect(diffFacility(base, changed)).toEqual({ added: 0, changed: 1, removed: 0, warnings: 0 });

    const replaced = facilityDraftFromConfig(base);
    replaced.domains[0].domain = 'replacement.example.test';
    expect(diffFacility(base, replaced)).toEqual({ added: 1, changed: 0, removed: 1, warnings: 0 });

    const serverAdded = facilityDraftFromConfig(base);
    serverAdded.deploymentServers.push('srv-2');
    expect(diffFacility(base, serverAdded)).toEqual({ added: 1, changed: 0, removed: 0, warnings: 0 });
  });

  it('keeps generated YAML parseable for changed runtime fields', () => {
    const draft = draftFromApplication(app);
    draft.mounts.push({ id: 'm1', type: 'persistent', source: '', target: '/data', readOnly: false, mode: '0755' });

    expect(specYamlFromDraft(draft)).toContain('mounts:');
  });

  it('removes retired network and proxy target fields from a legacy application', () => {
    const hostApp: ApplicationDto = {
      ...app,
      specYaml: 'name: api\nimage: nginx\nnetworkMode: host\n',
      reverseProxy: [{ domain: 'api.example.test', targetType: 'container', targetPort: 8080, originServerIds: ['srv-1'], anyAccess: { enabled: false }, paths: [{ path: '/' }] }],
    } as unknown as ApplicationDto;
    const draft = draftFromApplication(hostApp);

    expect(specYamlFromDraft(draft)).not.toContain('networkMode');
    expect(saveInputFromDraft(draft).reverseProxy[0]).not.toHaveProperty('targetType');
  });

  it('clones an existing proxy path for editing with all values isolated', () => {
    const source = {
      path: '/events',
      options: {
        gzipMode: 'off',
        clientMaxBodySizeMb: 16,
        connectTimeoutSeconds: 5,
        readTimeoutSeconds: 60,
        sendTimeoutSeconds: 30,
        bufferingMode: 'off',
        webSocketMode: 'on',
        requestHeaders: [{ name: 'X-Request-ID', value: '$request_id' }],
        responseHeaders: [{ name: 'X-Frame-Options', value: 'DENY' }],
      },
    };

    const draft = cloneProxyPath(reactive(source));

    expect(draft).toEqual(source);
    draft.path = '/changed';
    draft.options!.requestHeaders![0].value = 'changed';
    expect(source.path).toBe('/events');
    expect(source.options.requestHeaders[0].value).toBe('$request_id');
  });

  it('uses only the structured WebSocket mode when cloning an existing path', () => {
    const source = reactive({ path: '/socket', options: { webSocketMode: 'on' } });
    const draft = cloneProxyPath(source);

    expect(draft.options?.webSocketMode).toBe('on');
    expect(draft).not.toHaveProperty('webSocket');
  });
});
describe('facility path dialog validation', () => {
  it('accepts a clean redirect target', () => {
    const errors = validateFacilityPathFields({ path: '/go', ruleType: 'redirect', sourceType: 'uploaded_file', redirectUrl: 'https://example.com/target?q=1&r=2' });
    expect(errors).toEqual({});
  });

  it('rejects an empty redirect target', () => {
    const errors = validateFacilityPathFields({ path: '/go', ruleType: 'redirect', sourceType: 'uploaded_file', redirectUrl: '' });
    expect(errors.redirectUrl).toBe('applicationsPage.validationRedirectUrl');
  });

  it('rejects a redirect target with spaces or special characters', () => {
    const spaced = validateFacilityPathFields({ path: '/go', ruleType: 'redirect', sourceType: 'uploaded_file', redirectUrl: 'https://example.com/a b' });
    expect(spaced.redirectUrl).toBe('applicationsPage.validationRedirectUrl');
    const semi = validateFacilityPathFields({ path: '/go', ruleType: 'redirect', sourceType: 'uploaded_file', redirectUrl: 'https://example.com/a;b' });
    expect(semi.redirectUrl).toBe('applicationsPage.validationRedirectUrl');
    const fragment = validateFacilityPathFields({ path: '/go', ruleType: 'redirect', sourceType: 'uploaded_file', redirectUrl: 'https://example.com/a#b' });
    expect(fragment.redirectUrl).toBe('applicationsPage.validationRedirectUrl');
  });

  it('rejects a proxy target without http(s) scheme', () => {
    const errors = validateFacilityPathFields({ path: '/p', ruleType: 'proxy_pass', sourceType: 'uploaded_file', proxyUrl: '127.0.0.1:9000' });
    expect(errors.proxyUrl).toBe('applicationsPage.validationProxyUrl');
  });

  it('accepts an http proxy target', () => {
    const errors = validateFacilityPathFields({ path: '/p', ruleType: 'proxy_pass', sourceType: 'uploaded_file', proxyUrl: 'http://127.0.0.1:9000' });
    expect(errors).toEqual({});
  });

  it('rejects a path that does not start with a slash', () => {
    const errors = validateFacilityPathFields({ path: 'go', ruleType: 'static', sourceType: 'uploaded_file', assetName: 'index.html' });
    expect(errors.path).toBe('applicationsPage.validationPath');
  });

  it('rejects an empty path', () => {
    const errors = validateFacilityPathFields({ path: '', ruleType: 'static', sourceType: 'uploaded_file', assetName: 'index.html' });
    expect(errors.path).toBe('applicationsPage.validationPath');
  });

  it('defaults new gateway paths to uploaded static files', () => {
    const path = makeFacilityPath();
    expect(path.ruleType).toBe('static');
    expect(path.sourceType).toBe('uploaded_file');
  });

  it('keeps gateway proxy paths and normalizes legacy host-directory paths', () => {
    const domain = cloneFacilityDomains([{
      domain: 'example.test',
      originServerIds: ['srv-1'],
      anyAccess: { enabled: false },
      paths: [
        { path: '/api', ruleType: 'proxy_pass', sourceType: 'uploaded_file', proxyUrl: 'http://127.0.0.1:8080', proxySourceMode: 'preserve_source' },
        { path: '/static', ruleType: 'static', sourceType: 'host_path' },
      ],
    }])[0];

    expect(domain.paths[0].ruleType).toBe('proxy_pass');
    expect(domain.paths[0].proxyUrl).toBe('http://127.0.0.1:8080');
    expect(domain.paths[0].proxySourceMode).toBe('preserve_source');
    // 遗留 host_path 来源（该功能已整体移除）降级为 uploaded_file，需重新选择静态文件。
    expect(domain.paths[1].sourceType).toBe('uploaded_file');
  });

  it('keeps proxy_pass paths intact through cloneFacilityPath', () => {
    const path = cloneFacilityPath({ path: '/api', ruleType: 'proxy_pass', sourceType: 'uploaded_file', proxyUrl: 'http://127.0.0.1:9000', proxySourceMode: 'hide_source', options: {} });
    expect(path.ruleType).toBe('proxy_pass');
    expect(path.proxyUrl).toBe('http://127.0.0.1:9000');
    expect(path.proxySourceMode).toBe('hide_source');
    expect(path.assetName).toBe('');
  });

  it('requires a static asset for uploaded file sources', () => {
    const missing = validateFacilityPathFields({ path: '/p', ruleType: 'static', sourceType: 'uploaded_file', assetName: '' });
    expect(missing.asset).toBe('applicationsPage.validationStaticAsset');

    const selected = validateFacilityPathFields({ path: '/p', ruleType: 'static', sourceType: 'uploaded_file', assetName: 'index.html' });
    expect(selected).toEqual({});
  });
});
describe('facility domain dialog validation', () => {
  const baseDomain = { domain: 'a.example.test', originServerIds: ['srv-1'], anyAccess: { enabled: false, strategy: 'round_robin' }, paths: [{ path: '/', ruleType: 'static', sourceType: 'uploaded_file', assetName: 'index.html' }] };

  it('accepts a clean domain with origin servers', () => {
    const errors = validateFacilityDomainFields(baseDomain, [baseDomain], 0);
    expect(errors).toEqual({});
  });

  it('rejects an empty or invalid domain', () => {
    const errors = validateFacilityDomainFields({ ...baseDomain, domain: '' }, [], -1);
    expect(errors.domain).toBe('applicationsPage.validationDomain');
    const spaced = validateFacilityDomainFields({ ...baseDomain, domain: 'a b.test' }, [], -1);
    expect(spaced.domain).toBe('applicationsPage.validationDomain');
  });

  it('rejects a duplicate domain', () => {
    const existing = [
      { ...baseDomain, domain: 'b.example.test' },
      { ...baseDomain, domain: 'a.example.test' },
    ];
    const errors = validateFacilityDomainFields({ ...baseDomain, domain: 'B.EXAMPLE.TEST' }, existing, 1);
    expect(errors.domain).toBe('applicationsPage.validationDomainDuplicate');
  });

  it('rejects a domain without origin servers', () => {
    const errors = validateFacilityDomainFields({ ...baseDomain, originServerIds: [] }, [], -1);
    expect(errors.originServers).toBe('applicationsPage.validationDomainOriginServers');
  });
});

describe('facility single config record model', () => {
  const gateways = ['srv-1', 'srv-2'];

  function makeRecord(): ConfigRecord {
    return {
      recordId: 'static.example.test',
      kind: 'facility_domain',
      version: 7,
      domain: {
        domain: 'static.example.test',
        version: 7,
        originServerIds: ['srv-1'],
        anyAccess: { enabled: true, strategy: 'primary_backup', primaryOriginServerId: 'srv-1', relayServerIds: ['srv-2'] },
        paths: [
          { path: '/', ruleType: 'static', sourceType: 'uploaded_file', assetName: 'index.html', options: { gzipMode: 'off' } },
          { path: '/api', ruleType: 'proxy_pass', sourceType: 'uploaded_file', proxyUrl: 'http://127.0.0.1:9000', proxySourceMode: 'preserve_source' },
        ],
      },
      staticAssets: [{ name: 'index.html', kind: 'uploaded_file', contentMode: 'text', filename: 'index.html', size: 10, sha256: 'sha-index', createdAt: '', updatedAt: '' }],
      updatedAt: '2026-09-15T06:00:00Z',
    };
  }

  it('clones one domain without sharing nested paths or AnyAccess arrays', () => {
    const source = makeRecord().domain;
    const draft = cloneFacilityDomain(source);

    expect(draft).not.toBe(source);
    expect(draft.version).toBe(7);
    expect(draft.anyAccess.relayServerIds).toEqual(['srv-2']);
    draft.originServerIds.push('srv-2');
    draft.anyAccess.relayServerIds!.push('srv-1');
    draft.paths[0].options!.gzipMode = 'on';

    expect(source.originServerIds).toEqual(['srv-1']);
    expect(source.anyAccess.relayServerIds).toEqual(['srv-2']);
    expect(source.paths[0].options!.gzipMode).toBe('off');
  });

  it('seeds the editor draft from one committed record with its independent version', () => {
    const record = makeRecord();
    const draft = facilityRecordDraftFromRecord(record);

    expect(draft.domain).toBe('static.example.test');
    expect(draft.version).toBe(7);
    expect(draft.paths).toHaveLength(2);

    draft.paths[0].assetName = 'changed.html';
    expect(record.domain.paths[0].assetName).toBe('index.html');
  });

  it('falls back to the record id when a legacy record has no domain value', () => {
    const record = makeRecord();
    record.recordId = 'fallback.example.test';
    record.domain.domain = '';
    expect(facilityRecordDraftFromRecord(record).domain).toBe('fallback.example.test');
  });

  it('makes a blank new domain record with one default static path', () => {
    const draft = makeNewFacilityDomainRecord();
    expect(draft.domain).toBe('');
    expect(draft.originServerIds).toEqual([]);
    expect(draft.paths).toHaveLength(1);
    expect(draft.paths[0].ruleType).toBe('static');
    expect(draft.paths[0].sourceType).toBe('uploaded_file');
  });

  it('validates a clean record draft against the current gateways', () => {
    const draft = facilityRecordDraftFromRecord(makeRecord());
    expect(validateFacilityRecordDraft(draft, gateways)).toEqual({});
  });

  it('rejects an empty domain, foreign origins, and an empty path list', () => {
    const draft = facilityRecordDraftFromRecord(makeRecord());
    draft.domain = ' ';
    draft.originServerIds = ['srv-9'];
    draft.paths = [];

    const errors = validateFacilityRecordDraft(draft, gateways);
    expect(errors.domain).toBe('applicationsPage.validationDomain');
    expect(errors.originServers).toBe('applicationsPage.validationOriginServers');
    expect(errors.paths).toBe('applicationsPage.validationPaths');
  });

  it('rejects a primary origin outside the record origins', () => {
    const draft = facilityRecordDraftFromRecord(makeRecord());
    draft.anyAccess.primaryOriginServerId = 'srv-2';
    expect(validateFacilityRecordDraft(draft, gateways).primaryOrigin).toBe('applicationsPage.validationPrimaryOrigin');
  });

  it('rejects relay servers that are not gateways or overlap origins', () => {
    const outside = facilityRecordDraftFromRecord(makeRecord());
    outside.anyAccess.relayServerIds = ['srv-9'];
    expect(validateFacilityRecordDraft(outside, gateways).originServers).toBe('applicationsPage.validationOriginServers');

    const overlap = facilityRecordDraftFromRecord(makeRecord());
    overlap.anyAccess.relayServerIds = ['srv-1'];
    expect(validateFacilityRecordDraft(overlap, gateways).originServers).toBe('applicationsPage.validationOriginServers');
  });

  it('reuses per-path validation for asset, redirect, and proxy targets', () => {
    const missingAsset = facilityRecordDraftFromRecord(makeRecord());
    missingAsset.paths = [{ path: '/', ruleType: 'static', sourceType: 'uploaded_file', assetName: '' }];
    expect(validateFacilityRecordDraft(missingAsset, gateways).asset).toBe('applicationsPage.validationStaticAsset');

    const badRedirect = facilityRecordDraftFromRecord(makeRecord());
    badRedirect.paths = [{ path: '/go', ruleType: 'redirect', sourceType: '', redirectUrl: 'https://example.com/a b' }];
    expect(validateFacilityRecordDraft(badRedirect, gateways).redirectUrl).toBe('applicationsPage.validationRedirectUrl');

    const badProxy = facilityRecordDraftFromRecord(makeRecord());
    badProxy.paths = [{ path: '/p', ruleType: 'proxy_pass', sourceType: '', proxyUrl: '127.0.0.1:9000' }];
    expect(validateFacilityRecordDraft(badProxy, gateways).proxyUrl).toBe('applicationsPage.validationProxyUrl');
  });

  it('diffs a single record by path without counting untouched paths', () => {
    const base = facilityRecordDraftFromRecord(makeRecord());
    expect(diffFacilityRecord(base, cloneFacilityDomain(base))).toEqual({ added: 0, changed: 0, removed: 0, warnings: 0 });

    const added = cloneFacilityDomain(base);
    added.paths.push(makeFacilityPath());
    added.paths[added.paths.length - 1].path = '/new';
    added.paths[added.paths.length - 1].assetName = 'new.html';
    expect(diffFacilityRecord(base, added)).toEqual({ added: 1, changed: 0, removed: 0, warnings: 0 });

    const changed = cloneFacilityDomain(base);
    changed.paths[0].assetName = 'changed.html';
    expect(diffFacilityRecord(base, changed)).toEqual({ added: 0, changed: 1, removed: 0, warnings: 0 });

    const removed = cloneFacilityDomain(base);
    removed.paths = removed.paths.filter((path) => path.path !== '/api');
    expect(diffFacilityRecord(base, removed)).toEqual({ added: 0, changed: 0, removed: 1, warnings: 0 });

    expect(diffFacilityRecord(null, base)).toEqual({ added: 2, changed: 0, removed: 0, warnings: 0 });
    expect(diffFacilityRecord(base, null)).toEqual({ added: 0, changed: 0, removed: 0, warnings: 0 });
  });
});

describe('per-domain transport switches and custom nginx directives', () => {
  it('defaults to HTTPS on, HTTP/2 on, HTTP/3 off and preserves explicit values when cloning', () => {
    expect(domainTransportSwitches({})).toEqual({ httpsEnabled: true, http2Enabled: true, http3Enabled: false });

    const domain = cloneFacilityDomain({ domain: 'a.example.test', originServerIds: ['srv-1'], anyAccess: { enabled: false }, paths: [], httpsEnabled: false, http2Enabled: true, http3Enabled: true, customServerDirectives: ['client_max_body_size 100m;'] });
    expect(domain.httpsEnabled).toBe(false);
    expect(domain.http3Enabled).toBe(true);
    expect(domain.customServerDirectives).toEqual(['client_max_body_size 100m;']);

    const rule = cloneProxyRules([{ domain: 'api.example.test', targetPort: 8080, originServerIds: ['srv-1'], anyAccess: { enabled: false }, paths: [], httpsEnabled: false, customServerDirectives: ['add_header X-Test "1";'] }])[0];
    expect(rule.httpsEnabled).toBe(false);
    expect(rule.customServerDirectives).toEqual(['add_header X-Test "1";']);

    expect(makeFacilityDomain()).toMatchObject({ httpsEnabled: true, http2Enabled: true, http3Enabled: false, customServerDirectives: [] });
  });

  it('normalizes H2/H3 to false when HTTPS is disabled at save time', () => {
    expect(effectiveDomainTransport({ httpsEnabled: false, http2Enabled: true, http3Enabled: true })).toEqual({ httpsEnabled: false, http2Enabled: false, http3Enabled: false });
    const saved = facilityDomainSaveInput({ domain: 'a.example.test', originServerIds: ['srv-1'], anyAccess: { enabled: false }, paths: [], httpsEnabled: false, http2Enabled: true, http3Enabled: true });
    expect(saved).toMatchObject({ httpsEnabled: false, http2Enabled: false, http3Enabled: false });
  });

  it('treats transport switch and custom directive edits as a changed record', () => {
    const base = facilityRecordDraftFromRecord({ recordId: 'a.example.test', kind: 'facility_domain', version: 1, domain: { domain: 'a.example.test', originServerIds: ['srv-1'], anyAccess: { enabled: false }, paths: [{ path: '/', ruleType: 'static', sourceType: 'uploaded_file', assetName: 'index.html' }] }, updatedAt: '' });
    const changed = cloneFacilityDomain(base);
    changed.http3Enabled = true;
    expect(diffFacilityRecord(base, changed)).toEqual({ added: 0, changed: 1, removed: 0, warnings: 0 });

    const directives = cloneFacilityDomain(base);
    directives.customServerDirectives = ['client_max_body_size 200m'];
    expect(diffFacilityRecord(base, directives)).toEqual({ added: 0, changed: 1, removed: 0, warnings: 0 });
  });

  it('normalizes the per-domain port 80 policy through defaults, cloning, saving, and diffing', () => {
    expect(makeProxyRule().httpPortMode).toBe('');
    expect(makeFacilityDomain().httpPortMode).toBe('');
    expect(domainHttpPortMode(undefined)).toBe('');
    expect(domainHttpPortMode({ httpPortMode: 'serve' })).toBe('serve');
    expect(domainHttpPortMode({ httpPortMode: 'redirect' })).toBe('redirect');
    expect(domainHttpPortMode({ httpPortMode: 'every' })).toBe('');

    const rule = cloneProxyRules([{ domain: 'api.example.test', targetPort: 8080, originServerIds: ['srv-1'], anyAccess: { enabled: false }, paths: [], httpPortMode: 'redirect' }])[0];
    expect(rule.httpPortMode).toBe('redirect');
    const domain = cloneFacilityDomain({ domain: 'a.example.test', originServerIds: ['srv-1'], anyAccess: { enabled: false }, paths: [], httpPortMode: 'serve' });
    expect(domain.httpPortMode).toBe('serve');
    expect(facilityDomainSaveInput({ ...domain, httpPortMode: 'redirect' }).httpPortMode).toBe('redirect');
    expect(facilityDomainSaveInput({ ...domain, httpPortMode: undefined }).httpPortMode).toBe('');
    const config = {
      id: 'reverse-proxy',
      version: 1,
      deploymentServers: ['srv-1'],
      domains: [domain],
      staticAssets: [],
      routeSummaries: [],
      applicationRoutes: [],
      updatedAt: '',
      routes: 1,
      enabledServers: ['srv-1'],
    } satisfies ReverseProxyConfig;
    expect(facilitySaveInputFromDraft(facilityDraftFromConfig(config)).domains[0].httpPortMode).toBe('serve');

    const appDraft = draftFromApplication({ ...app, reverseProxy: [{ ...app.reverseProxy[0], httpPortMode: 'redirect' }] });
    expect(appDraft.reverseProxy[0].httpPortMode).toBe('redirect');
    expect(saveInputFromDraft(appDraft).reverseProxy[0].httpPortMode).toBe('redirect');
    expect(saveInputFromDraft(draftFromApplication(app)).reverseProxy[0].httpPortMode).toBe('');

    const base = facilityRecordDraftFromRecord({ recordId: 'a.example.test', kind: 'facility_domain', version: 1, domain: { domain: 'a.example.test', originServerIds: ['srv-1'], anyAccess: { enabled: false }, paths: [{ path: '/', ruleType: 'static', sourceType: 'uploaded_file', assetName: 'index.html' }] }, updatedAt: '' });
    const changed = cloneFacilityDomain(base);
    changed.httpPortMode = 'redirect';
    expect(diffFacilityRecord(base, changed)).toEqual({ added: 0, changed: 1, removed: 0, warnings: 0 });
  });

  it('rejects an unknown per-domain port 80 policy', () => {
    expect(isValidDomainHttpPortMode('')).toBe(true);
    expect(isValidDomainHttpPortMode('serve')).toBe(true);
    expect(isValidDomainHttpPortMode('redirect')).toBe(true);
    expect(isValidDomainHttpPortMode('every')).toBe(false);
    const base = facilityRecordDraftFromRecord({ recordId: 'a.example.test', kind: 'facility_domain', version: 1, domain: { domain: 'a.example.test', originServerIds: ['srv-1'], anyAccess: { enabled: false }, paths: [{ path: '/', ruleType: 'static', sourceType: 'uploaded_file', assetName: 'index.html' }] }, updatedAt: '' });
    expect(validateFacilityRecordDraft({ ...base, httpPortMode: 'every' as never }, ['srv-1']).httpPortMode).toBe('applicationsPage.validationHttpPortMode');
    const applicationDraft = draftFromApplication(app);
    applicationDraft.reverseProxy = [{ ...app.reverseProxy[0], httpPortMode: 'every' as never }];
    expect(validateApplicationDraft(applicationDraft).httpPortMode).toBe('applicationsPage.validationHttpPortMode');
  });

  it('normalizes per-domain HSTS and request body limits through defaults, cloning, saving, and diffing', () => {
    expect(makeProxyRule()).not.toHaveProperty('hstsEnabled');
    expect(makeFacilityDomain()).not.toHaveProperty('hstsEnabled');
    expect(makeProxyRule().clientMaxBodySize).toBe('');
    expect(makeFacilityDomain().clientMaxBodySize).toBe('');
    expect(domainHstsMode(undefined)).toBe('');
    expect(domainHstsMode({ hstsEnabled: true })).toBe('on');
    expect(domainHstsMode({ hstsEnabled: false })).toBe('off');
    expect(hstsEnabledFromMode('on')).toBe(true);
    expect(hstsEnabledFromMode('off')).toBe(false);
    expect(hstsEnabledFromMode('')).toBeUndefined();
    expect(isValidDomainHstsMode('on')).toBe(true);
    expect(isValidDomainHstsMode('every')).toBe(false);

    const domain = cloneFacilityDomain({ domain: 'a.example.test', originServerIds: ['srv-1'], anyAccess: { enabled: false }, paths: [], hstsEnabled: false, clientMaxBodySize: '128m' });
    expect(domain.hstsEnabled).toBe(false);
    expect(domain.clientMaxBodySize).toBe('128m');
    expect(facilityDomainSaveInput(domain)).toMatchObject({ hstsEnabled: false, clientMaxBodySize: '128m' });

    const inherited = cloneFacilityDomain({ domain: 'a.example.test', originServerIds: ['srv-1'], anyAccess: { enabled: false }, paths: [] });
    expect(inherited).not.toHaveProperty('hstsEnabled');
    expect(inherited.clientMaxBodySize).toBe('');
    const inheritedPayload = facilityDomainSaveInput(inherited);
    expect(inheritedPayload).not.toHaveProperty('hstsEnabled');
    expect(inheritedPayload.clientMaxBodySize).toBe('');

    const rule = cloneProxyRules([{ domain: 'api.example.test', targetPort: 8080, originServerIds: ['srv-1'], anyAccess: { enabled: false }, paths: [], hstsEnabled: true, clientMaxBodySize: '2m' }])[0];
    expect(rule).toMatchObject({ hstsEnabled: true, clientMaxBodySize: '2m' });
    const inheritedRule = cloneProxyRules([{ domain: 'api.example.test', targetPort: 8080, originServerIds: ['srv-1'], anyAccess: { enabled: false }, paths: [] }])[0];
    expect(inheritedRule).not.toHaveProperty('hstsEnabled');
    expect(inheritedRule.clientMaxBodySize).toBe('');

    const appDraft = draftFromApplication({ ...app, reverseProxy: [{ ...app.reverseProxy[0], hstsEnabled: true, clientMaxBodySize: '16m' }] });
    expect(saveInputFromDraft(appDraft).reverseProxy[0]).toMatchObject({ hstsEnabled: true, clientMaxBodySize: '16m' });
    expect(saveInputFromDraft(draftFromApplication(app)).reverseProxy[0]).not.toHaveProperty('hstsEnabled');

    const base = facilityRecordDraftFromRecord({ recordId: 'a.example.test', kind: 'facility_domain', version: 1, domain: { domain: 'a.example.test', originServerIds: ['srv-1'], anyAccess: { enabled: false }, paths: [{ path: '/', ruleType: 'static', sourceType: 'uploaded_file', assetName: 'index.html' }] }, updatedAt: '' });
    const changedHsts = cloneFacilityDomain(base);
    changedHsts.hstsEnabled = false;
    expect(diffFacilityRecord(base, changedHsts)).toEqual({ added: 0, changed: 1, removed: 0, warnings: 0 });

    const changedBody = cloneFacilityDomain(base);
    changedBody.clientMaxBodySize = '64m';
    expect(diffFacilityRecord(base, changedBody)).toEqual({ added: 0, changed: 1, removed: 0, warnings: 0 });
  });

  it('validates per-domain request body limits locally and allows inheritance', () => {
    expect(isValidDomainClientMaxBodySize('')).toBe(true);
    expect(isValidDomainClientMaxBodySize(undefined)).toBe(true);
    expect(isValidDomainClientMaxBodySize('   ')).toBe(true);
    expect(isValidDomainClientMaxBodySize('1k')).toBe(true);
    expect(isValidDomainClientMaxBodySize('1024m')).toBe(true);
    expect(isValidDomainClientMaxBodySize('1g')).toBe(true);
    expect(isValidDomainClientMaxBodySize('1')).toBe(false);
    expect(isValidDomainClientMaxBodySize('1025m')).toBe(false);
    expect(isValidDomainClientMaxBodySize('50mb')).toBe(false);
    expect(isValidDomainClientMaxBodySize('1.5m')).toBe(false);
    expect(domainClientMaxBodySize({ clientMaxBodySize: ' 8m ' })).toBe('8m');

    const applicationDraft = draftFromApplication(app);
    applicationDraft.reverseProxy[0].clientMaxBodySize = '50mb';
    expect(validateApplicationDraft(applicationDraft).clientMaxBodySize).toBe('applicationsPage.transport.clientMaxBodySizeInvalid');

    const facilityDraft = facilityRecordDraftFromRecord({ recordId: 'a.example.test', kind: 'facility_domain', version: 1, domain: { domain: 'a.example.test', originServerIds: ['srv-1'], anyAccess: { enabled: false }, paths: [{ path: '/', ruleType: 'static', sourceType: 'uploaded_file', assetName: 'index.html' }] }, updatedAt: '' });
    facilityDraft.clientMaxBodySize = '2g';
    expect(validateFacilityRecordDraft(facilityDraft, ['srv-1']).clientMaxBodySize).toBe('applicationsPage.transport.clientMaxBodySizeInvalid');

    const aggregate = facilityDraftFromConfig({
      id: 'reverse-proxy',
      version: 1,
      deploymentServers: ['srv-1'],
      domains: [{ domain: 'a.example.test', originServerIds: ['srv-1'], anyAccess: { enabled: false }, paths: [{ path: '/', ruleType: 'static', sourceType: 'uploaded_file', assetName: 'index.html' }] }],
      staticAssets: [],
      routeSummaries: [],
      applicationRoutes: [],
      updatedAt: '',
      routes: 1,
      enabledServers: ['srv-1'],
    });
    aggregate.domains[0].clientMaxBodySize = '0';
    expect(validateFacilityDraft(aggregate).clientMaxBodySize).toBe('applicationsPage.transport.clientMaxBodySizeInvalid');
  });

  it('normalizes the image rolling-update node interval to an integer between 0 and 600', () => {
    expect(normalizeImageUpdateIntervalSeconds(0)).toBe(0);
    expect(normalizeImageUpdateIntervalSeconds(45)).toBe(45);
    expect(normalizeImageUpdateIntervalSeconds(600)).toBe(600);
    expect(normalizeImageUpdateIntervalSeconds(601)).toBe(0);
    expect(normalizeImageUpdateIntervalSeconds(-1)).toBe(0);
    expect(normalizeImageUpdateIntervalSeconds(1.5)).toBe(0);
    expect(normalizeImageUpdateIntervalSeconds('30')).toBe(0);
    expect(normalizeImageUpdateIntervalSeconds(undefined)).toBe(0);
    expect(isValidImageUpdateIntervalSeconds(0)).toBe(true);
    expect(isValidImageUpdateIntervalSeconds(600)).toBe(true);
    expect(isValidImageUpdateIntervalSeconds(600.5)).toBe(false);
    expect(isValidImageUpdateIntervalSeconds(undefined)).toBe(false);
  });

  it('accepts single-line directives and rejects blocks, comments, and reserved names', () => {
    expect(validateCustomDirectiveLine('client_max_body_size 100m;', 'server')).toBeNull();
    expect(validateCustomDirectiveLine('add_header X-Test "1"', 'http')).toBeNull();
    expect(validateCustomDirectiveLine('location / {', 'server')).toBe('applicationsPage.customDirectives.invalidSyntax');
    expect(validateCustomDirectiveLine('# comment', 'server')).toBe('applicationsPage.customDirectives.invalidSyntax');
    expect(validateCustomDirectiveLine('listen 443 ssl;', 'server')).toBe('applicationsPage.customDirectives.forbiddenServer');
    expect(validateCustomDirectiveLine('proxy_pass http://127.0.0.1:8080;', 'server')).toBe('applicationsPage.customDirectives.forbiddenServer');
    expect(validateCustomDirectiveLine('resolver 8.8.8.8;', 'http')).toBe('applicationsPage.customDirectives.forbiddenHttp');
  });

  it('normalizes directives by appending semicolons and keeping the last same-name line', () => {
    const lines = parseCustomDirectivesText('client_max_body_size 100m\n\nclient_max_body_size 200m;\nadd_header X-Test "1"');
    const result = validateCustomDirectives(lines, 'server');
    expect(result.errors).toEqual([]);
    expect(result.normalized).toEqual(['client_max_body_size 200m;', 'add_header X-Test "1";']);
    expect(formatCustomDirectives(result.normalized)).toBe('client_max_body_size 200m;\nadd_header X-Test "1";');
    expect(normalizedCustomDirectives(['location /foo {'], 'server')).toBeNull();
  });

  it('blocks saving when a custom directive line is invalid', () => {
    const draft = facilityRecordDraftFromRecord({ recordId: 'a.example.test', kind: 'facility_domain', version: 1, domain: { domain: 'a.example.test', originServerIds: ['srv-1'], anyAccess: { enabled: false }, paths: [{ path: '/', ruleType: 'static', sourceType: 'uploaded_file', assetName: 'index.html' }], customServerDirectives: ['listen 80;'] }, updatedAt: '' });
    expect(validateFacilityRecordDraft(draft, ['srv-1']).customDirectives).toBe('applicationsPage.customDirectives.forbiddenServer');
  });

  it('validates the entrance client_max_body_size nginx size range locally', () => {
    expect(isValidNginxClientMaxBodySize('50m')).toBe(true);
    expect(isValidNginxClientMaxBodySize('512K')).toBe(true);
    expect(isValidNginxClientMaxBodySize('1024k')).toBe(true);
    expect(isValidNginxClientMaxBodySize('1g')).toBe(true);
    expect(isValidNginxClientMaxBodySize('1024m')).toBe(true);
    // Below 1k, above 1024m, bad units, fractions, and whitespace-only are rejected.
    expect(isValidNginxClientMaxBodySize('1')).toBe(false);
    expect(isValidNginxClientMaxBodySize('0')).toBe(false);
    expect(isValidNginxClientMaxBodySize('1025m')).toBe(false);
    expect(isValidNginxClientMaxBodySize('2g')).toBe(false);
    expect(isValidNginxClientMaxBodySize('50mb')).toBe(false);
    expect(isValidNginxClientMaxBodySize('1.5m')).toBe(false);
    expect(isValidNginxClientMaxBodySize('')).toBe(false);
  });

  it('defaults AnyAccess originNoServe to false and preserves it when cloning rules and facility domains', () => {
    expect(makeProxyRule().anyAccess.originNoServe).toBe(false);
    expect(makeFacilityDomain().anyAccess.originNoServe).toBe(false);

    const clonedRules = cloneProxyRules([{
      domain: 'relay.example.test',
      targetPort: 8080,
      originServerIds: ['srv-1'],
      anyAccess: { enabled: true, strategy: 'round_robin', originNoServe: true },
      paths: [{ path: '/' }],
    }]);
    expect(clonedRules[0].anyAccess.originNoServe).toBe(true);

    const clonedDomain = cloneFacilityDomain({
      domain: 'ingress.example.test',
      originServerIds: ['srv-1'],
      anyAccess: { enabled: true, strategy: 'round_robin', originNoServe: true },
      paths: [{ path: '/', ruleType: 'static', sourceType: 'uploaded_file', assetName: 'site' }],
    });
    expect(clonedDomain.anyAccess.originNoServe).toBe(true);
  });
});
