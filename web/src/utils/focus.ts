/**
 * Move DOM focus without asking the browser to scroll the nearest scroll
 * container. Teleported popups (dropdown menus, select listboxes, flyouts,
 * dialogs) must call this instead of `.focus()`: while the popup is being
 * positioned, a normal focus can scroll the document and leave the shell
 * shifted up with blank space below (body overflow:hidden prevents scrolling it
 * back, so only a refresh recovers).
 */
export function focusWithoutScroll(target: HTMLElement | null | undefined): void {
  target?.focus({ preventScroll: true });
}

/** How long a navigation waits for a lazy page to commit before focusing the content region. */
const ROUTE_FOCUS_WAIT_MS = 5000;

/**
 * Move focus to the heading of the route that just committed, or to the content
 * region when that page has no heading. Lazy routes show a status fallback
 * first, so while `.route-fallback` is present this waits for the page chunk to
 * commit instead of focusing the container prematurely. The first check is
 * deferred by a task so a closing drawer's focus restore still wins. The
 * returned cleanup cancels a pending handoff (next navigation or unmount).
 */
export function focusRouteHeading(container: HTMLElement | null): () => void {
  if (!container) return () => {};
  let done = false;
  let observer: MutationObserver | null = null;
  let timer: number | undefined;

  const settle = (heading: HTMLElement | null) => {
    if (done) return;
    done = true;
    observer?.disconnect();
    if (timer !== undefined) window.clearTimeout(timer);
    if (heading) {
      focusWithoutScroll(heading);
      if (document.activeElement === heading) return;
    }
    focusWithoutScroll(container);
  };

  const tryCommit = (): boolean => {
    if (container.querySelector('.route-fallback')) return false;
    settle(container.querySelector<HTMLElement>('h1'));
    return true;
  };

  timer = window.setTimeout(() => {
    if (tryCommit()) return;
    if (typeof MutationObserver === 'undefined') {
      settle(null);
      return;
    }
    observer = new MutationObserver(() => {
      tryCommit();
    });
    observer.observe(container, { childList: true, subtree: true });
    timer = window.setTimeout(() => settle(null), ROUTE_FOCUS_WAIT_MS);
  }, 0);

  return () => {
    done = true;
    observer?.disconnect();
    if (timer !== undefined) window.clearTimeout(timer);
  };
}
