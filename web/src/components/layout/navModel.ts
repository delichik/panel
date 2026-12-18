import {
  AppWindow,
  CircleGauge,
  Cloud,
  DatabaseBackup,
  FileText,
  FolderKanban,
  Globe,
  History,
  KeyRound,
  Package,
  Server,
  Settings,
  ShieldCheck,
  Users,
} from '@/icons';
import type { LucideIcon } from '@/icons';

export interface NavItem {
  key: string;
  titleKey: string;
  to: string;
  icon: LucideIcon;
  permission?: string;
  anyPermissions?: string[];
}

export interface NavGroup {
  key: string;
  titleKey: string;
  items: NavItem[];
}

/**
 * Navigation groups and order follow UI-SHELL-014. Entries are filtered by the
 * session's permissions, never removed from the model for presentation.
 */
export const navGroups: NavGroup[] = [
  { key: 'home', titleKey: 'layout.nav.overview', items: [{ key: 'overview', titleKey: 'layout.nav.overview', to: '/overview', icon: CircleGauge, permission: 'overview.view' }] },
  {
    key: 'assets',
    titleKey: 'layout.nav.assets',
    items: [
      { key: 'servers', titleKey: 'routes.servers.title', to: '/servers', icon: Server, permission: 'servers.view' },
      { key: 'certificates', titleKey: 'routes.certificates.title', to: '/certificates/domains', icon: ShieldCheck, permission: 'certificates.view' },
      { key: 'dns', titleKey: 'routes.dns.title', to: '/dns/domains', icon: Globe, permission: 'dns.view' },
    ],
  },
  {
    key: 'delivery',
    titleKey: 'layout.nav.applications',
    items: [
      { key: 'applications', titleKey: 'routes.applications.title', to: '/applications/apps', icon: AppWindow, permission: 'applications.view' },
      { key: 'facility-apps', titleKey: 'routes.facilityApps.title', to: '/applications/facility-apps', icon: FolderKanban, permission: 'facilities.view' },
      { key: 'registries', titleKey: 'routes.registries.title', to: '/applications/registries', icon: Package, permission: 'registries.view' },
    ],
  },
  {
    key: 'system',
    titleKey: 'layout.nav.system',
    items: [
      { key: 'events', titleKey: 'routes.events.title', to: '/events', icon: History, permission: 'events.view' },
      { key: 'logs', titleKey: 'routes.logs.title', to: '/logs', icon: FileText, permission: 'events.view' },
      { key: 'credentials', titleKey: 'routes.credentials.title', to: '/credentials', icon: KeyRound, permission: 'credentials.view' },
      { key: 'backups', titleKey: 'routes.backups.title', to: '/backups', icon: DatabaseBackup, anyPermissions: ['backups.export', 'backups.restore', 'settings.manage'] },
      { key: 'webdav', titleKey: 'routes.webdav.title', to: '/webdav', icon: Cloud, permission: 'settings.manage' },
      { key: 'access', titleKey: 'routes.access.title', to: '/access/users', icon: Users, permission: 'access.users.manage' },
      { key: 'settings', titleKey: 'routes.settings.title', to: '/settings/general', icon: Settings, permission: 'settings.view' },
    ],
  },
];

function hasNavAccess(item: NavItem, can: (permission: string) => boolean): boolean {
  if (item.anyPermissions?.length) return item.anyPermissions.some((permission) => can(permission));
  if (item.permission) return can(item.permission);
  return true;
}

/** Filter navigation to permissions the current session actually holds. */
export function visibleNavGroups(can: (permission: string) => boolean): NavGroup[] {
  return navGroups
    .map((group) => ({ ...group, items: group.items.filter((item) => hasNavAccess(item, can)) }))
    .filter((group) => group.items.length > 0);
}

/** First accessible landing path for a signed-in session, falling back to /account. */
export function defaultLandingPath(can: (permission: string) => boolean): string {
  const first = visibleNavGroups(can)[0]?.items[0];
  return first ? first.to : '/account';
}

export function activeNavKey(path: string) {
  const normalizedPath = path === '/' ? '/overview' : path;
  const items = navGroups.flatMap((group) => group.items);
  const directMatch = [...items].sort((left, right) => right.to.length - left.to.length).find((item) => {
    return normalizedPath === item.to || normalizedPath.startsWith(`${item.to}/`);
  });
  if (directMatch) return directMatch.key;
  return items.find((item) => {
    const familyPath = `/${item.key}`;
    return normalizedPath === familyPath || normalizedPath.startsWith(`${familyPath}/`);
  })?.key;
}
