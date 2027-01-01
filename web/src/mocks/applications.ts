import type { ApiEnvelope } from '@/api/client';
import type { ApplicationDto, ApplicationEditSession, ApplicationFile, ApplicationRuntime, ApplicationSummaryDto, Diagnostic, LogResult, OperationResult } from '@/types/applications';
import type { ConfigRecord, FacilityEditSession, FacilityRouteDomain, FacilityRoutePath, FacilitySettings, FacilitySettingsSaveInput, GatewayAuthStatus, ProxyImageActionResponse, ProxyImageRollbackInput, ProxyImageState, ProxyPlaneSaveInput, ProxyPlaneState, ReverseProxyConfig, RouteSummary, StaticAsset, StorageShareConfig, StorageShareSaveInput } from '@/types/facilityApps';

const now = '2026-08-01T08:00:00.000Z';

/** Mirror of the per-domain nginx size check in `views/applications/model.ts`. */
const MOCK_NGINX_SIZE_PATTERN = /^\d+[kKmMgG]?$/;
function isValidMockClientMaxBodySize(value: string | undefined): boolean {
  const raw = (value ?? '').trim();
  if (raw === '') return true;
  if (!MOCK_NGINX_SIZE_PATTERN.test(raw)) return false;
  const match = /^(\d+)([kKmMgG]?)$/.exec(raw);
  if (!match) return false;
  const amount = Number(match[1]);
  const unit = (match[2] ?? '').toLowerCase();
  const multiplier = unit === 'k' ? 1024 : unit === 'm' ? 1024 ** 2 : unit === 'g' ? 1024 ** 3 : 1;
  const bytes = amount * multiplier;
  return Number.isFinite(bytes) && bytes >= 1024 && bytes <= 1024 ** 3;
}

export const mockApplications: ApplicationDto[] = [
  {
    id: 'app-storefront',
    version: 4,
    kind: 'application',
    name: 'storefront',
    enabled: true,
    specYaml: 'name: storefront\nimage: ghcr.io/example/storefront:1.9.0\nports:\n  - label: http\n    to: 8080\nmounts:\n  - type: persistent\n    target: /data\n',
    persistentPath: '/opt/panel/apps/app-storefront/persistent',
    deploymentMode: 'selected',
    deploymentServers: ['srv-edge-sgp', 'srv-api-hkg'],
    reverseProxy: [{ domain: 'shop.example.test', targetPort: 8080, originServerIds: ['srv-edge-sgp', 'srv-api-hkg'], anyAccess: { enabled: true, strategy: 'round_robin' }, paths: [{ path: '/', options: { webSocketMode: 'off' } }], authEnabled: true, authVer: 2, authStrictOffline: false }],
    generation: 7,
    specHash: 'hash-storefront',
    imageReference: 'ghcr.io/example/storefront:1.9.0',
    imageDigest: 'sha256:current',
    imageLatestDigest: 'sha256:latest',
    imageCheckedAt: now,
    imageUpdateAvailable: true,
    imageUpdateTargets: [{ serverId: 'srv-edge-sgp', serverName: 'edge-sgp-01', reference: 'ghcr.io/example/storefront:1.9.0', updateAvailable: true, checkedAt: now }],
    jobId: 'panel-storefront',
    namespace: 'default',
    runtimeStatus: 'partially_deployed',
    lastDeploymentId: 'deploy-91',
    createdAt: now,
    updatedAt: now,
  },
  {
    id: 'app-worker',
    version: 2,
    kind: 'application',
    name: 'long-running-worker-with-a-very-long-display-name-for-layout',
    enabled: true,
    specYaml: 'name: worker\nimage: ghcr.io/example/worker:2.0.0\nrestart:\n  policy: unless-stopped\n',
    deploymentMode: 'all',
    deploymentServers: [],
    reverseProxy: [],
    generation: 3,
    specHash: 'hash-worker',
    imageReference: 'ghcr.io/example/worker:2.0.0',
    imageUpdateAvailable: false,
    jobId: 'panel-worker',
    namespace: 'default',
    runtimeStatus: 'deploying',
    createdAt: now,
    updatedAt: now,
  },
  {
    id: 'app-api',
    version: 6,
    kind: 'application',
    name: 'public-api',
    enabled: true,
    specYaml: 'name: public-api\nimage: ghcr.io/example/public-api:4.6.1\nports:\n  - label: http\n    to: 9000\nchecks:\n  - name: readiness\n    type: http\n    path: /ready\n',
    deploymentMode: 'selected',
    deploymentServers: ['srv-api-hkg', 'srv-api-hkg-02'],
    reverseProxy: [{ domain: 'api.example.test', targetPort: 9000, originServerIds: ['srv-api-hkg', 'srv-api-hkg-02'], anyAccess: { enabled: true, strategy: 'least_conn' }, paths: [{ path: '/v1', options: { webSocketMode: 'off' } }, { path: '/events', options: { webSocketMode: 'on' } }] }],
    generation: 12,
    specHash: 'hash-public-api',
    imageReference: 'ghcr.io/example/public-api:4.6.1',
    imageDigest: 'sha256:api-current',
    imageLatestDigest: 'sha256:api-current',
    imageCheckedAt: now,
    imageUpdateAvailable: false,
    jobId: 'panel-public-api',
    namespace: 'default',
    runtimeStatus: 'deployed',
    lastDeploymentId: 'deploy-118',
    createdAt: now,
    updatedAt: now,
  },
  {
    id: 'app-analytics',
    version: 3,
    kind: 'application',
    name: 'analytics-pipeline',
    enabled: true,
    specYaml: 'name: analytics-pipeline\nimage: ghcr.io/example/analytics:3.2.0\nrestart:\n  policy: unless-stopped\nenv:\n  - CLICKHOUSE_URL\n',
    deploymentMode: 'selected',
    deploymentServers: ['srv-worker-nrt', 'srv-batch-iad'],
    reverseProxy: [],
    generation: 5,
    specHash: 'hash-analytics',
    imageReference: 'ghcr.io/example/analytics:3.2.0',
    imageUpdateAvailable: true,
    imageLastError: 'Unable to reach registry mirror on worker-nrt-queue-a.',
    jobId: 'panel-analytics',
    namespace: 'default',
    runtimeStatus: 'failed',
    lastError: 'Worker exited after retry budget was exhausted.',
    createdAt: now,
    updatedAt: now,
  },
  {
    id: 'app-internal-docs',
    version: 2,
    kind: 'application',
    name: 'internal-docs',
    enabled: true,
    specYaml: 'name: internal-docs\nimage: ghcr.io/example/docs:2026.07\nports:\n  - label: http\n    to: 8080\n',
    persistentPath: '/opt/panel/apps/app-internal-docs/persistent',
    deploymentMode: 'selected',
    deploymentServers: ['srv-observability-ams'],
    reverseProxy: [{ domain: 'docs.example.test', targetPort: 8080, originServerIds: ['srv-observability-ams'], anyAccess: { enabled: false }, paths: [{ path: '/', options: { webSocketMode: 'off' } }] }],
    generation: 4,
    specHash: 'hash-docs',
    imageReference: 'ghcr.io/example/docs:2026.07',
    imageUpdateAvailable: false,
    jobId: 'panel-docs',
    namespace: 'default',
    runtimeStatus: 'deployed',
    createdAt: now,
    updatedAt: now,
  },
  {
    id: 'app-disabled',
    version: 1,
    kind: 'application',
    name: 'disabled-preview',
    enabled: false,
    specYaml: 'name: disabled-preview\nimage: nginx:1.28-alpine\n',
    deploymentMode: 'all',
    deploymentServers: [],
    reverseProxy: [],
    generation: 1,
    specHash: 'hash-disabled',
    imageUpdateAvailable: false,
    jobId: 'panel-disabled',
    namespace: 'default',
    runtimeStatus: 'stopped',
    createdAt: now,
    updatedAt: now,
  },
  {
    id: 'app-billing',
    version: 8,
    kind: 'application',
    name: 'billing-portal',
    enabled: true,
    specYaml: 'name: billing-portal\nimage: ghcr.io/example/billing:5.1.2\nports:\n  - label: http\n    to: 8088\nmounts:\n  - type: persistent\n    target: /var/lib/billing\n',
    persistentPath: '/opt/panel/apps/app-billing/persistent',
    deploymentMode: 'selected',
    deploymentServers: ['srv-api-hkg', 'srv-edge-sgp'],
    reverseProxy: [{ domain: 'billing.example.test', targetPort: 8088, originServerIds: ['srv-api-hkg', 'srv-edge-sgp'], anyAccess: { enabled: true, strategy: 'least_conn' }, paths: [{ path: '/', options: { webSocketMode: 'off' } }, { path: '/webhooks', options: { webSocketMode: 'off' } }] }],
    generation: 9,
    specHash: 'hash-billing',
    imageReference: 'ghcr.io/example/billing:5.1.2',
    imageDigest: 'sha256:billing-current',
    imageLatestDigest: 'sha256:billing-newer',
    imageCheckedAt: now,
    imageUpdateAvailable: true,
    imageUpdateTargets: [{ serverId: 'srv-api-hkg', serverName: 'api-hkg-01', reference: 'ghcr.io/example/billing:5.1.2', updateAvailable: true, checkedAt: now }],
    jobId: 'panel-billing',
    namespace: 'finance',
    runtimeStatus: 'deployed',
    lastDeploymentId: 'deploy-billing-44',
    createdAt: now,
    updatedAt: now,
  },
  {
    id: 'app-webhook',
    version: 3,
    kind: 'application',
    name: 'webhook-ingress',
    enabled: true,
    specYaml: 'name: webhook-ingress\nimage: ghcr.io/example/webhooks:1.4.0\nports:\n  - label: http\n    to: 8091\n',
    deploymentMode: 'selected',
    deploymentServers: ['srv-edge-sgp', 'srv-edge-lax'],
    reverseProxy: [{ domain: 'hooks.example.test', targetPort: 8091, originServerIds: ['srv-edge-sgp', 'srv-edge-lax'], anyAccess: { enabled: true, strategy: 'round_robin' }, paths: [{ path: '/v1/hooks', options: { webSocketMode: 'off' } }] }],
    generation: 4,
    specHash: 'hash-webhook',
    imageReference: 'ghcr.io/example/webhooks:1.4.0',
    imageUpdateAvailable: false,
    jobId: 'panel-webhooks',
    namespace: 'default',
    runtimeStatus: 'partially_deployed',
    lastError: 'srv-edge-lax agent report is stale.',
    createdAt: now,
    updatedAt: now,
  },
  {
    id: 'app-media',
    version: 5,
    kind: 'application',
    name: 'media-transcoder',
    enabled: true,
    specYaml: 'name: media-transcoder\nimage: ghcr.io/example/transcoder:0.12.3\nrestart:\n  policy: unless-stopped\nresources:\n  gpu: 1\n',
    persistentPath: '/opt/panel/apps/app-media/persistent',
    deploymentMode: 'selected',
    deploymentServers: ['srv-media-syd', 'srv-gpu-nrt'],
    reverseProxy: [],
    generation: 6,
    specHash: 'hash-media',
    imageReference: 'ghcr.io/example/transcoder:0.12.3',
    imageUpdateAvailable: true,
    imageLastError: 'Registry rate limited while checking media image.',
    jobId: 'panel-media',
    namespace: 'media',
    runtimeStatus: 'deploying',
    createdAt: now,
    updatedAt: now,
  },
  {
    id: 'app-cache-sidecar',
    version: 2,
    kind: 'application',
    name: 'redis-sidecar',
    enabled: true,
    specYaml: 'name: redis-sidecar\nimage: redis:7.4-alpine\nports:\n  - label: redis\n    to: 6379\n',
    deploymentMode: 'selected',
    deploymentServers: ['srv-cache-sfo'],
    reverseProxy: [],
    generation: 2,
    specHash: 'hash-redis',
    imageReference: 'redis:7.4-alpine',
    imageUpdateAvailable: false,
    jobId: 'panel-redis-sidecar',
    namespace: 'infra',
    runtimeStatus: 'deployed',
    createdAt: now,
    updatedAt: now,
  },
  {
    id: 'app-canary-broken',
    version: 11,
    kind: 'application',
    name: 'checkout-canary',
    enabled: true,
    specYaml: 'name: checkout-canary\nimage: ghcr.io/example/checkout:canary-2026.08.01\nports:\n  - label: http\n    to: 8080\n',
    deploymentMode: 'selected',
    deploymentServers: ['srv-api-hkg-02'],
    reverseProxy: [{ domain: 'checkout-canary.example.test', targetPort: 8080, originServerIds: ['srv-api-hkg-02'], anyAccess: { enabled: false }, paths: [{ path: '/', options: { webSocketMode: 'off' } }] }],
    generation: 11,
    specHash: 'hash-canary',
    imageReference: 'ghcr.io/example/checkout:canary-2026.08.01',
    imageUpdateAvailable: false,
    jobId: 'panel-checkout-canary',
    namespace: 'default',
    runtimeStatus: 'failed',
    lastError: 'Canary probe failed: /ready returned 503 for 3 consecutive checks.',
    createdAt: now,
    updatedAt: now,
  },
  {
    id: 'app-backup-agent',
    version: 1,
    kind: 'application',
    name: 'backup-agent',
    enabled: true,
    specYaml: 'name: backup-agent\nimage: ghcr.io/example/backup-agent:2.1.0\nschedule: "0 2 * * *"\n',
    deploymentMode: 'selected',
    deploymentServers: ['srv-backup-fra', 'srv-db-fra'],
    reverseProxy: [],
    generation: 1,
    specHash: 'hash-backup',
    imageReference: 'ghcr.io/example/backup-agent:2.1.0',
    imageUpdateAvailable: false,
    jobId: 'panel-backup-agent',
    namespace: 'ops',
    runtimeStatus: 'stopped',
    createdAt: now,
    updatedAt: now,
  },
];

