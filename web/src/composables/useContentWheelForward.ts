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

function normalizeDeltaY(event: WheelEvent, target: HTMLElement): number {
  if (event.deltaMode === 1) return event.deltaY * LINE_DELTA_PX;
  if (event.deltaMode === 2) return event.deltaY * (target.clientHeight || window.innerHeight || 600);
  return event.deltaY;
}

function findPrimaryScrollContainer(root: HTMLElement): HTMLElement | null {
  const candidates: Array<{ el: HTMLElement; area: number; depth: number }> = [];
  const visit = (parent: HTMLElement, depth: number) => {
    for (let child = parent.firstElementChild; child; child = child.nextElementSibling) {
      if (!(child instanceof HTMLElement)) continue;
      if (child.hasAttribute('inert') || child.getAttribute('aria-hidden') === 'true') continue;
      if (isHiddenByStyle(child)) continue;
      if (isVerticallyScrollable(child)) {
        candidates.push({ el: child, area: child.clientWidth * child.clientHeight, depth });
      }
      visit(child, depth + 1);
    }
  };
  visit(root, 0);
  if (!candidates.length) return null;
  const topLevel = candidates.filter((item) => !candidates.some((other) => other.el !== item.el && other.el.contains(item.el)));
  const pool = topLevel.length ? topLevel : candidates;
  pool.sort((a, b) => (b.area - a.area) || (a.depth - b.depth));
  return pool[0]?.el ?? null;
}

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
      if (window.getComputedStyle(element).overflowY === 'visible') return;

      let cursor: HTMLElement | null = event.target instanceof HTMLElement
        ? event.target
        : (event.target instanceof Node ? event.target.parentElement : null);
      while (cursor && cursor !== element) {
        if (isVerticallyScrollable(cursor)) return;
        cursor = cursor.parentElement;
      }
      const target = findPrimaryScrollContainer(element);
      if (!target) return;
      const dy = normalizeDeltaY(event, target);
      if (dy === 0) return;
      const before = target.scrollTop;
      const maxScroll = Math.max(0, target.scrollHeight - target.clientHeight);
      const next = Math.min(maxScroll, Math.max(0, before + dy));
      if (next !== before) target.scrollTop = next;
      event.preventDefault();
    }

    root.addEventListener('wheel', onWheel, { passive: false });
    return () => root.removeEventListener('wheel', onWheel);
  }, []);
}
