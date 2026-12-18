import { useEffect, useRef } from 'react';

/** Runs `tick` on an interval while `active`, paused while the document is hidden (no stacking requests). */
export function useVisibleInterval(active: boolean, intervalMs: number, tick: () => void | Promise<void>) {
  const tickRef = useRef(tick);
  tickRef.current = tick;
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void tickRef.current();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [active, intervalMs]);
}

export function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

export function errorText(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

/** Readable duration for SSH sessions: `2d 3h 4m` / `3h 4m` / `4m 12s`. */
export function formatDurationParts(
  seconds: number | null | undefined,
  unit: (key: 'day' | 'hour' | 'minute' | 'second') => string,
): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.floor(seconds);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}${unit('day')}`);
  if (hours > 0 || days > 0) parts.push(`${hours}${unit('hour')}`);
  if (minutes > 0 || hours > 0 || days > 0) parts.push(`${minutes}${unit('minute')}`);
  if (days === 0 && hours === 0) parts.push(`${secs}${unit('second')}`);
  return parts.join(' ');
}

export const ACTIVE_TASK_STATUSES = new Set(['queued', 'scheduled', 'running']);