const runtimes: Record<string, ApplicationRuntime> = {
  'app-storefront': {
    applicationId: 'app-storefront',
    runtimeId: 'runtime-storefront',
    status: 'partially_deployed',
    observedAt: now,
    healthyInstanceCount: 1,
    abnormalInstanceCount: 0,
    deployingInstanceCount: 1,
    instances: [
      { instanceId: 'inst-edge', serverId: 'srv-edge-sgp', serverName: 'edge-sgp-01', containerName: 'panel-storefront', status: 'running', observedGeneration: 7 },
      {
        instanceId: 'inst-api',
        serverId: 'srv-api-hkg',
        serverName: 'api-hkg-01',
        containerName: 'panel-storefront',
        status: 'failed',
        lastError: 'health check timed out',
        operation: { id: 'op-storefront', operationId: 'op-storefront', applicationId: 'app-storefront', type: 'apply', status: 'running', stage: 'verify_running', taskId: 'task-application-77', generation: 7, trigger: 'user', attempt: 1, createdAt: now, updatedAt: now },
      },
    ],
  },
  'app-worker': {
    applicationId: 'app-worker',
    runtimeId: 'runtime-worker',
    status: 'deploying',
    observedAt: now,
    healthyInstanceCount: 0,
    abnormalInstanceCount: 0,
    deployingInstanceCount: 1,
    instances: [{
      instanceId: 'inst-worker',
      serverId: 'srv-worker-nrt',
      serverName: 'worker-nrt-queue-a',
      containerName: 'panel-worker',
      status: 'running',
      observedGeneration: 3,
      operation: { id: 'op-worker', operationId: 'op-worker', applicationId: 'app-worker', type: 'apply', status: 'running', stage: 'ensure_image', generation: 3, createdAt: now, updatedAt: now },
    }],
  },
  'app-api': {
    applicationId: 'app-api',
    runtimeId: 'runtime-api',
    status: 'deployed',
    observedAt: now,
    healthyInstanceCount: 2,
    abnormalInstanceCount: 0,
    deployingInstanceCount: 0,
    instances: [
      { instanceId: 'inst-api-hkg-1', serverId: 'srv-api-hkg', serverName: 'api-hkg-01', containerName: 'panel-public-api', status: 'running', observedGeneration: 12 },
      { instanceId: 'inst-api-hkg-2', serverId: 'srv-api-hkg-02', serverName: 'api-hkg-02-canary', containerName: 'panel-public-api', status: 'running', observedGeneration: 12 },
    ],
  },
  'app-analytics': {
    applicationId: 'app-analytics',
    runtimeId: 'runtime-analytics',
    status: 'failed',
    observedAt: now,
    healthyInstanceCount: 1,
    abnormalInstanceCount: 1,
    deployingInstanceCount: 0,
    instances: [
      {
        instanceId: 'inst-analytics-a',
        serverId: 'srv-worker-nrt',
        serverName: 'worker-nrt-queue-a',
        containerName: 'panel-analytics',
        status: 'failed',
        lastError: 'exit code 137',
        operation: { id: 'op-analytics', operationId: 'op-analytics', applicationId: 'app-analytics', type: 'apply', status: 'failed', taskId: 'task-analytics-17', generation: 5, trigger: 'scheduler', errorCode: 'target_failed', error: 'One target failed.', errorDetail: 'Worker exited with code 137.', attempt: 3, createdAt: now, updatedAt: now },
      },
      { instanceId: 'inst-analytics-b', serverId: 'srv-batch-iad', serverName: 'batch-iad-nightly', containerName: 'panel-analytics', status: 'running', observedGeneration: 5 },
    ],
  },
  'app-internal-docs': {
    applicationId: 'app-internal-docs',
    runtimeId: 'runtime-docs',
    status: 'deployed',
    observedAt: now,
    healthyInstanceCount: 1,
    abnormalInstanceCount: 0,
    deployingInstanceCount: 0,
    instances: [{ instanceId: 'inst-docs', serverId: 'srv-observability-ams', serverName: 'observability-ams', containerName: 'panel-docs', status: 'running', observedGeneration: 4 }],
  },
  'app-disabled': { applicationId: 'app-disabled', runtimeId: 'runtime-disabled', status: 'stopped', observedAt: now, healthyInstanceCount: 0, abnormalInstanceCount: 0, deployingInstanceCount: 0, instances: [] },
  'app-billing': {
    applicationId: 'app-billing',
    runtimeId: 'runtime-billing',
    status: 'deployed',
    observedAt: now,
    healthyInstanceCount: 2,
    abnormalInstanceCount: 0,
    deployingInstanceCount: 0,
    instances: [
      { instanceId: 'inst-billing-api', serverId: 'srv-api-hkg', serverName: 'api-hkg-01', containerName: 'panel-billing', status: 'running', observedGeneration: 9 },
      { instanceId: 'inst-billing-edge', serverId: 'srv-edge-sgp', serverName: 'edge-sgp-01', containerName: 'panel-billing', status: 'running', observedGeneration: 9 },
    ],
  },
  'app-webhook': {
    applicationId: 'app-webhook',
    runtimeId: 'runtime-webhook',
    status: 'partially_deployed',
    observedAt: now,
    healthyInstanceCount: 1,
    abnormalInstanceCount: 1,
    deployingInstanceCount: 0,
    instances: [
      { instanceId: 'inst-webhook-sgp', serverId: 'srv-edge-sgp', serverName: 'edge-sgp-01', containerName: 'panel-webhooks', status: 'running', observedGeneration: 4 },
      { instanceId: 'inst-webhook-lax', serverId: 'srv-edge-lax', serverName: 'edge-lax-01', containerName: 'panel-webhooks', status: 'unknown', lastError: 'agent report stale for 12m' },
    ],
  },
  'app-media': {
    applicationId: 'app-media',
    runtimeId: 'runtime-media',
    status: 'deploying',
    observedAt: now,
    healthyInstanceCount: 1,
    abnormalInstanceCount: 0,
    deployingInstanceCount: 1,
    instances: [
      { instanceId: 'inst-media-syd', serverId: 'srv-media-syd', serverName: 'media-syd-transcode', containerName: 'panel-media', status: 'running', observedGeneration: 6 },
      {
        instanceId: 'inst-media-gpu',
        serverId: 'srv-gpu-nrt',
        serverName: 'gpu-nrt-render',
        containerName: 'panel-media',
        status: 'pending',
        observedGeneration: 6,
        operation: { id: 'op-media', operationId: 'op-media', applicationId: 'app-media', type: 'apply', status: 'running', stage: 'create_container', taskId: 'task-media-12', generation: 6, trigger: 'user', attempt: 1, createdAt: now, updatedAt: now },
      },
    ],
  },
  'app-cache-sidecar': {
    applicationId: 'app-cache-sidecar',
    runtimeId: 'runtime-redis',
    status: 'deployed',
    observedAt: now,
    healthyInstanceCount: 1,
    abnormalInstanceCount: 0,
    deployingInstanceCount: 0,
    instances: [{ instanceId: 'inst-redis', serverId: 'srv-cache-sfo', serverName: 'cache-sfo-edge', containerName: 'panel-redis-sidecar', status: 'running', observedGeneration: 2 }],
  },
  'app-canary-broken': {
    applicationId: 'app-canary-broken',
    runtimeId: 'runtime-canary',
    status: 'failed',
    observedAt: now,
    healthyInstanceCount: 0,
    abnormalInstanceCount: 1,
    deployingInstanceCount: 0,
    instances: [{
      instanceId: 'inst-canary',
      serverId: 'srv-api-hkg-02',
      serverName: 'api-hkg-02-canary',
      containerName: 'panel-checkout-canary',
      status: 'failed',
      lastError: 'readiness probe failed',
      operation: { id: 'op-canary', operationId: 'op-canary', applicationId: 'app-canary-broken', type: 'apply', status: 'failed', taskId: 'task-canary-3', generation: 11, trigger: 'user', errorCode: 'readiness_failed', error: 'Canary probe failed.', errorDetail: 'The /ready endpoint returned 503.', attempt: 3, createdAt: now, updatedAt: now },
    }],
  },
  'app-backup-agent': {
    applicationId: 'app-backup-agent',
    runtimeId: 'runtime-backup',
    status: 'stopped',
    observedAt: now,
    healthyInstanceCount: 0,
    abnormalInstanceCount: 0,
    deployingInstanceCount: 0,
    instances: [],
  },
};

