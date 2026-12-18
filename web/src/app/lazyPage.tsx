import React from 'react';
import { RoutePageFallback } from '@/components/layout/RoutePageFallback';

export type RouteLoader = () => Promise<unknown>;
type LoadedComponent = React.ComponentType<Record<string, unknown>>;

const cache = new WeakMap<RouteLoader, Promise<LoadedComponent>>();
export const CHUNK_RETRY_KEY = 'router.chunkRetry';

async function loadComponent(loader: RouteLoader): Promise<LoadedComponent> {
  const existing = cache.get(loader);
  if (existing) return existing;
  const promise = loader().then((mod) => {
    const candidate = mod && typeof mod === 'object' && 'default' in mod
      ? (mod as { default: unknown }).default
      : mod;
    if (!candidate) throw new Error('Route module did not export a component.');
    return candidate as LoadedComponent;
  });
  cache.set(loader, promise);
  return promise;
}

export function prefetchPage(loader: RouteLoader): void {
  void loadComponent(loader).catch(() => {
    cache.delete(loader);
  });
}

function isChunkError(error: unknown): boolean {
  const message = String((error as Error | null)?.message ?? error);
  return /Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError/.test(message);
}

export function handleChunkError(error: unknown): void {
  if (isChunkError(error) && !globalThis.sessionStorage?.getItem(CHUNK_RETRY_KEY)) {
    globalThis.sessionStorage?.setItem(CHUNK_RETRY_KEY, '1');
    window.location.reload();
  }
}

export function clearChunkRetryFlag(): void {
  globalThis.sessionStorage?.removeItem(CHUNK_RETRY_KEY);
}

/**
 * Code-split route wrapper. Keeps the previous shell visible while the page
 * chunk loads, and retries once on a stale chunk after a deployment.
 */
export function lazyPage(loader: RouteLoader) {
  function LazyPage() {
    const [Loaded, setLoaded] = React.useState<LoadedComponent | null>(null);
    const [attempt, setAttempt] = React.useState(0);

    React.useEffect(() => {
      let alive = true;
      loadComponent(loader)
        .then((Component) => {
          if (alive) {
            setLoaded(() => Component);
            clearChunkRetryFlag();
          }
        })
        .catch((error: unknown) => {
          if (!alive) return;
          if (isChunkError(error) && !globalThis.sessionStorage?.getItem(CHUNK_RETRY_KEY)) {
            handleChunkError(error);
          }
        });
      return () => { alive = false; };
    }, [attempt]);

    if (Loaded) return <Loaded />;
    return (
      <RoutePageFallback
        onRetry={() => {
          cache.delete(loader);
          setAttempt((value) => value + 1);
        }}
      />
    );
  }

  return LazyPage;
}
