import { useEffect, useRef, type ReactNode } from 'react';
import {
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
  type To,
} from 'react-router-dom';
import { setUnauthorizedHandler } from '@/api/client';
import { resolveActivityRedirect } from '@/api/activityRedirect';
import AppShell from '@/components/layout/AppShell';
import RoutePageFallback from '@/components/layout/RoutePageFallback';
import { defaultLandingPath } from '@/components/layout/navModel';
import { pageKeyForPath } from '@/components/layout/routeMeta';
import { isGatewayAuthorizeRedirect, shouldResumeGatewayAuthorize } from '@/pages/auth/loginRedirect';
import { useSessionStore } from '@/stores/session';
import { lazyPage } from './lazyPage';
import { pageLoaders } from './pageLoaders';
import { setNavigator } from './navigation';

function RedirectWithQuery({ to }: { to: string }) {
  const location = useLocation();
  return <Navigate to={{ pathname: to, search: location.search }} replace />;
}

function ActivityRedirect() {
  const location = useLocation();
  const params = Object.fromEntries(new URLSearchParams(location.search));
  const result = resolveActivityRedirect(params as Record<string, string | string[] | undefined>);
  const queryParams = new URLSearchParams(result.query);
  return <Navigate to={`${result.path}${queryParams.size ? `?${queryParams}` : ''}`} replace />;
}

function IndexRedirect() {
  const can = useSessionStore((state) => state.can);
  return <Navigate to={defaultLandingPath(can)} replace />;
}

/** Connects module-level navigation + 401 handling, and resets internal scroll on page change. */
function RouterBridge() {
  const navigate = useNavigate();
  const location = useLocation();
  const previousKey = useRef<string>('');

  useEffect(() => {
    setNavigator(navigate);
    return () => setNavigator(null);
  }, [navigate]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      useSessionStore.getState().onUnauthorized();
      const current = `${window.location.pathname}${window.location.search}`;
      if (window.location.pathname !== '/login') {
        void navigate({ pathname: '/login', search: `?redirect=${encodeURIComponent(current)}` }, { replace: true });
      }
    });
    return () => setUnauthorizedHandler(null);
  }, [navigate]);

  useEffect(() => {
    const pageKey = pageKeyForPath(location.pathname);
    if (previousKey.current && previousKey.current !== pageKey) {
      // Both the shared PageBody and the narrow-screen main region can scroll.
      document
        .querySelectorAll<HTMLElement>('.page-body, .shell-main')
        .forEach((scrollable) => {
          scrollable.scrollTop = 0;
        });
    }
    previousKey.current = pageKey;
  }, [location.pathname, location.search]);

  return null;
}

function PublicGate() {
  const location = useLocation();
  const session = useSessionStore();
  const redirect = location.pathname === '/login' ? new URLSearchParams(location.search).get('redirect') ?? '' : '';
  const resumeGateway = shouldResumeGatewayAuthorize(session, redirect);

  useEffect(() => {
    const state = useSessionStore.getState();
    if (!state.ready) void state.restore();
    void state.ensureSetupStatus();
  }, []);

  useEffect(() => {
    if (resumeGateway) window.location.assign(redirect);
  }, [resumeGateway, redirect]);

  if (session.setupRequired === null || !session.ready) return <RoutePageFallback />;
  const setupRequired = session.setupRequired;

  if (location.pathname === '/setup') {
    if (!setupRequired) {
      return <Navigate to={session.authenticated ? defaultLandingPath(session.can) : '/login'} replace />;
    }
    return <Outlet />;
  }
  if (setupRequired) return <Navigate to="/setup" replace />;
  if (location.pathname === '/login' && session.authenticated && !session.mustChangePassword) {
    if (!isGatewayAuthorizeRedirect(redirect)) {
      return <Navigate to={defaultLandingPath(session.can)} replace />;
    }
    // Session restore already refreshed the SSO cookie from the existing
    // regular session; wait for the full-page redirect instead of showing
    // the sign-in form again.
    if (resumeGateway) return <RoutePageFallback />;
  }
  return <Outlet />;
}

function AuthGate() {
  const location = useLocation();
  const session = useSessionStore();

  useEffect(() => {
    const state = useSessionStore.getState();
    if (!state.ready) void state.restore();
    void state.ensureSetupStatus();
  }, []);

  if (session.setupRequired === null || !session.ready) return <RoutePageFallback />;
  if (session.setupRequired) return <Navigate to="/setup" replace />;
  if (!session.authenticated || session.mustChangePassword) {
    const redirect = `${location.pathname}${location.search}`;
    return <Navigate to={{ pathname: '/login', search: `?redirect=${encodeURIComponent(redirect)}` }} replace />;
  }
  return <Outlet />;
}

function RequirePermission({
  permission,
  anyPermissions,
  children,
}: {
  permission?: string;
  anyPermissions?: string[];
  children: ReactNode;
}) {
  const permissions = useSessionStore((state) => state.permissions);
  if (anyPermissions?.length && !anyPermissions.some((item) => permissions.includes(item))) {
    return <Navigate to="/forbidden" replace />;
  }
  if (permission && !permissions.includes(permission)) {
    return <Navigate to="/forbidden" replace />;
  }
  return <>{children}</>;
}