export let mockFacility: ReverseProxyConfig = {
  deployments: [{ serverId: 'srv-edge-sgp', serverName: 'Singapore', observedState: 'running', observedAt: now, operation: { id: 'job-facility-sgp', operationId: 'intent-facility-sgp', applicationId: 'facility-reverse-proxy', type: 'apply', status: 'succeeded', generation: 8, createdAt: now, updatedAt: now } }],
  id: 'reverse_proxy',
  version: 8,
  deploymentServers: ['srv-edge-sgp', 'srv-edge-sgp-02', 'srv-api-hkg', 'srv-api-hkg-02', 'srv-edge-lax'],
  domains: [
    {
      domain: 'static.example.test',
      originServerIds: ['srv-edge-sgp', 'srv-api-hkg'],
      anyAccess: { enabled: true, strategy: 'round_robin' },
      paths: [{ path: '/', ruleType: 'static', sourceType: 'uploaded_bundle', assetName: 'docs bundle' }],
      httpsEnabled: true,
      http2Enabled: true,
      http3Enabled: false,
      httpPortMode: '',
      customServerDirectives: [],
    },
    {
      domain: 'shop.example.test',
      originServerIds: ['srv-edge-sgp', 'srv-api-hkg'],
      anyAccess: { enabled: true, strategy: 'round_robin' },
      paths: [{ path: '/', ruleType: 'proxy_pass', sourceType: '', proxyUrl: 'http://127.0.0.1:8080' }],
      httpsEnabled: true,
      http2Enabled: true,
      http3Enabled: false,
      httpPortMode: 'redirect',
      hstsEnabled: true,
      clientMaxBodySize: '100m',
      customServerDirectives: [],
      authEnabled: true,
      authVer: 2,
      authStrictOffline: false,
    },
    {
      domain: 'downloads.example.test',
      originServerIds: ['srv-api-hkg-02'],
      anyAccess: { enabled: false },
      paths: [{ path: '/releases', ruleType: 'static', sourceType: 'uploaded_file', assetName: 'release index' }],
      httpsEnabled: false,
      http2Enabled: false,
      http3Enabled: false,
      httpPortMode: 'serve',
      customServerDirectives: [],
    },
    {
      domain: 'status.example.test',
      originServerIds: ['srv-edge-sgp-02'],
      anyAccess: { enabled: true, strategy: 'first' },
      paths: [{ path: '/', ruleType: 'static', sourceType: 'uploaded_file', assetName: 'status page' }],
      httpsEnabled: true,
      http2Enabled: true,
      http3Enabled: true,
      httpPortMode: '',
      customServerDirectives: [],
    },
  ],
  staticAssets: [
    { name: 'docs bundle', kind: 'uploaded_bundle', contentMode: 'binary', filename: 'docs.zip', size: 7340032, sha256: 'sha-docs', createdAt: now, updatedAt: now },
    { name: 'release index', kind: 'uploaded_file', contentMode: 'binary', filename: 'index.html', size: 48216, sha256: 'sha-release-index', createdAt: now, updatedAt: now },
    { name: 'status page', kind: 'uploaded_file', contentMode: 'text', filename: 'status.html', size: 8192, sha256: 'sha-status', createdAt: now, updatedAt: now },
  ],
  routeSummaries: [
    { domain: 'panel.example.test', path: '/', source: 'system_panel', serverIds: ['srv-edge-sgp'], httpsStatus: 'domain_certificate', httpsEnabled: true, http2Enabled: true, http3Enabled: false, effectiveHttps: true, certificateName: 'panel.example.test' },
    { domain: 'shop.example.test', path: '/', source: 'application', serverIds: ['srv-edge-sgp', 'srv-api-hkg'], httpsStatus: 'domain_certificate', httpsEnabled: true, http2Enabled: true, http3Enabled: true, effectiveHttps: true, applicationId: 'app-storefront', applicationName: 'storefront' },
    { domain: 'api.example.test', path: '/v1', source: 'application', serverIds: ['srv-api-hkg', 'srv-api-hkg-02'], httpsStatus: 'domain_certificate', httpsEnabled: true, http2Enabled: true, http3Enabled: false, effectiveHttps: true, applicationId: 'app-api', applicationName: 'public-api' },
    { domain: 'billing.example.test', path: '/', source: 'application', serverIds: ['srv-api-hkg', 'srv-edge-sgp'], httpsStatus: 'domain_certificate', httpsEnabled: true, http2Enabled: true, http3Enabled: false, effectiveHttps: true, applicationId: 'app-billing', applicationName: 'billing-portal' },
    { domain: 'hooks.example.test', path: '/v1/hooks', source: 'application', serverIds: ['srv-edge-sgp', 'srv-edge-lax'], httpsStatus: 'domain_certificate', httpsEnabled: true, http2Enabled: false, http3Enabled: false, effectiveHttps: true, applicationId: 'app-webhook', applicationName: 'webhook-ingress' },
    { domain: 'static.example.test', path: '/', source: 'static_asset', serverIds: ['srv-edge-sgp', 'srv-api-hkg'], httpsStatus: 'self_signed_certificate', httpsEnabled: true, http2Enabled: true, http3Enabled: false, effectiveHttps: true },
    { domain: 'downloads.example.test', path: '/releases', source: 'static_asset', serverIds: ['srv-api-hkg-02'], httpsStatus: 'missing', httpsEnabled: false, http2Enabled: false, http3Enabled: false, effectiveHttps: false },
    { domain: 'status.example.test', path: '/', source: 'static_asset', serverIds: ['srv-edge-sgp-02'], httpsStatus: 'domain_certificate', httpsEnabled: true, http2Enabled: true, http3Enabled: false, effectiveHttps: true, certificateName: 'status.example.test' },
  ],
  applicationRoutes: [
    { applicationId: 'app-storefront', applicationName: 'storefront', deploymentMode: 'selected', deploymentServers: ['srv-edge-sgp', 'srv-api-hkg'], routes: [{ domain: 'shop.example.test', targetPort: 8080, originServerIds: ['srv-edge-sgp', 'srv-api-hkg'], paths: [{ path: '/' }] }] },
    { applicationId: 'app-api', applicationName: 'public-api', deploymentMode: 'selected', deploymentServers: ['srv-api-hkg', 'srv-api-hkg-02'], routes: [{ domain: 'api.example.test', targetPort: 9000, originServerIds: ['srv-api-hkg', 'srv-api-hkg-02'], paths: [{ path: '/v1' }, { path: '/events' }] }] },
    { applicationId: 'app-billing', applicationName: 'billing-portal', deploymentMode: 'selected', deploymentServers: ['srv-api-hkg', 'srv-edge-sgp'], routes: [{ domain: 'billing.example.test', targetPort: 8088, originServerIds: ['srv-api-hkg', 'srv-edge-sgp'], paths: [{ path: '/' }, { path: '/webhooks' }] }] },
    { applicationId: 'app-webhook', applicationName: 'webhook-ingress', deploymentMode: 'selected', deploymentServers: ['srv-edge-sgp', 'srv-edge-lax'], routes: [{ domain: 'hooks.example.test', targetPort: 8091, originServerIds: ['srv-edge-sgp', 'srv-edge-lax'], paths: [{ path: '/v1/hooks' }] }] },
    { applicationId: 'app-internal-docs', applicationName: 'internal-docs', deploymentMode: 'selected', deploymentServers: ['srv-observability-ams'], routes: [{ domain: 'docs.example.test', targetPort: 8080, originServerIds: ['srv-observability-ams'], paths: [{ path: '/' }] }] },
  ],
  settings: {
    httpPortMode: 'serve',
    imageAutoUpdateEnabled: true,
    imageUpdateIntervalSeconds: 0,
    customHttpDirectives: [],
    hsts: { enabled: false, maxAgeSeconds: 31536000, includeSubDomains: false },
    serverTokens: 'off',
    clientMaxBodySize: '50m',
    tlsMinVersion: '1.2',
  },
  image: {
    reference: 'nginx:1.28-alpine',
    targetDigest: 'sha256:nginx-current',
    observedDigest: 'sha256:nginx-current',
    previousDigest: '',
    status: 'update_available',
    updateAvailable: true,
    pinned: false,
    imageVersion: '1.28.0',
    autoUpdateFailures: 0,
    failedDigest: '',
    checkedAt: now,
    updatedAt: now,
    lastError: '',
    servers: [
      { serverId: 'srv-edge-sgp', serverName: 'Singapore', reference: 'nginx:1.28-alpine', targetDigest: 'sha256:nginx-current', observedDigest: 'sha256:nginx-current', previousDigest: '', status: 'update_available', pinned: false, imageVersion: '1.28.0', autoUpdateFailures: 0, failedDigest: '', checkedAt: now, lastError: '' },
      { serverId: 'srv-api-hkg', serverName: 'Hong Kong', reference: 'nginx:1.28-alpine', targetDigest: 'sha256:nginx-current', observedDigest: 'sha256:nginx-stale', previousDigest: '', status: 'update_available', pinned: false, imageVersion: '1.27.5', autoUpdateFailures: 0, failedDigest: '', checkedAt: now, lastError: '' },
    ],
  },
  operation: { id: 'op-facility', applicationId: 'facility-reverse-proxy', type: 'deploy', status: 'deployed', generation: 8, createdAt: now, updatedAt: now },
  updatedAt: now,
  routes: 12,
  enabledServers: ['srv-edge-sgp', 'srv-edge-sgp-02', 'srv-api-hkg', 'srv-api-hkg-02', 'srv-edge-lax'],
};

