/**
 * Route family metadata shared by the shell and the lazy-page fallback.
 * React Router does not carry a route meta object, so the page key (used to
 * keep one page instance / focus handoff while same-family routes change) and
 * the localized fallback title keys are derived from the pathname.
 */

export interface RoutePageMeta {
  titleKey: string;
  descriptionKey?: string;
  pageKey: string;
}

/** Routes that belong to one page surface share a page key. */
export function pageKeyForPath(pathname: string): string {
  if (pathname.startsWith('/settings')) return 'settings';
  if (pathname.startsWith('/certificates')) return 'certificates';
  if (pathname.startsWith('/access')) return 'access';
  return pathname;
}

/** Localized page title/description keys for the known console routes. */
export function routeMetaForPath(pathname: string): RoutePageMeta {
  const pageKey = pageKeyForPath(pathname);
  const meta = (titleKey: string, descriptionKey?: string): RoutePageMeta => ({ titleKey, descriptionKey, pageKey });

  if (pathname.startsWith('/overview')) return meta('routes.overview.title', 'routes.overview.description');
  if (pathname.startsWith('/servers')) return meta('routes.servers.title', 'routes.servers.description');
  if (pathname.startsWith('/credentials')) return meta('routes.credentials.title', 'routes.credentials.description');
  if (pathname.startsWith('/applications/facility-apps')) return meta('routes.facilityApps.title', 'routes.facilityApps.description');
  if (pathname.startsWith('/applications/registries')) return meta('routes.registries.title', 'routes.registries.description');
  if (pathname.startsWith('/applications')) return meta('routes.applications.title', 'routes.applications.description');
  if (pathname.startsWith('/dns')) return meta('routes.dns.title', 'routes.dns.description');
  if (pathname.startsWith('/certificates')) return meta('routes.certificates.title', 'routes.certificates.description');
  if (pathname.startsWith('/events')) return meta('routes.events.title', 'routes.events.description');
  if (pathname.startsWith('/logs')) return meta('routes.logs.title', 'routes.logs.description');
  if (pathname.startsWith('/backups')) return meta('routes.backups.title', 'routes.backups.description');
  if (pathname.startsWith('/webdav')) return meta('routes.webdav.title', 'routes.webdav.description');
  if (pathname.startsWith('/settings')) return meta('routes.settings.title', 'routes.settings.description');
  if (pathname.startsWith('/account')) return meta('routes.account.title');
  if (pathname.startsWith('/access')) return meta('routes.access.title', 'access.description');
  if (pathname.startsWith('/forbidden')) return meta('routes.forbidden.title', 'forbidden.description');
  if (pathname.startsWith('/debug')) return meta('routes.debug.title', 'routes.debug.description');
  return meta('routes.notFound.title', 'routes.notFound.description');
}
