import { useCallback, useEffect, useRef, useState } from 'react';
import type { SnapshotList } from '@/types/resources';
import { errorText, useVisibleInterval } from './tabUtils';

interface RefreshLike {
  taskId?: string;
  refreshTaskId?: string;
}

export interface DockerSnapshotOptions<T> {
  serverId: string;
  allowed: boolean;
  /** Auto-submit a refresh task when the first load has no observed snapshot (networks/volumes). */
  autoRefreshEmpty?: boolean;
  load: (serverId: string) => Promise<SnapshotList<T>>;
  refresh: (serverId: string) => Promise<RefreshLike>;
  loadFailedText: string;
  taskAcceptedText: (taskId: string) => string;
  onRefreshError?: (message: string) => void;
  onRefreshAccepted?: (message: string) => void;
}

/**
 * Snapshot list state shared by the Docker resources tabs: initial load, local
 * error + retry, background refresh/polling while `refreshing`, and an optional
 * first-open refresh task when the backend has no snapshot yet.
 */
export function useDockerSnapshot<T>({
  serverId,
  allowed,
  autoRefreshEmpty = false,
  load,
  refresh,
  loadFailedText,
  taskAcceptedText,
  onRefreshError,
  onRefreshAccepted,
}: DockerSnapshotOptions<T>) {
  const [snapshot, setSnapshot] = useState<SnapshotList<T> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tokenRef = useRef(0);
  const autoTriggeredRef = useRef(false);
  const callbacksRef = useRef({ onRefreshError, onRefreshAccepted, loadFailedText, taskAcceptedText, load, refresh });
  callbacksRef.current = { onRefreshError, onRefreshAccepted, loadFailedText, taskAcceptedText, load, refresh };

  const reload = useCallback(async (silent: boolean) => {
    const token = ++tokenRef.current;
    if (!silent) setLoading(true);
    try {
      const next = await callbacksRef.current.load(serverId);
      if (token !== tokenRef.current) return;
      setSnapshot(next);
      setError(null);
    } catch (cause) {
      if (token !== tokenRef.current) return;
      setError(errorText(cause, loadFailedText));
    } finally {
      if (token === tokenRef.current) setLoading(false);
    }
  }, [serverId, loadFailedText]);

  useEffect(() => {
    setSnapshot(null);
    setError(null);
    setBusy(false);
    autoTriggeredRef.current = false;
    if (allowed) void reload(false);
    else setLoading(false);
    return () => { tokenRef.current += 1; };
  }, [reload, allowed, serverId]);

  const submitRefresh = useCallback(async (auto: boolean) => {
    try {
      const result = await callbacksRef.current.refresh(serverId);
      const taskId = result?.taskId || result?.refreshTaskId;
      if (taskId) callbacksRef.current.onRefreshAccepted?.(taskAcceptedText(taskId));
      setSnapshot((previous) => (previous ? { ...previous, refreshing: true } : previous));
      if (auto) await reload(true);
    } catch (cause) {
      const message = errorText(cause, loadFailedText);
      if (auto) setError(message);
      else callbacksRef.current.onRefreshError?.(message);
    }
  }, [serverId, taskAcceptedText, loadFailedText, reload]);

  // First open without any observed snapshot: kick off a refresh task once.
  useEffect(() => {
    if (!autoRefreshEmpty || !allowed || !snapshot || autoTriggeredRef.current) return;
    if (snapshot.observedAt || snapshot.refreshing) return;
    autoTriggeredRef.current = true;
    void submitRefresh(true);
  }, [autoRefreshEmpty, allowed, snapshot, submitRefresh]);

  const refreshing = Boolean(snapshot?.refreshing);
  useVisibleInterval(refreshing && allowed, 3000, async () => {
    await reload(true);
  });

  const manualRefresh = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await submitRefresh(false);
      await reload(true);
    } finally {
      setBusy(false);
    }
  };

  return { snapshot, loading, error, busy, reload, manualRefresh };
}
