import { describe, expect, it } from 'vitest';
import { metricAxisSplitNumber } from '@/pages/servers/MetricChart';

const HOUR = 60_000 * 60;
const DAY = 24 * HOUR;

describe('MetricChart time axis density (FAC F-08)', () => {
  it('uses a denser split for 24h+ history so several HH:mm labels are generated', () => {
    expect(metricAxisSplitNumber(23.5 * HOUR)).toBe(6);
    expect(metricAxisSplitNumber(DAY)).toBe(6);
    expect(metricAxisSplitNumber(7 * DAY)).toBe(6);
    expect(metricAxisSplitNumber(365 * DAY)).toBe(6);
  });

  it('keeps a compact split for short ranges', () => {
    expect(metricAxisSplitNumber(HOUR)).toBe(4);
    expect(metricAxisSplitNumber(6 * HOUR)).toBe(4);
    expect(metricAxisSplitNumber(12 * HOUR)).toBe(4);
  });

  it('falls back to a compact split without a positive time span', () => {
    expect(metricAxisSplitNumber(0)).toBe(4);
    expect(metricAxisSplitNumber(Number.NaN)).toBe(4);
  });
});
