import type { CreateProxyIpBanInput, ProxyIpBan, ProxySecurityEvent, ProxySecurityEventsResponse } from '@/types/facilityApps';

interface MockSecurityQuery {
  category?: string;
  serverId?: string;
  includeIgnored?: boolean;
  limit?: number;
}

const baseTime = Date.now();
const minutesAgo = (minutes: number) => new Date(baseTime - minutes * 60_000).toISOString();
const minutesFromNow = (minutes: number) => new Date(baseTime + minutes * 60_000).toISOString();

const events: ProxySecurityEvent[] = [
  {
    id: 'sec-1001',
    serverId: 'srv-edge-sgp',
    serverName: 'edge-sgp-01',
    clientIp: '203.0.113.24',
    category: 'auth_bruteforce',
    domain: 'shop.example.test',
    samplePath: '/login',
    lastStatus: 401,
    hitCount: 42,
    thresholdReached: true,
    ignored: false,
    banned: false,
    firstSeenAt: minutesAgo(38),
    lastSeenAt: minutesAgo(2),
    updatedAt: minutesAgo(2),
  },
  {
    id: 'sec-1002',
    serverId: 'srv-api-hkg',
    serverName: 'api-hkg-01',
    clientIp: '198.51.100.61',
    category: 'path_scan',
    domain: 'api.example.test',
    samplePath: '/.env',
    lastStatus: 404,
    hitCount: 18,
    thresholdReached: true,
    ignored: false,
    banned: false,
    firstSeenAt: minutesAgo(64),
    lastSeenAt: minutesAgo(9),
    updatedAt: minutesAgo(9),
  },
  {
    id: 'sec-1003',
    serverId: 'srv-edge-sgp',
    serverName: 'edge-sgp-01',
    clientIp: '192.0.2.88',
    category: 'rate_limit',
    domain: 'docs.example.test',
    samplePath: '/guides/',
    lastStatus: 429,
    hitCount: 36,
    thresholdReached: true,
    ignored: false,
    banned: false,
    firstSeenAt: minutesAgo(22),
    lastSeenAt: minutesAgo(1),
    updatedAt: minutesAgo(1),
  },
  {
    id: 'sec-1004',
    serverId: 'srv-api-hkg',
    serverName: 'api-hkg-01',
    clientIp: '198.51.100.70',
    category: 'forbidden_probe',
    domain: 'api.example.test',
    samplePath: '/admin',
    lastStatus: 403,
    hitCount: 9,
    thresholdReached: false,
    ignored: false,
    banned: false,
    firstSeenAt: minutesAgo(15),
    lastSeenAt: minutesAgo(3),
    updatedAt: minutesAgo(3),
  },
  {
    id: 'sec-1005',
    serverId: 'srv-edge-lax',
    serverName: 'edge-lax-01',
    clientIp: '203.0.113.90',
    category: 'error_flood',
    domain: 'hooks.example.test',
    samplePath: '/v1/hooks',
    lastStatus: 502,
    hitCount: 27,
    thresholdReached: true,
    ignored: false,
    banned: false,
    firstSeenAt: minutesAgo(12),
    lastSeenAt: minutesAgo(4),
    updatedAt: minutesAgo(4),
  },
  {
    id: 'sec-1006',
    serverId: 'srv-edge-sgp',
    serverName: 'edge-sgp-01',
    clientIp: '192.0.2.140',
    category: 'path_scan',
    domain: 'static.example.test',
    samplePath: '/wp-admin',
    lastStatus: 404,
    hitCount: 4,
    thresholdReached: false,
    ignored: true,
    banned: false,
    firstSeenAt: minutesAgo(90),
    lastSeenAt: minutesAgo(70),
    updatedAt: minutesAgo(70),
  },
];

let bans: ProxyIpBan[] = [
  {
    id: 'ban-2001',
    ipCidr: '198.51.100.23',
    source: 'auto',
    category: 'auth_bruteforce',
    serverId: 'srv-edge-sgp',
    domain: 'shop.example.test',
    note: 'Exceeded login failure threshold',
    expiresAt: minutesFromNow(55),
    createdAt: minutesAgo(65),
    updatedAt: minutesAgo(5),
  },
  {
    id: 'ban-2002',
    ipCidr: '203.0.113.77',
    source: 'manual',
    note: 'Suspicious scanner',
    expiresAt: minutesFromNow(24 * 60),
    createdAt: minutesAgo(180),
    updatedAt: minutesAgo(180),
  },
];

function activeBans(): ProxyIpBan[] {
  const now = Date.now();
  bans = bans.filter((ban) => !ban.expiresAt || new Date(ban.expiresAt).getTime() > now);
  return bans;
}

function summaryOf(list: ProxySecurityEvent[], currentBans: ProxyIpBan[]) {
  const categoryCounts: Record<string, number> = {};
  let totalHits = 0;
  const suspicious = new Set<string>();
  for (const event of list) {
    if (event.ignored) continue;
    suspicious.add(event.clientIp);
    totalHits += event.hitCount;
    categoryCounts[event.category] = (categoryCounts[event.category] ?? 0) + 1;
  }
  return {
    activeBans: currentBans.length,
    autoBans: currentBans.filter((ban) => ban.source === 'auto').length,
    manualBans: currentBans.filter((ban) => ban.source === 'manual').length,
    suspiciousIps: suspicious.size,
    totalHits,
    categoryCounts,
  };
}

export function listMockSecurityEvents(query: MockSecurityQuery = {}): ProxySecurityEventsResponse {
  const currentBans = activeBans();
  const filtered = events.filter((event) => {
    if (query.category && event.category !== query.category) return false;
    if (query.serverId && event.serverId !== query.serverId) return false;
    if (!query.includeIgnored && event.ignored) return false;
    return true;
  });
  const limit = typeof query.limit === 'number' && query.limit > 0 ? query.limit : 200;
  const activeIps = new Set(currentBans.map((ban) => ban.ipCidr));
  const visible = filtered.slice(0, limit).map((event) => ({ ...event, banned: activeIps.has(event.clientIp) }));
  return { events: visible, summary: summaryOf(filtered, currentBans) };
}

export function setMockSecurityEventIgnored(eventId: string, ignored: boolean): boolean {
  const event = events.find((item) => item.id === eventId);
  if (!event) return false;
  event.ignored = ignored;
  event.updatedAt = new Date().toISOString();
  return true;
}

export function clearMockSecurityEvents(category?: string): void {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (!category || events[index]!.category === category) events.splice(index, 1);
  }
}

export function listMockSecurityBans(): { items: ProxyIpBan[] } {
  return { items: activeBans().map((ban) => ({ ...ban })) };
}

export function createMockSecurityBan(input: CreateProxyIpBanInput): ProxyIpBan {
  const nowIso = new Date().toISOString();
  const duration = Number(input.durationSeconds);
  const ban: ProxyIpBan = {
    id: `ban-${Date.now().toString(36)}-${Math.floor(Math.random() * 1000)}`,
    ipCidr: input.ipCidr.trim(),
    source: 'manual',
    ...(input.category ? { category: input.category } : {}),
    ...(input.domain ? { domain: input.domain } : {}),
    ...(input.note ? { note: input.note } : {}),
    ...(Number.isFinite(duration) && duration > 0
      ? { expiresAt: new Date(Date.now() + duration * 1000).toISOString() }
      : {}),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  bans.push(ban);
  return { ...ban };
}

export function deleteMockSecurityBan(banId: string): boolean {
  activeBans();
  const before = bans.length;
  bans = bans.filter((ban) => ban.id !== banId);
  return bans.length !== before;
}