const OverviewPage = lazyPage(pageLoaders.overview);
const ServersPage = lazyPage(pageLoaders.servers);
const CredentialsPage = lazyPage(pageLoaders.credentials);
const ApplicationsPage = lazyPage(pageLoaders.applications);
const FacilitiesPage = lazyPage(pageLoaders.facilities);
const RegistriesPage = lazyPage(pageLoaders.registries);
const DnsPage = lazyPage(pageLoaders.dns);
const CertificatesPage = lazyPage(pageLoaders.certificates);
const EventsPage = lazyPage(pageLoaders.events);
const LogsPage = lazyPage(pageLoaders.logs);
const BackupsPage = lazyPage(pageLoaders.backups);
const WebdavPage = lazyPage(pageLoaders.webdav);
const SettingsPage = lazyPage(pageLoaders.settings);
const DebugPage = lazyPage(pageLoaders.debug);
const AccountPage = lazyPage(pageLoaders.account);
const AccessPage = lazyPage(pageLoaders.access);
const ForbiddenPage = lazyPage(pageLoaders.forbidden);
const NotFoundPage = lazyPage(pageLoaders.notFound);
const LoginPage = lazyPage(pageLoaders.login);
const SetupPage = lazyPage(pageLoaders.setup);
const MaintenancePage = lazyPage(pageLoaders.maintenance);

function redirectTo(path: string): To {
  return { pathname: path };
}

export function AppRoutes() {
  return (
    <>
      <RouterBridge />
      <Routes>
        <Route element={<PublicGate />}>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/setup" element={<SetupPage />} />
          <Route path="/maintenance/restore" element={<MaintenancePage />} />
        </Route>

        <Route element={<AuthGate />}>
          <Route element={<AppShell />}>
            <Route index element={<IndexRedirect />} />

            <Route
              path="overview"
              element={<RequirePermission permission="overview.view"><OverviewPage /></RequirePermission>}
            />
            <Route
              path="servers"
              element={<RequirePermission permission="servers.view"><ServersPage /></RequirePermission>}
            />
            <Route
              path="credentials"
              element={<RequirePermission permission="credentials.view"><CredentialsPage /></RequirePermission>}
            />

            <Route path="applications" element={<Navigate to="/applications/apps" replace />} />
            <Route
              path="applications/apps"
              element={<RequirePermission permission="applications.view"><ApplicationsPage /></RequirePermission>}
            />
            <Route
              path="applications/apps/create"
              element={<RequirePermission permission="applications.edit"><ApplicationsPage /></RequirePermission>}
            />
            <Route
              path="applications/apps/:applicationId/edit"
              element={<RequirePermission permission="applications.edit"><ApplicationsPage /></RequirePermission>}
            />
            <Route
              path="applications/apps/:applicationId"
              element={<RequirePermission permission="applications.view"><ApplicationsPage /></RequirePermission>}
            />
            <Route
              path="applications/facility-apps"
              element={<RequirePermission permission="facilities.view"><FacilitiesPage /></RequirePermission>}
            />
            <Route
              path="applications/facility-apps/:facilityKind/config"
              element={<RequirePermission permission="facilities.view"><FacilitiesPage /></RequirePermission>}
            />
            <Route
              path="applications/facility-apps/:facilityKind"
              element={<RequirePermission permission="facilities.view"><FacilitiesPage /></RequirePermission>}
            />
            <Route
              path="applications/registries"
              element={<RequirePermission permission="registries.view"><RegistriesPage /></RequirePermission>}
            />
            <Route
              path="dns/domains"
              element={<RequirePermission permission="dns.view"><DnsPage /></RequirePermission>}
            />
            <Route
              path="certificates/domains"
              element={<RequirePermission permission="certificates.view"><CertificatesPage /></RequirePermission>}
            />
            <Route
              path="certificates/self-signed"
              element={<RequirePermission permission="certificates.view"><CertificatesPage /></RequirePermission>}
            />
            <Route
              path="certificates/keys"
              element={<RequirePermission permission="keyassets.view"><CertificatesPage /></RequirePermission>}
            />
            <Route
              path="events"
              element={<RequirePermission permission="events.view"><EventsPage /></RequirePermission>}
            />
            <Route path="operations" element={<RedirectWithQuery to="/events" />} />
            <Route path="tasks" element={<RedirectWithQuery to="/events" />} />
            <Route
              path="logs"
              element={<RequirePermission permission="events.view"><LogsPage /></RequirePermission>}
            />
            <Route
              path="backups"
              element={<RequirePermission anyPermissions={['backups.export', 'backups.restore', 'settings.manage']}><BackupsPage /></RequirePermission>}
            />
            <Route
              path="webdav"
              element={<RequirePermission permission="settings.manage"><WebdavPage /></RequirePermission>}
            />
            <Route path="activity" element={<ActivityRedirect />} />

            <Route path="settings" element={<Navigate to="/settings/general" replace />} />
            <Route path="settings/backups" element={<Navigate to="/backups" replace />} />
            <Route path="settings/webdav" element={<Navigate to="/webdav" replace />} />
            <Route path="settings/image-registry" element={<Navigate to="/applications/registries" replace />} />
            <Route
              path="settings/:section"
              element={<RequirePermission permission="settings.view"><SettingsPage /></RequirePermission>}
            />

            <Route path="account" element={<AccountPage />} />
            <Route
              path="access/:section?"
              element={<RequirePermission permission="access.users.manage"><AccessPage /></RequirePermission>}
            />
            <Route path="forbidden" element={<ForbiddenPage />} />
            <Route
              path="debug"
              element={<RequirePermission permission="debug.view"><DebugPage /></RequirePermission>}
            />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Route>
      </Routes>
    </>
  );
}

export { redirectTo };
