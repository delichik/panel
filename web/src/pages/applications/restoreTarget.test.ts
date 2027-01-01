import { describe, expect, it } from 'vitest';
import type { ApplicationRuntime } from '@/types/applications';
import { applicationRestoreTarget } from './model';

function runtimeWith(instances: ApplicationRuntime['instances']): ApplicationRuntime {
  return {
    applicationId: 'app-1',
    runtimeId: 'runtime-1',
    status: 'deployed',
    instances,
    observedAt: '2027-01-01T00:00:00Z',
  };
}

describe('applicationRestoreTarget', () => {
  it('resolves the node of the only runtime instance (regardless of deployment mode)', () => {
    const target = applicationRestoreTarget(
      { deploymentMode: 'all', deploymentServers: [] },
      runtimeWith([{ serverId: 'srv-a', serverName: 'node-a' }]),
      {},
    );
    expect(target).toEqual({ kind: 'runtime', serverId: 'srv-a', label: 'node-a' });
  });

  it('prefers the server name map for the runtime node label', () => {
    const target = applicationRestoreTarget(
      { deploymentMode: 'selected', deploymentServers: ['srv-a'] },
      runtimeWith([{ serverId: 'srv-a', serverName: 'stale-name' }]),
      { 'srv-a': 'fresh-name' },
    );
    expect(target).toEqual({ kind: 'runtime', serverId: 'srv-a', label: 'fresh-name' });
  });

  it('does not guess a node name when instances span several servers', () => {
    const target = applicationRestoreTarget(
      { deploymentMode: 'selected', deploymentServers: ['srv-a'] },
      runtimeWith([{ serverId: 'srv-a' }, { serverId: 'srv-b' }]),
      { 'srv-a': 'node-a', 'srv-b': 'node-b' },
    );
    expect(target).toEqual({ kind: 'runtime' });
  });

  it('falls back to the single deployment target when there are no runtime instances', () => {
    const target = applicationRestoreTarget(
      { deploymentMode: 'selected', deploymentServers: ['srv-only'] },
      runtimeWith([]),
      { 'srv-only': 'node-only' },
    );
    expect(target).toEqual({ kind: 'deployment', serverId: 'srv-only', label: 'node-only' });
  });

  it('stays unknown when there is no runtime instance and no single deployment target', () => {
    expect(applicationRestoreTarget({ deploymentMode: 'all', deploymentServers: [] }, runtimeWith([]))).toEqual({ kind: 'unknown' });
    expect(
      applicationRestoreTarget({ deploymentMode: 'selected', deploymentServers: ['srv-a', 'srv-b'] }, runtimeWith([])),
    ).toEqual({ kind: 'unknown' });
  });

  it('stays unknown until runtime detail has loaded', () => {
    expect(
      applicationRestoreTarget({ deploymentMode: 'selected', deploymentServers: ['srv-a'] }, null),
    ).toEqual({ kind: 'unknown' });
  });
});
