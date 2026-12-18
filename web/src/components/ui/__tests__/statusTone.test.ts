import { describe, expect, it } from 'vitest';
import { resolveStatusTone, statusToneMaps } from '../statusTone';

describe('resolveStatusTone', () => {
  it('maps server states', () => {
    expect(resolveStatusTone('server', 'online')).toBe('success');
    expect(resolveStatusTone('server', 'reachable')).toBe('success');
    expect(resolveStatusTone('server', 'installing')).toBe('info');
    expect(resolveStatusTone('server', 'updating')).toBe('info');
    expect(resolveStatusTone('server', 'degraded')).toBe('warning');
    expect(resolveStatusTone('server', 'offline')).toBe('danger');
    expect(resolveStatusTone('server', 'disabled')).toBe('neutral');
    expect(resolveStatusTone('server', 'unknown')).toBe('neutral');
  });

  it('maps task states, including retryable warnings', () => {
    expect(resolveStatusTone('task', 'succeeded')).toBe('success');
    expect(resolveStatusTone('task', 'completed')).toBe('success');
    expect(resolveStatusTone('task', 'running')).toBe('info');
    expect(resolveStatusTone('task', 'queued')).toBe('info');
    expect(resolveStatusTone('task', 'pending')).toBe('warning');
    expect(resolveStatusTone('task', 'retrying')).toBe('warning');
    expect(resolveStatusTone('task', 'failed_retryable')).toBe('warning');
    expect(resolveStatusTone('task', 'failed')).toBe('danger');
    expect(resolveStatusTone('task', 'blocked')).toBe('danger');
    expect(resolveStatusTone('task', 'cancelled')).toBe('neutral');
  });

  it('maps certificate and resource states', () => {
    expect(resolveStatusTone('certificate', 'valid')).toBe('success');
    expect(resolveStatusTone('certificate', 'issuing')).toBe('info');
    expect(resolveStatusTone('certificate', 'expiring')).toBe('warning');
    expect(resolveStatusTone('certificate', 'expired')).toBe('danger');
    expect(resolveStatusTone('certificate', 'revoked')).toBe('danger');
    expect(resolveStatusTone('resource', 'running')).toBe('success');
    expect(resolveStatusTone('resource', 'pulling')).toBe('info');
    expect(resolveStatusTone('resource', 'paused')).toBe('warning');
    expect(resolveStatusTone('resource', 'stopped')).toBe('neutral');
    expect(resolveStatusTone('resource', 'failed')).toBe('danger');
  });

  it('maps operation states', () => {
    expect(resolveStatusTone('operation', 'accepted')).toBe('info');
    expect(resolveStatusTone('operation', 'consistent')).toBe('success');
    expect(resolveStatusTone('operation', 'needs_attention')).toBe('warning');
    expect(resolveStatusTone('operation', 'partial_failed')).toBe('warning');
    expect(resolveStatusTone('operation', 'failed')).toBe('danger');
    expect(resolveStatusTone('operation', 'superseded')).toBe('neutral');
  });

  it('falls back to the generic map for unknown domain-specific values', () => {
    // `failed` is not in the server map, but generic knows it.
    expect(resolveStatusTone('server', 'failed')).toBe('danger');
    expect(resolveStatusTone('certificate', 'pending')).toBe('warning');
    expect(resolveStatusTone('resource', 'processing')).toBe('info');
    expect(resolveStatusTone('generic', 'active')).toBe('success');
    expect(resolveStatusTone('generic', 'scheduled')).toBe('info');
  });

  it('normalizes case, surrounding whitespace and inner spaces', () => {
    expect(resolveStatusTone('operation', '  Needs Attention  ')).toBe('warning');
    expect(resolveStatusTone('server', 'ONLINE')).toBe('success');
    expect(resolveStatusTone('task', 'Failed Retryable')).toBe('warning');
  });

  it('lets an explicit tone win over the lookup', () => {
    expect(resolveStatusTone('server', 'online', 'warning')).toBe('warning');
    expect(resolveStatusTone('task', 'failed', 'neutral')).toBe('neutral');
    expect(resolveStatusTone('server', 'whatever', 'info')).toBe('info');
  });

  it('returns neutral for empty or unknown statuses', () => {
    expect(resolveStatusTone('server', '')).toBe('neutral');
    expect(resolveStatusTone('task', 'not-a-real-status')).toBe('neutral');
    expect(resolveStatusTone('operation', 'weird status')).toBe('neutral');
    expect(resolveStatusTone('generic', '   ')).toBe('neutral');
  });

  it('keeps every map value inside the StatusTone union', () => {
    const allowed = new Set(['neutral', 'success', 'warning', 'danger', 'info']);
    for (const map of Object.values(statusToneMaps)) {
      for (const tone of Object.values(map)) expect(allowed.has(tone)).toBe(true);
    }
  });
});
