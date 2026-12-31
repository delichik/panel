import { describe, expect, it } from 'vitest';
import {
  clearMockSecurityEvents,
  createMockSecurityBan,
  deleteMockSecurityBan,
  listMockSecurityBans,
  listMockSecurityEvents,
  setMockSecurityEventIgnored,
} from './proxySecurity';

describe('proxy security mock', () => {
  it('filters events, summarizes bans and supports ignore/clear/ban lifecycle', () => {
    const all = listMockSecurityEvents();
    expect(all.events.length).toBeGreaterThan(0);
    expect(all.events.every((event) => !event.ignored)).toBe(true);
    expect(all.summary.activeBans).toBeGreaterThanOrEqual(2);
    expect(all.summary.suspiciousIps).toBeGreaterThan(0);
    expect(all.summary.totalHits).toBeGreaterThan(0);

    const category = all.events[0]!.category;
    const filtered = listMockSecurityEvents({ category });
    expect(filtered.events.every((event) => event.category === category)).toBe(true);

    const first = all.events[0]!;
    expect(setMockSecurityEventIgnored(first.id, true)).toBe(true);
    expect(listMockSecurityEvents().events.some((event) => event.id === first.id)).toBe(false);
    expect(listMockSecurityEvents({ includeIgnored: true }).events.some((event) => event.id === first.id)).toBe(true);
    expect(setMockSecurityEventIgnored(first.id, false)).toBe(true);
    expect(setMockSecurityEventIgnored('missing-event', true)).toBe(false);

    const created = createMockSecurityBan({ ipCidr: '192.0.2.55', durationSeconds: 60, note: 'test' });
    expect(created.source).toBe('manual');
    expect(created.expiresAt).toBeTruthy();
    expect(listMockSecurityBans().items.some((ban) => ban.id === created.id)).toBe(true);
    expect(deleteMockSecurityBan(created.id)).toBe(true);
    expect(deleteMockSecurityBan(created.id)).toBe(false);

    clearMockSecurityEvents(category);
    expect(listMockSecurityEvents({ category, includeIgnored: true }).events).toHaveLength(0);
    expect(listMockSecurityEvents().events.length).toBeGreaterThan(0);
  });
});