function normalizeMockAuthVer(value: number | undefined): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 1;
}

function cloneFacilityDomainValue(domain: FacilityRouteDomain): FacilityRouteDomain {
  const cloned: FacilityRouteDomain = {
    domain: domain.domain ?? '',
    originServerIds: [...(domain.originServerIds ?? [])],
    anyAccess: {
      enabled: Boolean(domain.anyAccess?.enabled),
      strategy: domain.anyAccess?.strategy || 'round_robin',
      primaryOriginServerId: domain.anyAccess?.primaryOriginServerId || '',
      relayServerIds: [...(domain.anyAccess?.relayServerIds ?? [])],
      originNoServe: Boolean(domain.anyAccess?.originNoServe),
    },
    paths: (domain.paths ?? []).map((path) => ({
      ...path,
      options: path.options ? {
        ...path.options,
        requestHeaders: (path.options.requestHeaders ?? []).map((header) => ({ ...header })),
        responseHeaders: (path.options.responseHeaders ?? []).map((header) => ({ ...header })),
      } : undefined,
    })),
    httpsEnabled: domain.httpsEnabled !== false,
    http2Enabled: domain.http2Enabled !== false,
    http3Enabled: domain.http3Enabled === true,
    authEnabled: domain.authEnabled === true,
    authVer: normalizeMockAuthVer(domain.authVer),
    authStrictOffline: domain.authStrictOffline === true,
    httpPortMode: domain.httpPortMode === 'serve' || domain.httpPortMode === 'redirect' ? domain.httpPortMode : '',
    clientMaxBodySize: (domain.clientMaxBodySize ?? '').trim(),
    customServerDirectives: [...(domain.customServerDirectives ?? [])],
  };
  if (typeof domain.hstsEnabled === 'boolean') cloned.hstsEnabled = domain.hstsEnabled;
  if (domain.anyAccess?.originPriority) cloned.anyAccess.originPriority = [...domain.anyAccess.originPriority];
  if (typeof domain.version === 'number') cloned.version = domain.version;
  return cloned;
}

const legacyStaticAssetByName = new Map(mockFacility.staticAssets.map((asset) => [asset.name, asset]));

function recordStaticAssets(domain: FacilityRouteDomain): StaticAsset[] {
  const names = new Set((domain.paths ?? []).map((path) => (path.assetName ?? '').trim()).filter(Boolean));
  const assets: StaticAsset[] = [];
  for (const name of names) {
    const asset = legacyStaticAssetByName.get(name);
    if (asset) assets.push({ ...asset });
  }
  return assets;
}

function initialFacilityRecords(): ConfigRecord[] {
  const records: ConfigRecord[] = [];
  mockFacility.domains.forEach((domain, index) => {
    const domainValue = (domain.domain ?? '').trim().toLowerCase();
    records.push({
      recordId: domainValue,
      kind: 'facility_domain',
      version: Math.max(1, mockFacility.version - index),
      domain: { ...cloneFacilityDomainValue(domain), version: Math.max(1, mockFacility.version - index) },
      staticAssets: recordStaticAssets(domain),
      updatedAt: mockFacility.updatedAt,
    });
  });
  let applicationVersion = 1;
  for (const application of mockFacility.applicationRoutes) {
    for (const route of application.routes) {
      const domainValue = (route.domain ?? '').trim().toLowerCase();
      const sourceRule = mockApplications
        .find((candidate) => candidate.id === application.applicationId)
        ?.reverseProxy.find((rule) => (rule.domain ?? '').trim().toLowerCase() === domainValue);
      const paths: FacilityRoutePath[] = route.paths.map((path) => ({
        path: path.path,
        ruleType: 'proxy_pass',
        sourceType: '',
        proxyUrl: `http://127.0.0.1:${route.targetPort}`,
      }));
      records.push({
        recordId: domainValue,
        kind: 'application_route',
        version: applicationVersion,
        domain: {
          domain: domainValue,
          version: applicationVersion,
          originServerIds: [...(route.originServerIds ?? [])],
          anyAccess: { enabled: false, strategy: 'round_robin', relayServerIds: [], originNoServe: false },
          paths,
          httpsEnabled: true,
          http2Enabled: true,
          http3Enabled: false,
          clientMaxBodySize: '',
          customServerDirectives: [],
          authEnabled: sourceRule?.authEnabled === true,
          authVer: normalizeMockAuthVer(sourceRule?.authVer),
          authStrictOffline: sourceRule?.authStrictOffline === true,
        },
        applicationId: application.applicationId,
        applicationName: application.applicationName,
        updatedAt: mockFacility.updatedAt,
      });
      applicationVersion += 1;
    }
  }
  return records;
}

export let mockConfigRecords: ConfigRecord[] = initialFacilityRecords();

export let mockProxyPlane: ProxyPlaneState = {
  id: mockFacility.id,
  deploymentServers: [...mockFacility.deploymentServers],
  deployments: (mockFacility.deployments ?? []).map((deployment) => ({ ...deployment })),
  reconcileStopped: false,
  updatedAt: mockFacility.updatedAt,
};

