import { describe, expect, it } from 'vitest';
import { translate } from '@/i18n';
import type { LifecycleOperation } from '@/types/applications';
import type { ReverseProxyConfig } from '@/types/facilityApps';
import { gatewayDeploymentFailure, gatewayFailureMessage, gatewayReconcileFailure } from './gatewayFailure';

function operation(overrides: Partial<LifecycleOperation> = {}): LifecycleOperation {
  return {
    id: 'job-1',
    applicationId: 'facility-reverse-proxy',
    type: 'application_deploy',
    status: 'failed_retryable',
    generation: 1,
    createdAt: '2026-12-31T04:00:00Z',
    updatedAt: '2026-12-31T05:00:00Z',
    ...overrides,
  };
}

function config(overrides: Partial<ReverseProxyConfig> = {}): ReverseProxyConfig {
  return {
    id: 'reverse-proxy',
    version: 1,
    deploymentServers: ['srv-ppla'],
    domains: [],
    staticAssets: [],
    routeSummaries: [],
    applicationRoutes: [],
    updatedAt: '2026-12-31T05:00:00Z',
    routes: 0,
    enabledServers: [],
    ...overrides,
  };
}

describe('gatewayFailure', () => {
  it('surfaces the failed node step and exact error instead of a generic pause notice', () => {
    const op = operation({
      stage: 'image_preflight',
      errorCode: 'image_preflight_failed',
      error: '/docker-entrypoint.sh: exec: line 47: /usr/local/openresty/nginx/sbin/nginx: not found',
      errorDetail: 'old nginx image still selected',
    });
    const deployment = { serverId: 'srv-ppla', serverName: 'PPFlight LosAngeles', observedState: 'failed', operation: op };
    const failure = gatewayReconcileFailure(config({
      reconcileStopped: true,
      deployments: [deployment],
      operation: op,
    }));
    expect(gatewayDeploymentFailure(deployment)).toMatchObject({ stage: 'image_preflight', code: 'image_preflight_failed' });
    expect(failure).toMatchObject({ serverName: 'PPFlight LosAngeles', error: op.error, detail: 'old nginx image still selected' });
    expect(gatewayFailureMessage(failure!, translate)).toContain('/usr/local/openresty/nginx/sbin/nginx: not found');
    expect(gatewayFailureMessage(failure!, translate)).toContain('old nginx image still selected');
  });

  it('includes the first real nginx output line when the error itself is only an exit code', () => {
    const failure = gatewayReconcileFailure(config({
      reconcileStopped: true,
      deployments: [{
        serverId: 'srv-ppla',
        serverName: 'PPFlight LosAngeles',
        observedState: 'failed',
        operation: operation({
          stage: 'image_preflight',
          error: 'image preflight command exited with code 1',
          errorDetail: 'nginx: [emerg] unknown directive "foo" in /etc/panel-nginx/nginx.conf:1\ntest failed',
        }),
      }],
    }));
    const message = gatewayFailureMessage(failure!, translate);
    expect(message).toContain('image preflight command exited with code 1');
    expect(message).toContain('nginx: [emerg] unknown directive "foo"');
    expect(message).not.toContain('test failed');
  });

  it('falls back to the newest failed node and then to the persisted config error', () => {
    const older = operation({ id: 'job-old', updatedAt: '2026-12-31T04:00:00Z', error: 'older failure' });
    const newer = operation({ id: 'job-new', serverId: 'srv-oracle', error: 'newer failure' });
    const failure = gatewayReconcileFailure(config({
      reconcileStopped: true,
      deployments: [
        { serverId: 'srv-old', observedState: 'failed', operation: older },
        { serverId: 'srv-new', observedState: 'failed', operation: newer },
      ],
    }));
    expect(failure?.error).toBe('newer failure');
    expect(gatewayReconcileFailure(config({ lastError: 'gateway config rejected' }))?.error).toBe('gateway config rejected');
    expect(gatewayReconcileFailure(config({ deployments: [{ serverId: 'srv-1', observedState: 'running', operation: operation({ status: 'succeeded', error: '' }) }] }))).toBeNull();
  });
});
