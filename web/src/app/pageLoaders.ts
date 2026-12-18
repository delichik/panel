/**
 * Shared dynamic-import factories for route pages. Keeping them in one place
 * lets the router, shell prefetch, and nav hover warm the same module promise.
 */
export const pageLoaders = {
  login: () => import('@/pages/auth/LoginPage'),
  setup: () => import('@/pages/auth/SetupPage'),
  maintenance: () => import('@/pages/maintenance/MaintenancePage'),
  overview: () => import('@/pages/overview/OverviewPage'),
  servers: () => import('@/pages/servers/ServersPage'),
  credentials: () => import('@/pages/credentials/CredentialsPage'),
  applications: () => import('@/pages/applications/ApplicationsPage'),
  facilities: () => import('@/pages/facilities/FacilitiesPage'),
  registries: () => import('@/pages/registries/RegistriesPage'),
  dns: () => import('@/pages/dns/DnsPage'),
  certificates: () => import('@/pages/certificates/CertificatesPage'),
  events: () => import('@/pages/events/EventsPage'),
  logs: () => import('@/pages/logs/LogsPage'),
  debug: () => import('@/pages/debug/DebugPage'),
  backups: () => import('@/pages/backups/BackupsPage'),
  webdav: () => import('@/pages/webdav/WebdavPage'),
  settings: () => import('@/pages/settings/SettingsPage'),
  account: () => import('@/pages/account/AccountPage'),
  access: () => import('@/pages/access/AccessPage'),
  forbidden: () => import('@/pages/forbidden/ForbiddenPage'),
  notFound: () => import('@/pages/not-found/NotFoundPage'),
} as const;

export type PageLoaderKey = keyof typeof pageLoaders;

/** Warm every authenticated console page after the shell is up. */
export function prefetchShellPages(): void {
  const keys: PageLoaderKey[] = [
    'overview',
    'servers',
    'credentials',
    'applications',
    'facilities',
    'registries',
    'dns',
    'certificates',
    'events',
    'logs',
    'backups',
    'webdav',
    'settings',
    'debug',
    'account',
    'access',
    'notFound',
  ];
  for (const key of keys) {
    void pageLoaders[key]().catch(() => undefined);
  }
}

/** Map a nav/target path to its page loader for hover/focus warm-up. */
export function pageLoaderForPath(path: string): (() => Promise<unknown>) | undefined {
  const normalized = path.split('?')[0] || '';
  if (normalized.startsWith('/overview')) return pageLoaders.overview;
  if (normalized.startsWith('/servers')) return pageLoaders.servers;
  if (normalized.startsWith('/credentials')) return pageLoaders.credentials;
  if (normalized.startsWith('/applications/registries') || normalized === '/settings/image-registry') return pageLoaders.registries;
  if (normalized.startsWith('/applications/facility-apps')) return pageLoaders.facilities;
  if (normalized.startsWith('/applications')) return pageLoaders.applications;
  if (normalized.startsWith('/dns')) return pageLoaders.dns;
  if (normalized.startsWith('/certificates')) return pageLoaders.certificates;
  if (normalized.startsWith('/events') || normalized.startsWith('/operations') || normalized.startsWith('/tasks') || normalized.startsWith('/activity')) {
    return pageLoaders.events;
  }
  if (normalized.startsWith('/logs')) return pageLoaders.logs;
  if (normalized.startsWith('/backups') || normalized === '/settings/backups') return pageLoaders.backups;
  if (normalized.startsWith('/webdav') || normalized === '/settings/webdav') return pageLoaders.webdav;
  if (normalized.startsWith('/settings')) return pageLoaders.settings;
  if (normalized.startsWith('/debug')) return pageLoaders.debug;
  if (normalized.startsWith('/account')) return pageLoaders.account;
  if (normalized.startsWith('/access')) return pageLoaders.access;
  if (normalized.startsWith('/forbidden')) return pageLoaders.forbidden;
  if (normalized.startsWith('/login')) return pageLoaders.login;
  if (normalized.startsWith('/setup')) return pageLoaders.setup;
  if (normalized.startsWith('/maintenance')) return pageLoaders.maintenance;
  return undefined;
}
