import { onBeforeUnmount, onMounted, watch, type Ref } from 'vue';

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

/**
 * 在容器内查找当前可见的主纵向滚动容器。
 * 跳过 `inert`、`aria-hidden="true"`、`display: none`、`visibility: hidden` 的子树
 * （例如 `TableDetailLayout` 被覆盖的列表、`v-show` 隐藏的页签）。
 * 优先选择最外层且可视面积最大的滚动容器，避免页面内嵌的局部 `<pre>` 抢占主滚动。
 */
function findPrimaryScrollContainer(root: HTMLElement): HTMLElement | null {
  const candidates: Array<{ el: HTMLElement; area: number; depth: number }> = [];

  const visit = (parent: HTMLElement, depth: number) => {
    for (let child = parent.firstElementChild; child; child = child.nextElementSibling) {
      if (!(child instanceof HTMLElement)) continue;
      if (child.hasAttribute('inert') || child.getAttribute('aria-hidden') === 'true') continue;
      if (isHiddenByStyle(child)) continue;

      if (isVerticallyScrollable(child)) {
        candidates.push({
          el: child,
          area: child.clientWidth * child.clientHeight,
          depth,
        });
      }
      visit(child, depth + 1);
    }
  };

  visit(root, 0);
  if (!candidates.length) return null;

  // 若某个候选是另一个候选的祖先，剔除被嵌套的子候选（滚轮在空白处时应滚主容器）。
  const topLevel = candidates.filter(
    (item) => !candidates.some((other) => other.el !== item.el && other.el.contains(item.el)),
  );
  const pool = topLevel.length ? topLevel : candidates;
  pool.sort((a, b) => (b.area - a.area) || (a.depth - b.depth));
  return pool[0]?.el ?? null;
}

/**
 * 桌面端内容区空白处滚轮转发：
 * 当 `#main-content` 处于 `overflow: hidden` 桌面布局，而鼠标位于 1200px 内容列两侧空白、
 * 页头、标签栏、命令栏或无溢出外围留白区域并滚动滚轮时，若光标链路内没有可纵向滚动的祖先，
 * 自动将纵向滚轮转发给当前可见的主内部滚动容器，避免必须把指针移入具体表格/卡片正文才能滚动。
 */
export function useContentWheelForward(containerRef: Ref<HTMLElement | null>) {
  let boundElement: HTMLElement | null = null;

  function onWheel(event: WheelEvent) {
    const root = boundElement;
    if (!root) return;
    if (event.defaultPrevented || event.ctrlKey || event.deltaY === 0) return;
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;

    // 窄屏（<1024px）`#main-content` 放开为 `overflow-visible` 走页面级滚动，不介入。
    if (window.getComputedStyle(root).overflowY === 'visible') return;

    // 若事件目标本身已位于某个真正可纵向滚动的内部容器（如 Table、Textarea、CodeEditor、正文滚动区），
    // 交给浏览器原生滚动与滚动链处理，不抢占。
    let cursor: HTMLElement | null = event.target instanceof HTMLElement
      ? event.target
      : (event.target instanceof Node ? event.target.parentElement : null);
    while (cursor && cursor !== root) {
      if (isVerticallyScrollable(cursor)) return;
      cursor = cursor.parentElement;
    }

    const target = findPrimaryScrollContainer(root);
    if (!target) return;

    const dy = normalizeDeltaY(event, target);
    if (dy === 0) return;

    const before = target.scrollTop;
    const maxScroll = Math.max(0, target.scrollHeight - target.clientHeight);
    const next = Math.min(maxScroll, Math.max(0, before + dy));
    if (next !== before) {
      target.scrollTop = next;
    }
    event.preventDefault();
  }

  function detach() {
    if (!boundElement) return;
    boundElement.removeEventListener('wheel', onWheel);
    boundElement = null;
  }

  function attach(el: HTMLElement | null) {
    if (boundElement === el) return;
    detach();
    if (!el) return;
    boundElement = el;
    boundElement.addEventListener('wheel', onWheel, { passive: false });
  }

  onMounted(() => attach(containerRef.value));
  watch(containerRef, (el) => attach(el), { immediate: true, flush: 'post' });
  onBeforeUnmount(detach);
}
