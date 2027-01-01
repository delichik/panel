// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { focusRouteHeading, focusWithoutScroll } from './focus';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('focusWithoutScroll', () => {
  it('moves focus with preventScroll so teleported popups never scroll the shell', () => {
    const focusSpy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(() => undefined);
    const target = document.createElement('button');

    focusWithoutScroll(target);

    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
    expect(focusSpy).toHaveBeenCalledTimes(1);
  });

  it('is a no-op for missing targets', () => {
    const focusSpy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(() => undefined);
    focusWithoutScroll(null);
    focusWithoutScroll(undefined);
    expect(focusSpy).not.toHaveBeenCalled();
  });
});

describe('focusRouteHeading', () => {
  const containers: HTMLElement[] = [];
  const cleanups: Array<() => void> = [];

  function makeContainer(html: string) {
    const container = document.createElement('main');
    container.tabIndex = -1;
    container.innerHTML = html;
    document.body.appendChild(container);
    containers.push(container);
    return container;
  }

  afterEach(() => {
    cleanups.splice(0).forEach((cleanup) => cleanup());
    containers.splice(0).forEach((container) => container.remove());
  });

  it('focuses the heading of a page that has already committed', async () => {
    const container = makeContainer('<h1 tabindex="-1">Overview</h1>');
    cleanups.push(focusRouteHeading(container));

    await waitFor(() => expect(document.activeElement).toBe(container.querySelector('h1')));
  });

  it('waits while the lazy route fallback is visible, then focuses the heading once the page commits', async () => {
    const container = makeContainer('<div class="route-fallback">Loading</div>');
    cleanups.push(focusRouteHeading(container));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.activeElement).not.toBe(container);

    container.innerHTML = '<h1 tabindex="-1">Lazy page</h1>';
    await waitFor(() => expect(document.activeElement).toBe(container.querySelector('h1')));
  });

  it('falls back to the content region when the committed page has no heading', async () => {
    const container = makeContainer('<p>No heading here</p>');
    cleanups.push(focusRouteHeading(container));

    await waitFor(() => expect(document.activeElement).toBe(container));
  });

  it('falls back to the content region when the heading cannot take focus', async () => {
    const container = makeContainer('<h1>Not focusable</h1>');
    cleanups.push(focusRouteHeading(container));

    await waitFor(() => expect(document.activeElement).toBe(container));
  });

  it('cancels a pending handoff when the next navigation replaces it', async () => {
    const container = makeContainer('<div class="route-fallback">Loading</div>');
    const cleanup = focusRouteHeading(container);
    cleanup();
    container.innerHTML = '<h1 tabindex="-1">Later page</h1>';
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(document.activeElement).not.toBe(container.querySelector('h1'));
    expect(document.activeElement).not.toBe(container);
  });
});
