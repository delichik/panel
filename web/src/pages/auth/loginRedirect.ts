/**
 * Post-login navigation helper.
 *
 * The gateway-auth authorize endpoint is a real API route that issues a 302 to
 * the original protected site (or to the Panel sign-in page). React Router must
 * not handle it as an in-app route: a full-page navigation is required so the
 * browser follows the redirect and the `__Secure-Panel-SSO` cookie is used.
 */
export const GATEWAY_AUTHORIZE_PATH = '/api/v1/gateway-auth/authorize';

/** True only for the authorize endpoint itself (query string / hash allowed). */
export function isGatewayAuthorizeRedirect(target: string): boolean {
  const [path] = target.split(/[?#]/, 1);
  return path === GATEWAY_AUTHORIZE_PATH;
}

export interface GatewayResumeState {
  ready: boolean;
  authenticated: boolean;
  authKind: string;
  mustChangePassword: boolean;
}

/**
 * An already signed-in regular session can resume gateway authorization once
 * /auth/session has refreshed the path-scoped SSO cookie. Temporary credentials
 * cannot mint that cookie and forced password changes must finish first.
 */
export function shouldResumeGatewayAuthorize(session: GatewayResumeState, target: string): boolean {
  return session.ready
    && session.authenticated
    && session.authKind === 'session'
    && !session.mustChangePassword
    && isGatewayAuthorizeRedirect(target);
}

/** Full-page redirect for gateway authorize targets, React Router navigation otherwise. */
export function redirectAfterLogin<T>(
  target: string,
  navigate: (to: string) => T,
  assign: (url: string) => void = (url) => window.location.assign(url),
): T | undefined {
  if (isGatewayAuthorizeRedirect(target)) {
    assign(target);
    return undefined;
  }
  return navigate(target);
}
