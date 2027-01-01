import { describe, expect, it, vi } from 'vitest';
import {
  GATEWAY_AUTHORIZE_PATH,
  isGatewayAuthorizeRedirect,
  redirectAfterLogin,
  shouldResumeGatewayAuthorize,
} from './loginRedirect';

describe('post-login gateway authorize redirect', () => {
  it('uses a full-page assign for the gateway authorize endpoint with query parameters', () => {
    const assign = vi.fn();
    const navigate = vi.fn();
    const target = `${GATEWAY_AUTHORIZE_PATH}?tx_id=tx-123`;

    const result = redirectAfterLogin(target, navigate, assign);

    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(target);
    expect(navigate).not.toHaveBeenCalled();
    expect(result).toBeUndefined();
  });

  it('treats the bare authorize path and a hash suffix as full-page redirects', () => {
    expect(isGatewayAuthorizeRedirect(GATEWAY_AUTHORIZE_PATH)).toBe(true);
    expect(isGatewayAuthorizeRedirect(`${GATEWAY_AUTHORIZE_PATH}#fragment`)).toBe(true);

    const assign = vi.fn();
    const navigate = vi.fn();
    for (const target of [GATEWAY_AUTHORIZE_PATH, `${GATEWAY_AUTHORIZE_PATH}#fragment`]) {
      redirectAfterLogin(target, navigate, assign);
    }
    expect(assign.mock.calls.map(([url]) => url)).toEqual([
      GATEWAY_AUTHORIZE_PATH,
      `${GATEWAY_AUTHORIZE_PATH}#fragment`,
    ]);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('keeps React Router navigation for normal in-app targets', () => {
    const assign = vi.fn();
    const navigate = vi.fn();
    const target = '/applications/apps?tab=routes';

    const result = redirectAfterLogin(target, navigate, assign);

    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(target);
    expect(assign).not.toHaveBeenCalled();
    expect(result).toBeUndefined();
  });

  it('does not match lookalike paths outside the authorize endpoint', () => {
    const assign = vi.fn();
    const navigate = vi.fn();
    const targets = [
      '/api/v1/gateway-auth/authorized',
      '/api/v1/gateway-auth/authorize-extra?tx_id=1',
      '/login?redirect=%2Fapi%2Fv1%2Fgateway-auth%2Fauthorize',
      'https://panel.example.test/api/v1/gateway-auth/authorize',
    ];

    for (const target of targets) {
      expect(isGatewayAuthorizeRedirect(target)).toBe(false);
      redirectAfterLogin(target, navigate, assign);
    }

    expect(navigate.mock.calls.map(([url]) => url)).toEqual(targets);
    expect(assign).not.toHaveBeenCalled();
  });

  it('resumes authorization only for an existing regular session that is ready', () => {
    const target = `${GATEWAY_AUTHORIZE_PATH}?tx_id=tx-123`;
    expect(shouldResumeGatewayAuthorize({ ready: true, authenticated: true, authKind: 'session', mustChangePassword: false }, target)).toBe(true);
    expect(shouldResumeGatewayAuthorize({ ready: false, authenticated: true, authKind: 'session', mustChangePassword: false }, target)).toBe(false);
    expect(shouldResumeGatewayAuthorize({ ready: true, authenticated: true, authKind: 'credential', mustChangePassword: false }, target)).toBe(false);
    expect(shouldResumeGatewayAuthorize({ ready: true, authenticated: true, authKind: 'session', mustChangePassword: true }, target)).toBe(false);
    expect(shouldResumeGatewayAuthorize({ ready: true, authenticated: true, authKind: 'session', mustChangePassword: false }, '/applications/apps')).toBe(false);
  });
});