/** Derived read-only aggregate; config records remain the source of truth. */
function syncMockFacilityFromRecords() {
  const legacyRouteStatus = new Map(mockFacility.routeSummaries.map((route) => [`${route.domain}${route.path}`, route]));
  const facilityRecords = mockConfigRecords.filter((record) => record.kind === 'facility_domain');
  const domains = facilityRecords.map((record) => ({ ...cloneFacilityDomainValue(record.domain), version: record.version }));
  const routeSummaries: RouteSummary[] = mockConfigRecords.flatMap((record) => (record.domain.paths ?? []).map((path) => {
    const legacy = legacyRouteStatus.get(`${record.domain.domain}${path.path}`);
    const httpsEnabled = record.domain.httpsEnabled !== false;
    const http2Enabled = record.domain.http2Enabled !== false && httpsEnabled;
    const http3Enabled = record.domain.http3Enabled === true && httpsEnabled;
    return {
      domain: record.domain.domain,
      path: path.path,
      source: record.kind === 'application_route' ? 'application' : 'static_asset',
      serverIds: [...(record.domain.originServerIds ?? [])],
      httpsStatus: httpsEnabled ? (legacy?.httpsStatus === 'missing' ? 'missing' : legacy?.httpsStatus ?? 'missing') : 'disabled',
      httpsEnabled,
      http2Enabled,
      http3Enabled,
      effectiveHttps: httpsEnabled && legacy?.httpsStatus !== 'missing',
      ...(legacy?.certificateId ? { certificateId: legacy.certificateId } : {}),
      ...(legacy?.certificateName ? { certificateName: legacy.certificateName } : {}),
      ...(record.applicationId ? { applicationId: record.applicationId } : {}),
      ...(record.applicationName ? { applicationName: record.applicationName } : {}),
    };
  }));
  mockFacility = {
    ...mockFacility,
    deploymentServers: [...mockProxyPlane.deploymentServers],
    enabledServers: [...mockProxyPlane.deploymentServers],
    deployments: mockProxyPlane.deployments.map((deployment) => ({ ...deployment })),
    domains,
    staticAssets: facilityRecords.flatMap((record) => (record.staticAssets ?? []).map((asset) => ({ ...asset }))),
    routeSummaries,
    routes: domains.reduce((sum, domain) => sum + domain.paths.length, 0),
    updatedAt: now,
  };
}

function normalizeRecordId(recordId: string) {
  return (recordId ?? '').trim().toLowerCase();
}

export function listMockConfigRecords(): ConfigRecord[] {
  return mockConfigRecords;
}

export function getMockConfigRecord(recordId: string): ConfigRecord | undefined {
  const normalized = normalizeRecordId(recordId);
  return mockConfigRecords.find((record) => record.recordId === normalized);
}

export function deleteMockConfigRecord(recordId: string, version: number): 'deleted' | 'not_found' | 'conflict' | 'unsupported' {
  const normalized = normalizeRecordId(recordId);
  const index = mockConfigRecords.findIndex((record) => record.recordId === normalized);
  if (index < 0) return 'not_found';
  const record = mockConfigRecords[index];
  if (!record) return 'not_found';
  if (record.kind === 'application_route') return 'unsupported';
  if (record.version !== version) return 'conflict';
  mockConfigRecords.splice(index, 1);
  syncMockFacilityFromRecords();
  return 'deleted';
}

export function applyMockConfigRecord(recordId: string): boolean {
  return Boolean(getMockConfigRecord(recordId));
}

const mockGatewayServerNames: Record<string, string> = {
  'srv-edge-sgp': 'Singapore',
  'srv-edge-sgp-02': 'Singapore 2',
  'srv-api-hkg': 'Hong Kong',
  'srv-api-hkg-02': 'Hong Kong 2',
  'srv-edge-lax': 'Los Angeles',
};

/** Latest policy version each mock gateway acknowledged per record. */
const mockGatewayAppliedVersions = new Map<string, Map<string, number>>();

function gatewayNodeIds(record: ConfigRecord): string[] {
  const origins = (record.domain.originServerIds ?? []).filter(Boolean);
  return origins.length ? origins : mockProxyPlane.deploymentServers;
}

function gatewayAppliedMap(record: ConfigRecord, authVer: number): Map<string, number> {
  let applied = mockGatewayAppliedVersions.get(record.recordId);
  if (!applied) {
    applied = new Map();
    gatewayNodeIds(record).forEach((serverId, index) => {
      if (index === 0) applied!.set(serverId, authVer);
      else if (index === 1) applied!.set(serverId, Math.max(0, authVer - 1));
    });
    mockGatewayAppliedVersions.set(record.recordId, applied);
  }
  return applied;
}

/** GET /config-records/{domain}/gateway-auth/status (mock projection). */
export function getMockGatewayAuthStatus(recordId: string): GatewayAuthStatus | undefined {
  const record = getMockConfigRecord(recordId);
  if (!record) return undefined;
  const authVer = normalizeMockAuthVer(record.domain.authVer);
  const applied = gatewayAppliedMap(record, authVer);
  const nodes = gatewayNodeIds(record).map((serverId, index) => {
    const serverName = mockGatewayServerNames[serverId] ?? serverId;
    const appliedAuthVer = applied.get(serverId) ?? authVer;
    if (index === 2) {
      return { serverId, serverName, status: 'incompatible', detail: 'Agent does not advertise the gateway-auth capability.' };
    }
    if (index === 3) {
      return { serverId, serverName, status: 'offline', detail: 'Agent is not connected to the Panel.', appliedAuthVer };
    }
    if (index >= 4) {
      return { serverId, serverName, status: 'failed', detail: 'Gateway reported a policy apply error.', appliedAuthVer };
    }
    return {
      serverId,
      serverName,
      status: appliedAuthVer < authVer ? 'syncing' : 'active',
      appliedAuthVer: record.domain.authEnabled ? appliedAuthVer : authVer,
    };
  });
  return {
    domain: record.recordId,
    authEnabled: record.domain.authEnabled === true,
    authVer,
    strictOffline: record.domain.authStrictOffline === true,
    nodes,
  };
}

/** POST /config-records/{domain}/gateway-auth/invalidate (mock: bump version + authVer). */
export function invalidateMockGatewayAuth(recordId: string): ConfigRecord | undefined {
  const record = getMockConfigRecord(recordId);
  if (!record) return undefined;
  const nextAuthVer = normalizeMockAuthVer(record.domain.authVer) + 1;
  record.version += 1;
  record.domain = { ...record.domain, authVer: nextAuthVer, version: record.version };
  record.updatedAt = now;
  // Applied versions stay at the previous value so capable nodes report syncing
  // until a new ACK arrives, mirroring the real rollout.
  syncMockFacilityFromRecords();
  return record;
}

export function saveMockProxyPlane(input: ProxyPlaneSaveInput): ProxyPlaneState {
  mockProxyPlane = {
    ...mockProxyPlane,
    deploymentServers: [...(input.deploymentServers ?? [])],
    updatedAt: now,
  };
  mockFacility = {
    ...mockFacility,
    version: mockFacility.version + 1,
    deploymentServers: [...mockProxyPlane.deploymentServers],
    enabledServers: [...mockProxyPlane.deploymentServers],
    updatedAt: now,
  };
  return mockProxyPlane;
}

function normalizeMockImageUpdateIntervalSeconds(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 600 ? value : 0;
}

function normalizeMockServiceTokenOfflineGraceSeconds(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 3600 ? value : 0;
}

const defaultFacilitySettings: FacilitySettings = {
  httpPortMode: 'serve',
  imageAutoUpdateEnabled: true,
  imageUpdateIntervalSeconds: 0,
  serviceTokenOfflineGraceSeconds: 0,
  customHttpDirectives: [],
  hsts: { enabled: false, maxAgeSeconds: 31536000, includeSubDomains: false },
  serverTokens: 'off',
  clientMaxBodySize: '50m',
  tlsMinVersion: '1.2',
};

/** PUT /facility-apps/reverse-proxy/settings：CAS（可选 version）后返回完整配置。 */
export function saveMockFacilitySettings(input: FacilitySettingsSaveInput): ReverseProxyConfig {
  const current = mockFacility.settings ?? defaultFacilitySettings;
  mockFacility = {
    ...mockFacility,
    version: mockFacility.version + 1,
    settings: {
      httpPortMode: input.httpPortMode === 'redirect' ? 'redirect' : 'serve',
      imageAutoUpdateEnabled: input.imageAutoUpdateEnabled !== false,
      imageUpdateIntervalSeconds: normalizeMockImageUpdateIntervalSeconds(input.imageUpdateIntervalSeconds),
      serviceTokenOfflineGraceSeconds: normalizeMockServiceTokenOfflineGraceSeconds(input.serviceTokenOfflineGraceSeconds),
      customHttpDirectives: [...(input.customHttpDirectives ?? [])],
      hsts: { ...current.hsts, ...(input.hsts ?? {}) },
      serverTokens: input.serverTokens === 'on' ? 'on' : 'off',
      clientMaxBodySize: (input.clientMaxBodySize ?? '').trim() || '50m',
      tlsMinVersion: input.tlsMinVersion === '1.3' ? '1.3' : '1.2',
      securityHeaders: input.securityHeaders ?? current.securityHeaders,
      rateLimit: input.rateLimit ?? current.rateLimit,
      realIp: input.realIp ?? current.realIp,
      ipAccess: input.ipAccess ?? current.ipAccess,
      threatDetection: input.threatDetection ?? current.threatDetection,
    },
    updatedAt: now,
  };
  return mockFacility;
}

