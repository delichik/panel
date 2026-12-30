import { describe, expect, it } from 'vitest';
import { getMockGatewayAuthStatus, invalidateMockGatewayAuth } from './applications';

describe('mock gateway-auth record endpoints', () => {
  it('projects active and syncing nodes for a saved domain', () => {
    const status = getMockGatewayAuthStatus('shop.example.test');
    expect(status).toMatchObject({
      domain: 'shop.example.test',
      authEnabled: true,
      authVer: 2,
      strictOffline: false,
    });
    expect(status?.nodes[0]).toMatchObject({ serverId: 'srv-edge-sgp', status: 'active', appliedAuthVer: 2 });
    expect(status?.nodes[1]).toMatchObject({ serverId: 'srv-api-hkg', status: 'syncing', appliedAuthVer: 1 });
  });

  it('bumps record version/authVer on invalidation and keeps old applied versions until ACK', () => {
    const before = getMockGatewayAuthStatus('shop.example.test');
    const updated = invalidateMockGatewayAuth('shop.example.test');
    expect(updated).toBeDefined();
    expect(updated!.recordId).toBe('shop.example.test');
    expect(updated!.version).toBeGreaterThan(1);
    expect(updated!.domain.authVer).toBe((before?.authVer ?? 1) + 1);

    const after = getMockGatewayAuthStatus('shop.example.test');
    expect(after?.authVer).toBe(updated!.domain.authVer);
    expect(after?.nodes[0]).toMatchObject({
      serverId: 'srv-edge-sgp',
      status: 'syncing',
      appliedAuthVer: before?.authVer,
    });
  });

  it('returns undefined for unknown domains', () => {
    expect(getMockGatewayAuthStatus('missing.example.test')).toBeUndefined();
    expect(invalidateMockGatewayAuth('missing.example.test')).toBeUndefined();
  });
});
