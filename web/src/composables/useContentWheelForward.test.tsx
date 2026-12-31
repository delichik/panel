// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useRef } from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useContentWheelForward } from './useContentWheelForward';

/**
 * jsdom has no layout engine, so every scroll container gets an explicit
 * client/scroll box. `scrollTop` is a plain numeric property here and is
 * clamped by the hook itself, which mirrors what a browser does natively.
 */
function setBox(el: Element, clientHeight: number, scrollHeight: number, clientWidth = 320) {
  const target = el as HTMLElement;
  Object.defineProperty(target, 'clientHeight', { configurable: true, value: clientHeight });
  Object.defineProperty(target, 'scrollHeight', { configurable: true, value: scrollHeight });
  Object.defineProperty(target, 'clientWidth', { configurable: true, value: clientWidth });
}

function ShellHarness() {
  const shellRef = useRef<HTMLDivElement | null>(null);
  useContentWheelForward(shellRef);
  return (
    <div ref={shellRef} data-testid="shell" style={{ overflowY: 'hidden', overflowX: 'hidden' }}>
      <header data-testid="shell-header">header</header>
      <main data-testid="shell-main" style={{ overflowY: 'hidden' }}>
        <div data-testid="page">
          <header data-testid="page-header">page header</header>
          <div data-testid="page-body" style={{ overflowY: 'auto', overscrollBehaviorY: 'auto' }}>
            <div data-testid="table-wrap" style={{ overflowY: 'auto', overscrollBehaviorY: 'auto' }}>
              <div data-testid="row">row</div>
            </div>
          </div>
        </div>
      </main>
      <div data-testid="hidden-wrap" aria-hidden="true">
        <div data-testid="hidden-scroller" style={{ overflowY: 'auto' }} />
      </div>
      <dialog data-testid="dialog" open>
        <div data-testid="dialog-body" style={{ overflowY: 'auto', overscrollBehaviorY: 'contain' }} />
      </dialog>
    </div>
  );
}

function renderShell() {
  const view = render(<ShellHarness />);
  const get = (id: string) => view.getByTestId(id);
  const shell = get('shell');
  const pageBody = get('page-body');
  const tableWrap = get('table-wrap');
  // Default wide desktop fixture: shell clips, the table pane scrolls inside a
  // non-scrolling page body (`.page-body--fill`), exactly like `/servers`.
  setBox(shell, 848, 848, 1440);
  setBox(pageBody, 600, 600, 1100);
  setBox(tableWrap, 400, 1000, 1080);
  setBox(get('hidden-scroller'), 300, 900, 300);
  setBox(get('dialog-body'), 300, 900, 500);
  setBox(document.documentElement, 900, 900, 1440);
  return { ...view, get, shell, pageBody, tableWrap };
}