/** POST /facility-apps/reverse-proxy/image/check → 202 {taskId}，并刷新投影状态。 */
export function mockCheckFacilityImage(): ProxyImageActionResponse {
  const image = mockFacility.image;
  if (image) {
    mockFacility = {
      ...mockFacility,
      image: {
        ...image,
        checkedAt: now,
        updatedAt: now,
        status: image.updateAvailable ? 'update_available' : 'up_to_date',
        servers: image.servers.map((server) => ({ ...server, checkedAt: now })),
      },
      updatedAt: now,
    };
  }
  return { taskId: `task-facility-image-check-${Date.now()}` };
}

/** POST /facility-apps/reverse-proxy/image/update（confirm 必须为 true）。 */
export function mockUpdateFacilityImage(): ProxyImageActionResponse {
  const image = mockFacility.image;
  if (image) {
    mockFacility = {
      ...mockFacility,
      image: {
        ...image,
        previousDigest: image.observedDigest,
        observedDigest: image.targetDigest,
        status: 'up_to_date',
        updateAvailable: false,
        autoUpdateFailures: 0,
        failedDigest: '',
        lastError: '',
        updatedAt: now,
        servers: image.servers.map((server) => ({
          ...server,
          previousDigest: server.observedDigest,
          observedDigest: server.targetDigest,
          status: 'up_to_date',
          autoUpdateFailures: 0,
          failedDigest: '',
          lastError: '',
        })),
      },
      updatedAt: now,
    };
  }
  return { taskId: `task-facility-image-update-${Date.now()}` };
}

/** POST /facility-apps/reverse-proxy/image/rollback：回到上一 digest 并固定（pinned）。 */
export function mockRollbackFacilityImage(input: ProxyImageRollbackInput): ProxyImageActionResponse {
  const image = mockFacility.image;
  if (!image) return { skipped: true };
  const target = (input.digest ?? '').trim() || image.previousDigest || '';
  if (!target) {
    // 与后端一致：没有可回滚目标时是幂等空操作（200 + skipped）。
    return { skipped: true, pinned: Boolean(image.pinned), status: image.status };
  }
  const previousObserved = image.observedDigest;
  mockFacility = {
    ...mockFacility,
    image: {
      ...image,
      targetDigest: target,
      observedDigest: target,
      previousDigest: previousObserved,
      status: 'pinned',
      updateAvailable: false,
      pinned: true,
      lastError: '',
      updatedAt: now,
      servers: image.servers.map((server) => ({
        ...server,
        previousDigest: server.observedDigest,
        targetDigest: target,
        observedDigest: target,
        status: 'pinned',
        pinned: true,
        lastError: '',
      })),
    },
    updatedAt: now,
  };
  return { taskId: `task-facility-image-rollback-${Date.now()}` };
}

/** POST /facility-apps/reverse-proxy/image/resume：清除 pinned，恢复自动更新。 */
export function mockResumeFacilityImage(): ProxyImageState {
  const image = mockFacility.image;
  if (!image) return { reference: '', status: 'unknown', servers: [] };
  const resumed: ProxyImageState = {
    ...image,
    status: 'up_to_date',
    pinned: false,
    autoUpdatePaused: false,
    autoUpdateFailures: 0,
    failedDigest: '',
    lastError: '',
    updatedAt: now,
    servers: image.servers.map((server) => ({
      ...server,
      status: 'up_to_date',
      pinned: false,
      autoUpdatePaused: false,
      autoUpdateFailures: 0,
      failedDigest: '',
      lastError: '',
    })),
  };
  mockFacility = { ...mockFacility, image: resumed, updatedAt: now };
  return resumed;
}

for (const app of mockApplications) {
  app.persistentServers = app.persistentPath ? [...app.deploymentServers] : [];
  app.hasPersistentData = Boolean(app.persistentPath || app.persistentServers.length);
  // Object-level auto-update开关默认开；旧数据缺字段时归一化为 true。
  app.autoUpdateEnabled = app.autoUpdateEnabled !== false;
}

export function mockApplicationSummaries(): ApplicationSummaryDto[] {
  return mockApplications.map((app) => {
    const runtime = runtimes[app.id];
    return {
      id: app.id,
      name: app.name,
      enabled: app.enabled,
      imageReference: app.imageReference,
      instanceCount: runtime?.instances.length ?? 0,
      healthyInstanceCount: runtime?.healthyInstanceCount ?? 0,
      abnormalInstanceCount: runtime?.abnormalInstanceCount ?? 0,
      deployingInstanceCount: runtime?.deployingInstanceCount ?? 0,
      jobId: app.jobId,
      namespace: app.namespace,
      runtimeStatus: app.runtimeStatus,
      planningError: app.planningError,
      reconcileStopped: app.reconcileStopped,
      imageUpdateAvailable: app.imageUpdateAvailable,
      lastError: app.lastError,
      updatedAt: app.updatedAt,
    };
  });
}

const appSessions = new Map<string, ApplicationEditSession>();
const facilitySessions = new Map<string, FacilityEditSession>();

export function appRuntime(id: string) {
  return runtimes[id];
}

const logLines: Record<string, string[]> = {
  'app-storefront': [
    '[info] listening on :8080',
    '[info] route / resolved',
    '[warn] upstream retry from core-1',
    '[info] checkout session created sid=cs_test_01',
    '[info] inventory cache hit sku=sku-441',
  ],
  'app-api': [
    '[info] public-api ready region=apac',
    '[info] GET /v1/health 200 4ms',
    '[info] GET /v1/orders 200 18ms',
    '[warn] rate limit soft threshold crossed for tenant=acme',
  ],
  'app-billing': [
    '[info] billing-portal ready',
    '[info] webhook signature verified provider=stripe',
    '[info] invoice finalized id=in_1042',
  ],
  'app-webhook': [
    '[info] webhook-ingress listening on :8091',
    '[info] accepted delivery id=deliv_88 source=github',
    '[warn] retry scheduled for delivery id=deliv_91',
  ],
  'app-media': [
    '[info] transcoder worker online gpu=1',
    '[info] job job_221 queued preset=slow',
    '[info] job job_220 completed duration=42s',
  ],
  'app-canary-broken': [
    '[error] readiness probe failed path=/ready status=503',
    '[error] circuit open after 3 consecutive failures',
    '[warn] traffic weight reduced to 0',
  ],
  'app-analytics': [
    '[error] worker exited code=137',
    '[warn] batch flush deferred because clickhouse is slow',
    '[info] residual workers still processing shard=2',
  ],
};

export function appLogs(id: string, instanceId: string): LogResult {
  const instance = runtimes[id]?.instances.find(item => (item.instanceId || item.id) === instanceId);
  if (!instance) throw new Error('Application instance was not found.');
  if (id === 'app-worker') throw new Error('Runtime log stream is temporarily unavailable.');
  const lines = logLines[id] ?? [
    `[info] ${id} runtime attached`,
    '[info] health endpoint responded 200',
    '[debug] metrics scrape completed',
  ];
  return {
    instanceId,
    containerName: instance.containerName,
    type: 'stdout',
    logs: lines.join('\n'),
  };
}

export function appOperation(id: string, operation: string): OperationResult | null {
  const app = mockApplications.find((item) => item.id === id);
  if (!app) return null;
  if (operation === 'stop') app.enabled = false;
  if (operation === 'deploy' || operation === 'restart') {
    if (app.deploymentMode === 'selected' && !(app.deploymentServers?.length)) {
      app.enabled = false;
      app.runtimeStatus = 'stopped';
      throw new Error('application_deployment_servers_required');
    }
    app.enabled = true;
  }
  if (operation === 'image/update') {
    if (app.deploymentMode === 'selected' && !(app.deploymentServers?.length)) {
      app.enabled = false;
      app.runtimeStatus = 'stopped';
      throw new Error('application_disabled');
    }
    app.imageUpdateAvailable = false;
  }
  app.runtimeStatus = operation === 'deploy' ? 'deploying' : app.runtimeStatus;
  return { taskId: `task-${operation.replace('/', '-')}-${Date.now()}`, application: app, runtime: runtimes[id] };
}

export function pruneServerFromMockApplications(serverId: string) {
  for (const app of mockApplications) {
    if (app.deploymentMode !== 'selected' || !app.deploymentServers?.length) continue;
    const filtered = app.deploymentServers.filter((id) => id !== serverId);
    if (filtered.length !== app.deploymentServers.length) {
      app.deploymentServers = filtered;
      if (filtered.length === 0) {
        app.enabled = false;
        app.runtimeStatus = 'stopped';
      }
      app.updatedAt = now;
    }
  }
}

export function deleteApp(id: string) {
  const index = mockApplications.findIndex((item) => item.id === id);
  if (index < 0) return false;
  mockApplications.splice(index, 1);
  return true;
}

