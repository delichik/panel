import { useEffect, useRef, type RefObject } from 'react';

const LINE_DELTA_PX = 16;

function isScrollableOverflow(value: string): boolean {
  return value === 'auto' || value === 'scroll' || value === 'overlay';
}

function isHiddenByStyle(el: HTMLElement): boolean {
  const style = window.getComputedStyle(el);
  return style.display === 'none' || style.visibility === 'hidden';
}

function isVerticallyScrollable(el: HTMLElement): boolean {
  if (el.clientHeight <= 0 || el.clientWidth <= 0) return false;
  if (el.scrollHeight <= el.clientHeight + 1) return false;
  return isScrollableOverflow(window.getComputedStyle(el).overflowY);
}

/** True when `el` or an ancestor up to `boundary` (inclusive) is inert / aria-hidden. */
function isInertOrHidden(el: HTMLElement, boundary: HTMLElement): boolean {
  for (let cursor: HTMLElement | null = el; cursor; cursor = cursor.parentElement) {
    if (cursor.hasAttribute('inert') || cursor.getAttribute('aria-hidden') === 'true') return true;
    if (cursor === boundary) break;
  }
  return false;
}

/** `overscroll-behavior-y` of a scroller; `contain` / `none` mark a scroll barrier. */
function hasOverscrollBarrier(el: HTMLElement): boolean {
  const style = window.getComputedStyle(el);
  // jsdom / older engines may not expose the longhand; fall back to the shorthand.
  const value = style.overscrollBehaviorY || style.overscrollBehavior.split(' ')[0] || 'auto';
  return value === 'contain' || value === 'none';
}

function normalizeDeltaY(event: WheelEvent, reference: HTMLElement | null): number {
  if (event.deltaMode === 1) return event.deltaY * LINE_DELTA_PX;
  if (event.deltaMode === 2) return event.deltaY * (reference?.clientHeight || window.innerHeight || 600);
  return event.deltaY;
}

/** The element (never a text node) where the wheel gesture started. */
function resolveEventTarget(event: WheelEvent): HTMLElement | null {
  if (event.target instanceof HTMLElement) return event.target;
  if (event.target instanceof Node) return event.target.parentElement;
  return null;
}

/** Scrollable elements from `start` up to `root` (both inclusive), innermost first. */
function collectScrollers(start: HTMLElement | null, root: HTMLElement): HTMLElement[] {
  const scrollers: HTMLElement[] = [];
  for (let cursor = start; cursor; cursor = cursor.parentElement) {
    if (isVerticallyScrollable(cursor) && !isInertOrHidden(cursor, root)) scrollers.push(cursor);
    if (cursor === root) break;
  }
  return scrollers;
}

/**
 * First scrollable ancestor of `start` (below `root`) that declares an
 * overscroll barrier. Gestures over a contained pane (navigation rail, dialog
 * body, drawer body…) belong to that pane and never forward to the page.
 */
function findBarrierAncestor(start: HTMLElement | null, root: HTMLElement): HTMLElement | null {
  for (let cursor = start; cursor && cursor !== root; cursor = cursor.parentElement) {
    if (isScrollableOverflow(window.getComputedStyle(cursor).overflowY) && hasOverscrollBarrier(cursor)) return cursor;
  }
  return null;
}

function findPrimaryScrollContainer(root: HTMLElement): HTMLElement | null {
  const candidates: Array<{ el: HTMLElement; area: number; depth: number }> = [];
  const visit = (parent: HTMLElement, depth: number) => {
    for (let child = parent.firstElementChild; child; child = child.nextElementSibling) {
      if (!(child instanceof HTMLElement)) continue;
      if (child.hasAttribute('inert') || child.getAttribute('aria-hidden') === 'true') continue;
      if (isHiddenByStyle(child)) continue;
      // Modal layers live in the top layer and own their scrolling; never treat
      // a dialog's body as the page's primary scroller or forward into it.
      if (child.matches('dialog[open]') || child.closest('dialog[open]')) continue;
      if (isVerticallyScrollable(child)) {
        candidates.push({ el: child, area: child.clientWidth * child.clientHeight, depth });
      }
      visit(child, depth + 1);
    }
  };
  visit(root, 0);
  if (!candidates.length) return null;
  // Prefer leaf scrollers: a wrapper that contains another scroller (e.g.
  // `.page-body` around a `.fill-scroll` table) would swallow the forwarded
  // delta; forwarding to the innermost pane and chaining outward reaches both.
  const leaves = candidates.filter((item) => !candidates.some((other) => other.el !== item.el && item.el.contains(other.el)));
  const pool = leaves.length ? leaves : candidates;
  pool.sort((a, b) => (b.area - a.area) || (a.depth - b.depth));
  return pool[0]?.el ?? null;
}

/**
 * Move `scroller` by `deltaY` and return the signed amount it actually moved.
 * At the top/bottom edge the unconsumed remainder is returned to the caller so
 * it can be handed to the next outer scroller instead of being swallowed.
 */
function scrollVertically(scroller: HTMLElement, deltaY: number): number {
  const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  if (maxScroll <= 0) return 0;
  const before = scroller.scrollTop;
  const next = Math.min(maxScroll, Math.max(0, before + deltaY));
  const moved = next - before;
  if (moved === 0) return 0;
  scroller.scrollTop = next;
  return moved;
}