function wheel(target: Element, init: Partial<WheelEventInit> = {}): WheelEvent {
  const event = new WheelEvent('wheel', {
    bubbles: true,
    cancelable: true,
    deltaY: 100,
    deltaX: 0,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

describe('useContentWheelForward', () => {
  it('forwards wheel over shell/page chrome to the leaf internal scroller', () => {
    const { get, pageBody, tableWrap } = renderShell();
    // `.page-body--fill` does not scroll on desktop; only the table pane does.
    setBox(pageBody, 600, 600, 1100);
    setBox(tableWrap, 400, 1000, 1080);

    const headerEvent = wheel(get('page-header'), { deltaY: 120 });
    expect(headerEvent.defaultPrevented).toBe(true);
    expect(tableWrap.scrollTop).toBe(120);
    expect(pageBody.scrollTop).toBe(0);

    const shellHeaderEvent = wheel(get('shell-header'), { deltaY: 80 });
    expect(shellHeaderEvent.defaultPrevented).toBe(true);
    expect(tableWrap.scrollTop).toBe(200);
    expect(pageBody.scrollTop).toBe(0);
  });

  it('prefers the leaf table pane over a scrollable page-body wrapper', () => {
    const { get, pageBody, tableWrap } = renderShell();
    // Both wrappers are scrollable in this synthetic fixture; the hook must pick
    // the leaf table pane instead of the wrapper that contains it.
    setBox(pageBody, 500, 1200, 1100);
    setBox(tableWrap, 400, 1000, 1080);

    wheel(get('shell-header'), { deltaY: 120 });
    expect(tableWrap.scrollTop).toBe(120);
    expect(pageBody.scrollTop).toBe(0);
  });

  it('does not intercept a wheel gesture over an inner scroller that can still move', () => {
    const { get, tableWrap } = renderShell();
    tableWrap.scrollTop = 100;

    const event = wheel(get('row'), { deltaY: 80 });
    // Native scrolling owns this gesture: the hook must neither preventDefault
    // (jsdom does not scroll natively) nor move the scroller itself.
    expect(event.defaultPrevented).toBe(false);
    expect(tableWrap.scrollTop).toBe(100);
  });

  it('hands leftover delta to the outer page scroller when a list reaches its bottom', () => {
    const { get, pageBody, tableWrap } = renderShell();
    setBox(pageBody, 500, 1200, 1100); // scrollable page body
    tableWrap.scrollTop = 600; // at bottom edge

    const event = wheel(get('row'), { deltaY: 120 });
    expect(event.defaultPrevented).toBe(true);
    expect(tableWrap.scrollTop).toBe(600);
    expect(pageBody.scrollTop).toBe(120);
  });

  it('hands leftover delta to the outer scroller when a list reaches its top', () => {
    const { get, pageBody, tableWrap } = renderShell();
    setBox(pageBody, 500, 1200, 1100);
    tableWrap.scrollTop = 0;
    pageBody.scrollTop = 200;

    const event = wheel(get('row'), { deltaY: -120 });
    expect(event.defaultPrevented).toBe(true);
    expect(tableWrap.scrollTop).toBe(0);
    expect(pageBody.scrollTop).toBe(80);
  });

  it('prefers the innermost scroller when a list is at its edge and outer is not scrollable', () => {
    const { get, pageBody, tableWrap } = renderShell();
    setBox(pageBody, 600, 600, 1100); // fixed, non-scrollable page body
    tableWrap.scrollTop = 600;

    // Nothing left to scroll on desktop (shell clips); the event is left alone.
    const event = wheel(get('row'), { deltaY: 100 });
    expect(event.defaultPrevented).toBe(false);
    expect(tableWrap.scrollTop).toBe(600);
    expect(pageBody.scrollTop).toBe(0);
  });

  it('does not swallow the gesture when every outer scroller is already at its edge', () => {
    const { get, pageBody, tableWrap } = renderShell();
    setBox(pageBody, 500, 1200, 1100);
    tableWrap.scrollTop = 600;
    pageBody.scrollTop = 700;

    const event = wheel(get('row'), { deltaY: 100 });
    expect(event.defaultPrevented).toBe(false);
    expect(tableWrap.scrollTop).toBe(600);
    expect(pageBody.scrollTop).toBe(700);

    tableWrap.scrollTop = 0;
    pageBody.scrollTop = 0;
    const upEvent = wheel(get('row'), { deltaY: -100 });
    expect(upEvent.defaultPrevented).toBe(false);
  });

  it('carries the gesture from the header through both inner and outer scrollers', () => {
    const { get, pageBody, tableWrap } = renderShell();
    setBox(pageBody, 500, 1200, 1100);
    tableWrap.scrollTop = 550; // 50 px left before the edge

    const event = wheel(get('page-header'), { deltaY: 200 });
    expect(event.defaultPrevented).toBe(true);
    expect(tableWrap.scrollTop).toBe(600);
    expect(pageBody.scrollTop).toBe(150);
  });

  it('respects an overscroll-behavior barrier on a contained pane', () => {
    const { get, pageBody, tableWrap } = renderShell();
    setBox(pageBody, 500, 1200, 1100);
    tableWrap.style.overscrollBehaviorY = 'contain';
    tableWrap.scrollTop = 600;

    const event = wheel(get('row'), { deltaY: 120 });
    expect(event.defaultPrevented).toBe(false);
    expect(tableWrap.scrollTop).toBe(600);
    expect(pageBody.scrollTop).toBe(0);

    // A contained pane that can still scroll is also left to native scrolling.
    tableWrap.scrollTop = 100;
    const moving = wheel(get('row'), { deltaY: 80 });
    expect(moving.defaultPrevented).toBe(false);
    expect(pageBody.scrollTop).toBe(0);
  });

  it('leaves wheel events inside an open dialog untouched and ignores it as a primary scroller', () => {
    const { get, tableWrap } = renderShell();
    // Only the dialog body is scrollable; the page has no internal scroller.
    setBox(tableWrap, 400, 400, 1080);
    const dialogBody = get('dialog-body');
    dialogBody.scrollTop = 500;

    const inDialog = wheel(dialogBody, { deltaY: 120 });
    expect(inDialog.defaultPrevented).toBe(false);
    expect(dialogBody.scrollTop).toBe(500);

    const onChrome = wheel(get('page-header'), { deltaY: 120 });
    expect(onChrome.defaultPrevented).toBe(false);
    expect(dialogBody.scrollTop).toBe(500);
  });

  it('skips inert / aria-hidden subtrees when choosing a primary scroller', () => {
    const { get, tableWrap } = renderShell();
    setBox(get('hidden-scroller'), 300, 900, 300); // larger area than tableWrap
    setBox(tableWrap, 300, 800, 320);

    const event = wheel(get('page-header'), { deltaY: 100 });
    expect(event.defaultPrevented).toBe(true);
    expect(tableWrap.scrollTop).toBe(100);
    expect(get('hidden-scroller').scrollTop).toBe(0);

    // And gestures originating in that hidden subtree are ignored entirely.
    const hiddenBefore = tableWrap.scrollTop;
    const hiddenEvent = wheel(get('hidden-scroller'), { deltaY: 100 });
    expect(hiddenEvent.defaultPrevented).toBe(false);
    expect(tableWrap.scrollTop).toBe(hiddenBefore);
  });

  it('stays out of the way on narrow screens where the shell releases page scrolling', () => {
    const { get, shell, pageBody, tableWrap } = renderShell();
    shell.style.overflowY = 'visible';
    setBox(document.documentElement, 844, 2500, 390);
    setBox(pageBody, 2400, 2400, 390);
    setBox(tableWrap, 500, 2500, 390);
    tableWrap.scrollTop = 2000; // at bottom edge

    const event = wheel(get('row'), { deltaY: 120 });
    expect(event.defaultPrevented).toBe(false);
    expect(tableWrap.scrollTop).toBe(2000);
    expect(pageBody.scrollTop).toBe(0);
    expect(document.documentElement.scrollTop).toBe(0);

    const headerEvent = wheel(get('page-header'), { deltaY: 120 });
    expect(headerEvent.defaultPrevented).toBe(false);
    expect(tableWrap.scrollTop).toBe(2000);
  });

  it('normalizes line and page delta modes', () => {
    const { get, tableWrap } = renderShell();

    wheel(get('page-header'), { deltaY: 3, deltaMode: 1 });
    expect(tableWrap.scrollTop).toBe(48); // 3 lines * 16px

    tableWrap.scrollTop = 0;
    wheel(get('page-header'), { deltaY: 1, deltaMode: 2 });
    expect(tableWrap.scrollTop).toBe(400); // one page = primary clientHeight
  });

  it('ignores ctrl+wheel zoom, horizontal gestures, zero delta and already-handled events', () => {
    const { get, tableWrap } = renderShell();

    expect(wheel(get('page-header'), { deltaY: 100, ctrlKey: true }).defaultPrevented).toBe(false);
    expect(wheel(get('page-header'), { deltaY: 40, deltaX: 120 }).defaultPrevented).toBe(false);
    expect(wheel(get('page-header'), { deltaY: 0 }).defaultPrevented).toBe(false);

    const handled = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 });
    handled.preventDefault();
    get('page-header').dispatchEvent(handled);
    expect(tableWrap.scrollTop).toBe(0);
  });

  it('clamps forwarded scrolling at the outer scroller boundary', () => {
    const { get, pageBody, tableWrap } = renderShell();
    setBox(pageBody, 500, 1200, 1100);
    tableWrap.scrollTop = 600;
    pageBody.scrollTop = 680; // 20 px before outer bottom

    const event = wheel(get('row'), { deltaY: 200 });
    expect(event.defaultPrevented).toBe(true);
    expect(pageBody.scrollTop).toBe(700);
    expect(tableWrap.scrollTop).toBe(600);
  });
});

describe('nested scroller chain contract (outside the shell)', () => {
  const read = (relative: string) =>
    readFileSync(resolve(__dirname, relative), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const cases: Array<[string, string, RegExp]> = [
    ['../components/ui/ui.css', '.ui-table-wrap', /\.ui-table-wrap\s*\{[^}]*\}/],
    ['../pages/events/ops-shared.css', '.ops-pre', /\.ops-pre\s*\{[^}]*\}/],
    ['../pages/applications/applications.css', '.apps-log-pre', /\.apps-log-pre\s*\{[^}]*\}/],
    ['../styles/base.css', '.u-internal-scroll', /\.u-internal-scroll\s*\{[^}]*\}/],
    ['../styles/base.css', '.fill-scroll', /\.fill-scroll\s*\{[^}]*\}/],
    ['../pages/servers/servers.css', '.srv-tab__scroll', /\.srv-tab__scroll\s*\{[^}]*\}/],
  ];

  it('lets tables, log blocks and internal fill panes chain wheel travel vertically', () => {
    for (const [file, selector, pattern] of cases) {
      const block = read(file).match(pattern)?.[0];
      expect(block, selector).toBeTruthy();
      expect(block, selector).toMatch(/overscroll-behavior-x:\s*contain;/);
      expect(block, selector).toMatch(/overscroll-behavior-y:\s*auto;/);
      // A shorthand `overscroll-behavior: contain` would reintroduce the trap.
      expect(block, selector).not.toMatch(/\boverscroll-behavior\s*:/);
    }
  });

  it('keeps dialog and drawer bodies as modal scroll barriers', () => {
    const ui = read('../components/ui/ui.css');
    expect(ui).toMatch(/\.ui-dialog__body\s*\{[^}]*overscroll-behavior:\s*contain;/);
    expect(ui).toMatch(/\.ui-drawer__body\s*\{[^}]*overscroll-behavior:\s*contain;/);
  });
});