export function listAppFiles(applicationId: string): ApplicationFile[] | null {
  const app = mockApplications.find((item) => item.id === applicationId);
  if (!app) return null;
  const files: ApplicationFile[] = [
    {
      name: 'app.yaml',
      kind: 'binary',
      contentType: 'text/yaml',
      size: app.specYaml.length,
      sha256: `sha-spec-${applicationId}`,
      createdAt: app.createdAt,
      updatedAt: app.updatedAt,
    },
  ];
  if (app.persistentPath) {
    files.push({
      name: 'persistent/',
      kind: 'binary',
      contentType: 'application/vnd.panel.directory',
      size: 0,
      sha256: `sha-persistent-${applicationId}`,
      createdAt: app.createdAt,
      updatedAt: app.updatedAt,
    });
  }
  return files;
}

export function deployedAppFileContent(applicationId: string, fileName: string): { name: string; contentType: string; content: string } | null {
  const app = mockApplications.find((item) => item.id === applicationId);
  if (!app) return null;
  if (fileName === 'app.yaml') return { name: fileName, contentType: 'text/yaml', content: app.specYaml };
  return null;
}

export function beginAppSession(applicationId?: string): ApplicationEditSession {
  const app = mockApplications.find((item) => item.id === applicationId);
  const deploymentMode = app?.deploymentMode === 'selected' ? 'selected' : 'all';
  const deploymentServers = app?.deploymentServers ?? [];
  const enabled = deploymentMode === 'selected' && deploymentServers.length === 0 ? false : (app?.enabled ?? true);
  const session: ApplicationEditSession = {
    id: `aedit-${Date.now()}`,
    applicationId,
    clientDraftKey: applicationId ? `application:${applicationId}` : 'application:create',
    state: 'active',
    baseResourceVersion: { value: String(app?.version ?? 0), updatedAt: now },
    draft: {
      name: app?.name ?? '',
      enabled,
      autoUpdateEnabled: app?.autoUpdateEnabled !== false,
      specYaml: app?.specYaml ?? '',
      deploymentMode,
      deploymentServers,
      reverseProxy: app?.reverseProxy ?? [],
    },
    revision: 1,
    files: [{ name: 'env-template', kind: 'template', contentType: 'text/plain', size: 12, sha256: 'sha-env', contentBase64: 'SE9TVD17eyBob3N0IH19Cg==', createdAt: now, updatedAt: now }],
    idleExpiresAt: '2026-07-22T08:00:00.000Z',
    absoluteExpiresAt: '2026-07-28T08:00:00.000Z',
    createdAt: now,
    updatedAt: now,
  };
  appSessions.set(session.id, session);
  return session;
}

export function appSession(id: string) {
  return appSessions.get(id);
}

export function patchAppSession(id: string, draft: ApplicationEditSession['draft']) {
  const session = appSessions.get(id);
  if (!session) return null;
  const deploymentServers = draft.deploymentMode === 'selected' ? [...(draft.deploymentServers ?? [])] : [];
  const enabled = draft.deploymentMode === 'selected' && deploymentServers.length === 0 ? false : draft.enabled;
  session.draft = {
    ...draft,
    deploymentServers,
    enabled,
  };
  session.revision += 1;
  session.updatedAt = now;
  return session;
}

export function getAppFile(id: string, fileName: string) {
  const file = appSessions.get(id)?.files.find((item) => item.name === fileName);
  return file ? { ...file, contentBase64: file.contentBase64 ?? '' } : null;
}

export function putAppFile(id: string, fileName: string, input: { name: string; kind: string; contentType: string; contentBase64: string }) {
  const session = appSessions.get(id);
  if (!session) return null;
  session.files = session.files.filter((file) => file.name !== fileName);
  session.files.push({ name: input.name, kind: input.kind, contentType: input.contentType, size: input.contentBase64.length, sha256: `sha-${fileName}`, contentBase64: input.contentBase64, createdAt: now, updatedAt: now });
  session.revision += 1;
  return session;
}

export function uploadAppArchive(id: string, input: { name: string; filename: string; size: number; contentType: string }) {
  const session = appSessions.get(id);
  if (!session) return null;
  const name = input.name.trim() || input.filename;
  session.files = session.files.filter((file) => file.name !== name);
  session.files.push({
    name,
    kind: 'archive',
    contentType: input.contentType,
    size: input.size,
    sha256: `sha-${name}`,
    createdAt: now,
    updatedAt: now,
  });
  session.revision += 1;
  session.updatedAt = now;
  return session;
}

export function uploadAppFile(id: string, fileName: string, input: { name: string; filename: string; size: number; contentType: string }) {
  const session = appSessions.get(id);
  if (!session) return null;
  const name = input.name.trim() || input.filename;
  session.files = session.files.filter((file) => file.name !== name);
  session.files.push({
    name,
    kind: 'binary',
    contentType: input.contentType,
    size: input.size,
    sha256: `sha-${name}`,
    createdAt: now,
    updatedAt: now,
  });
  session.revision += 1;
  session.updatedAt = now;
  return session;
}

export function appFileContent(id: string, fileName: string): { name: string; contentType: string; content: string } | null {
  const file = appSessions.get(id)?.files.find((item) => item.name === fileName);
  if (!file) return null;
  return {
    name: file.name,
    contentType: file.contentType || 'application/octet-stream',
    content: decodeBase64(file.contentBase64 ?? ''),
  };
}

function decodeBase64(value: string) {
  const binary = atob(value);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder('utf-8').decode(bytes);
}

export function deleteAppFile(id: string, fileName: string) {
  const session = appSessions.get(id);
  if (!session) return null;
  session.files = session.files.filter((file) => file.name !== fileName);
  session.revision += 1;
  return session;
}

export function appDiagnostics(session: ApplicationEditSession): Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (!session.draft.name.trim()) issues.push({ code: 'application_name_required', severity: 'error', field: 'name', message: 'Application name is required.' });
  if (session.draft.name.includes('conflict')) issues.push({ code: 'resource_version_conflict', severity: 'error', message: 'Application changed while editing.' });
  if (session.draft.specYaml.length > 800) issues.push({ code: 'application_long_config', severity: 'warning', field: 'specYaml', message: 'Configuration is long; preview before committing.' });
  if ((session.draft.reverseProxy ?? []).some((rule) => !isValidMockClientMaxBodySize(rule.clientMaxBodySize))) {
    issues.push({ code: 'application_reverse_proxy_client_max_body_size_invalid', severity: 'error', field: 'reverseProxy', message: 'A reverse-proxy request body limit must use nginx size syntax between 1k and 1024m.' });
  }
  return issues;
}

export function commitAppSession(id: string) {
  const session = appSessions.get(id);
  if (!session) return null;
  if (session.draft.name.includes('conflict')) throw new Error('Application changed while editing.');
  if (session.draft.name.includes('commit-fail')) throw new Error('Commit failed after preview.');
  const deploymentMode = session.draft.deploymentMode === 'selected' ? 'selected' : 'all';
  const deploymentServers = deploymentMode === 'selected' ? [...(session.draft.deploymentServers ?? [])] : [];
  const enabled = deploymentMode === 'selected' && deploymentServers.length === 0 ? false : session.draft.enabled;
  const app: ApplicationDto = {
    id: session.applicationId || `app-${Date.now()}`,
    version: Number(session.baseResourceVersion.value || 0) + 1,
    kind: 'application',
    name: session.draft.name,
    enabled,
    autoUpdateEnabled: session.draft.autoUpdateEnabled !== false,
    specYaml: session.draft.specYaml,
    deploymentMode,
    deploymentServers,
    reverseProxy: session.draft.reverseProxy,
    generation: 1,
    specHash: `sha-${Date.now()}`,
    imageReference: imageFromSpec(session.draft.specYaml),
    imageUpdateAvailable: false,
    jobId: `panel-${session.draft.name}`,
    namespace: 'default',
    runtimeStatus: enabled ? 'deploying' : 'stopped',
    createdAt: now,
    updatedAt: now,
  };
  const index = mockApplications.findIndex((item) => item.id === app.id);
  if (index >= 0) mockApplications[index] = app;
  else mockApplications.unshift(app);
  return {
    application: app,
    resourceVersion: { value: String(app.version), updatedAt: now },
    applyRequested: false,
    applyNeeded: app.enabled,
    applyAction: app.enabled ? 'deploy' : '',
    diagnostics: [],
  };
}

export function restorePersistentData(id: string): OperationResult | null {
  const app = mockApplications.find((item) => item.id === id);
  if (!app) return null;
  app.runtimeStatus = app.enabled ? 'deploying' : app.runtimeStatus;
  app.updatedAt = now;
  return {
    taskId: `task-persistent-restore-${Date.now()}`,
    application: app,
    runtime: runtimes[id],
  };
}

export function beginFacilitySession(recordId: string, draft?: FacilityRouteDomain): FacilityEditSession | null {
  const normalized = normalizeRecordId(recordId);
  if (!normalized) return null;
  const record = getMockConfigRecord(normalized);
  const source = draft ?? record?.domain;
  if (!source) return null;
  const seeded: FacilityRouteDomain = cloneFacilityDomainValue(source);
  if (!seeded.domain) seeded.domain = normalized;
  seeded.version = record ? (record.domain?.version ?? record.version) : 0;
  const session: FacilityEditSession = {
    id: `fedit-${Date.now()}-${facilitySessions.size + 1}`,
    clientDraftKey: `facility:reverse-proxy:${normalized}`,
    recordId: normalized,
    state: 'active',
    baseResourceVersion: { value: String(record?.version ?? 0), updatedAt: record?.updatedAt ?? now },
    draft: seeded,
    revision: 1,
    assets: (record?.staticAssets ?? []).map((asset) => ({ name: asset.name, kind: asset.kind, contentMode: asset.contentMode, filename: asset.filename, size: asset.size, sha256: asset.sha256, createdAt: asset.createdAt, updatedAt: asset.updatedAt })),
    idleExpiresAt: '2026-07-22T08:00:00.000Z',
    absoluteExpiresAt: '2026-07-28T08:00:00.000Z',
    createdAt: now,
    updatedAt: now,
  };
  facilitySessions.set(session.id, session);
  return session;
}