/**
 * Forward vertical wheel gestures over non-scrolling shell chrome (page
 * headers, margins, toolbars) to the page's main internal scroll container and
 * hand leftover wheel travel to outer scrollable ancestors when a list reaches
 * its top or bottom edge.
 *
 * - Wide/medium screens: `.shell` is fixed to the viewport with `overflow:
 *   hidden`; the page itself never scrolls (UI-SHELL-012). A gesture over an
 *   inner scroller that can still move in that direction is left untouched for
 *   native scrolling. Once the scroller sits at its edge, the remainder is
 *   carried outward through scrollable ancestors that do not declare an
 *   `overscroll-behavior` barrier, and finally to the document if it overflows.
 * - Narrow screens: `.shell` becomes `overflow: visible` and the document
 *   scrolls natively (UI-SHELL-013); the hook does not intercept any gesture,
 *   so lists chain naturally to the page scroll.
 * - `preventDefault()` is called only when this hook actually scrolled, so a
 *   gesture with nothing left to consume is never swallowed.
 */
export function useContentWheelForward(containerRef: RefObject<HTMLElement | null>) {
  const targetRef = useRef(containerRef);
  targetRef.current = containerRef;

  useEffect(() => {
    const root = targetRef.current.current;
    if (!root) return undefined;

    function onWheel(event: WheelEvent) {
      const element = targetRef.current.current;
      if (!element) return;
      if (event.defaultPrevented || event.ctrlKey || event.deltaY === 0) return;
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;

      const target = resolveEventTarget(event);
      // Modal layers own their scrolling; never intercept or forward through them.
      if (target && target.closest('dialog[open]')) return;
      if (target && target !== element && isInertOrHidden(target, element)) return;

      // Narrow layout (or any layout that releases the shell): the document
      // scrolls natively, including chaining out of inner lists. Wide layouts
      // clip the shell (`overflow: hidden`) so the hook takes over forwarding.
      if (window.getComputedStyle(element).overflowY === 'visible') return;

      const direction = event.deltaY > 0 ? 1 : -1;
      const canMove = (scroller: HTMLElement) => {
        const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        if (maxScroll <= 0) return false;
        return direction > 0 ? scroller.scrollTop < maxScroll - 0.5 : scroller.scrollTop > 0.5;
      };

      // A gesture over a contained scroll pane belongs to that pane only.
      const barrier = findBarrierAncestor(target, element);
      if (barrier) {
        // Native scrolling handles the pane while it can move; at its edge the
        // gesture stays inside the pane (no forwarding across a barrier).
        return;
      }

      const chain = collectScrollers(target, element);

      // Pointer over a scrollable container that can still move natively: let
      // the browser scroll it (and chain natively when it reaches its edge).
      if (chain.length > 0 && canMove(chain[0])) return;

      const primary = chain.length > 0 ? chain[0] : findPrimaryScrollContainer(element);
      let remaining = normalizeDeltaY(event, primary ?? element);
      if (remaining === 0) return;

      let moved = 0;

      if (chain.length > 0) {
        // The innermost scroller is at its edge: carry the gesture through the
        // scrollable ancestors (respecting barriers) instead of swallowing it.
        let anchor: HTMLElement = chain[0];
        for (const scroller of chain) {
          const step = scrollVertically(scroller, remaining);
          moved += Math.abs(step);
          remaining -= step;
          anchor = scroller;
          if (Math.abs(remaining) < 0.5) {
            remaining = 0;
            break;
          }
        }
        // Continue outward from the outermost reachable scroller.
        for (let cursor = anchor.parentElement; cursor && Math.abs(remaining) >= 0.5; cursor = cursor.parentElement) {
          if (hasOverscrollBarrier(cursor) && isScrollableOverflow(window.getComputedStyle(cursor).overflowY)) break;
          if (!isVerticallyScrollable(cursor) || isInertOrHidden(cursor, element)) continue;
          const step = scrollVertically(cursor, remaining);
          moved += Math.abs(step);
          remaining -= step;
        }
      } else if (primary) {
        const step = scrollVertically(primary, remaining);
        moved += Math.abs(step);
        remaining -= step;
        for (let cursor = primary.parentElement; cursor && Math.abs(remaining) >= 0.5; cursor = cursor.parentElement) {
          if (hasOverscrollBarrier(cursor) && isScrollableOverflow(window.getComputedStyle(cursor).overflowY)) break;
          if (!isVerticallyScrollable(cursor) || isInertOrHidden(cursor, element)) continue;
          const step = scrollVertically(cursor, remaining);
          moved += Math.abs(step);
          remaining -= step;
        }
      }

      // Finally hand the remainder to the document viewport when it actually
      // overflows (narrow layouts); on desktop `.shell` clips and this is a no-op.
      if (Math.abs(remaining) >= 0.5) {
        const viewport = document.scrollingElement as HTMLElement | null;
        if (viewport && viewport.scrollHeight > viewport.clientHeight + 1) {
          const step = scrollVertically(viewport, remaining);
          moved += Math.abs(step);
          remaining -= step;
        }
      }

      // Never swallow a gesture we did not use: at the very edge with nothing
      // left to scroll, leave the event to the browser.
      if (moved > 0) event.preventDefault();
    }

    root.addEventListener('wheel', onWheel, { passive: false });
    return () => root.removeEventListener('wheel', onWheel);
  }, []);
}