describe('shell scroll-chaining contract (shell.css)', () => {
  const css = readFileSync(resolve(__dirname, '../components/layout/shell.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');

  it('releases vertical overscroll containment for shell page scrollers', () => {
    const rule = css.match(/\.shell \.page-body,[\s\S]*?\{[^}]*overscroll-behavior-y:\s*auto;[^}]*\}/);
    expect(rule).not.toBeNull();
    for (const selector of [
      '.shell .page-body',
      '.shell .u-internal-scroll',
      '.shell .fill-scroll',
      '.shell .ui-table-wrap',
      '.shell .srv-tab__scroll',
      '.shell .settings-page__body',
      '.shell .ops-pre',
      '.shell .apps-log-pre',
    ]) {
      expect(rule![0]).toContain(selector);
    }
    // Not forceful: normal cascade/specificity should resolve the override.
    expect(rule![0]).not.toContain('!important');
    // Horizontal containment stays with the original rules.
    expect(rule![0]).not.toMatch(/overscroll-behavior\s*:/);
  });

  it('keeps contained scroll panes (nav, dialogs, popovers) untouched', () => {
    // `.nav` keeps its own containment inside the shell.
    expect(css).toMatch(/\.nav\s*\{[^}]*overscroll-behavior:\s*contain;/);
    // Dialog/drawer/popover bodies are intentionally not part of the override.
    expect(css).not.toMatch(/\.shell \.ui-dialog__body/);
    expect(css).not.toMatch(/\.shell \.ui-drawer__body/);
    expect(css).not.toMatch(/\.shell \.ui-popover/);
    expect(css).not.toMatch(/\.shell \.nav\b/);
  });
});