export function facilitySession(id: string) {
  return facilitySessions.get(id);
}

export function patchFacilitySession(id: string, draft: FacilityEditSession['draft']) {
  const session = facilitySessions.get(id);
  if (!session) return null;
  session.draft = draft;
  session.revision += 1;
  return session;
}

export function putFacilityAsset(id: string, assetName: string, input: { name: string; kind: string; contentMode?: 'text' | 'binary'; filename: string; size: number }) {
  const session = facilitySessions.get(id);
  if (!session) return null;
  session.assets = session.assets.filter((asset) => asset.name !== assetName);
  session.assets.push({
    name: input.name,
    kind: input.kind,
    contentMode: input.contentMode ?? 'binary',
    filename: input.filename,
    size: input.size,
    sha256: `sha-${assetName}`,
    createdAt: now,
    updatedAt: now,
  });
  session.revision += 1;
  session.updatedAt = now;
  return session;
}

export function deleteFacilityAsset(id: string, assetName: string) {
  const session = facilitySessions.get(id);
  if (!session) return null;
  session.assets = session.assets.filter((asset) => asset.name !== assetName);
  session.revision += 1;
  session.updatedAt = now;
  return session;
}

export function facilityAssetContent(id: string, assetName: string): { name: string; contentType: string; content: string } | null {
  const asset = facilitySessions.get(id)?.assets.find((item) => item.name === assetName);
  if (!asset) return null;
  return {
    name: asset.filename || asset.name,
    contentType: asset.contentMode === 'text' ? 'text/plain' : 'application/octet-stream',
    content: `mock facility edit asset: ${assetName}\n`,
  };
}

export function facilityStaticAssetContent(recordId: string, assetName: string): { name: string; contentType: string; content: string } | null {
  const record = getMockConfigRecord(recordId);
  const asset = record?.staticAssets?.find((item) => item.name === assetName);
  if (!record || !asset) return null;
  return {
    name: asset.filename || asset.name,
    contentType: asset.contentMode === 'text' ? 'text/plain' : 'application/octet-stream',
    content: `mock static asset: ${assetName} (record ${record.recordId})\n`,
  };
}

export function facilityDiagnostics(session: FacilityEditSession): Diagnostic[] {
  const issues: Diagnostic[] = [];
  const sourceRecordId = normalizeRecordId(session.recordId);
  const targetDomain = normalizeRecordId(session.draft.domain);
  if (!targetDomain) issues.push({ code: 'facility_domain_required', severity: 'error', field: 'domain', message: 'Domain is required.' });
  if ((session.draft.domain ?? '').includes('conflict')) issues.push({ code: 'facility_domain_owner_conflict', severity: 'error', message: 'Domain is already used by another route.' });
  if (targetDomain) {
    const duplicate = mockConfigRecords.find((record) => record.recordId === targetDomain && record.recordId !== sourceRecordId);
    if (duplicate) {
      issues.push(
        duplicate.kind === 'facility_domain'
          ? { code: 'facility_domain_duplicate', severity: 'error', field: 'domain', message: 'Reverse proxy domain is duplicated.' }
          : { code: 'facility_domain_owner_conflict', severity: 'error', field: 'domain', message: 'Domain is already used by another route.' },
      );
    }
  }
  if (!(session.draft.originServerIds ?? []).length) issues.push({ code: 'facility_origin_servers_required', severity: 'error', field: 'originServerIds', message: 'At least one origin server is required.' });
  if (!isValidMockClientMaxBodySize(session.draft.clientMaxBodySize)) {
    issues.push({ code: 'facility_client_max_body_size_invalid', severity: 'error', field: 'clientMaxBodySize', message: 'The request body limit must use nginx size syntax between 1k and 1024m.' });
  }
  if (JSON.stringify(session.draft).length > 1200) issues.push({ code: 'facility_long_config', severity: 'warning', message: 'Gateway configuration is long.' });
  return issues;
}

function affectedGatewaysForRecord(domain: FacilityRouteDomain): string[] {
  const origins = new Set(domain.originServerIds ?? []);
  const affected = new Set(origins);
  const relays = domain.anyAccess?.enabled ? (domain.anyAccess.relayServerIds ?? []) : [];
  if (relays.length) {
    for (const serverId of relays) affected.add(serverId);
  } else if (domain.anyAccess?.enabled) {
    for (const serverId of mockProxyPlane.deploymentServers) {
      if (!origins.has(serverId)) affected.add(serverId);
    }
  }
  return [...affected].filter((serverId) => mockProxyPlane.deploymentServers.includes(serverId));
}

export function commitFacilitySession(id: string) {
  const session = facilitySessions.get(id);
  if (!session) return null;
  if ((session.draft.domain ?? '').includes('commit-fail')) throw new Error('Gateway commit failed after preview.');
  const sourceRecordId = normalizeRecordId(session.recordId);
  const targetRecordId = normalizeRecordId(session.draft.domain) || sourceRecordId;
  const existingIndex = mockConfigRecords.findIndex((record) => record.recordId === sourceRecordId);
  const existing = existingIndex >= 0 ? mockConfigRecords[existingIndex] : undefined;
  const conflict = mockConfigRecords.find((record) => record.recordId === targetRecordId && record.recordId !== sourceRecordId);
  if (conflict) {
    const code = conflict.kind === 'facility_domain' ? 'facility_domain_duplicate' : 'facility_domain_owner_conflict';
    throw Object.assign(
      new Error(code === 'facility_domain_duplicate' ? 'Reverse proxy domain is duplicated.' : 'Domain is already used by another route.'),
      { code },
    );
  }
  const version = (existing?.version ?? 0) + 1;
  const domain = cloneFacilityDomainValue(session.draft);
  domain.domain = targetRecordId;
  domain.version = version;
  const record: ConfigRecord = {
    recordId: targetRecordId,
    kind: existing?.kind ?? 'facility_domain',
    version,
    domain,
    staticAssets: session.assets.map((asset) => ({
      name: asset.name,
      kind: asset.kind,
      contentMode: asset.contentMode,
      filename: asset.filename,
      size: asset.size,
      sha256: asset.sha256,
      createdAt: asset.createdAt,
      updatedAt: asset.updatedAt,
    })),
    updatedAt: now,
  };
  if (existing?.applicationId) record.applicationId = existing.applicationId;
  if (existing?.applicationName) record.applicationName = existing.applicationName;
  if (existingIndex >= 0) mockConfigRecords[existingIndex] = record;
  else mockConfigRecords.push(record);
  syncMockFacilityFromRecords();
  session.state = 'committed';
  session.committedAt = now;
  const affected = [...new Set([
    ...(existing ? affectedGatewaysForRecord(existing.domain) : []),
    ...affectedGatewaysForRecord(domain),
  ])];
  const result = {
    record,
    config: mockFacility,
    resourceVersion: { value: String(version), updatedAt: now },
    applyRequested: false,
    applyNeeded: affected.length > 0,
    applyServerIds: affected,
    stopServerIds: [] as string[],
    diagnostics: [] as Diagnostic[],
  };
  session.commitResult = result;
  return result;
}

export function data<T>(payload: T, status = 200) {
  return new Response(JSON.stringify({ data: payload } satisfies ApiEnvelope<T>), { status, headers: { 'Content-Type': 'application/json' } });
}

function imageFromSpec(spec: string) {
  const line = spec.split('\n').find((item) => item.trim().startsWith('image:'));
  return line?.split(':').slice(1).join(':').trim() || 'nginx:1.28-alpine';
}

export let mockStorageShare: StorageShareConfig = {
  id: 'storage-share',
  version: 1,
  servers: [],
  enabled: false,
  partitions: [],
  updatedAt: now,
};

export function saveStorageShare(input: StorageShareSaveInput): StorageShareConfig {
  mockStorageShare = {
    ...mockStorageShare,
    version: mockStorageShare.version + 1,
    servers: (input.servers ?? []).map((item) => ({ serverId: item.serverId, root: item.root })),
    enabled: (input.servers?.length ?? 0) > 0,
    lastError: undefined,
    updatedAt: now,
  };
  return mockStorageShare;
}

export function uninstallStorageShare(): void {
  mockStorageShare = {
    ...mockStorageShare,
    version: mockStorageShare.version + 1,
    servers: [],
    enabled: false,
    updatedAt: now,
  };
}

export function deleteStoragePartition(partitionId: string): boolean {
  const before = mockStorageShare.partitions.length;
  mockStorageShare = {
    ...mockStorageShare,
    partitions: mockStorageShare.partitions.filter((partition) => partition.id !== partitionId),
    updatedAt: now,
  };
  return mockStorageShare.partitions.length !== before;
}
