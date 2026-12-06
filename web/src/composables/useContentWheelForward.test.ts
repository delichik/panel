// @vitest-environment jsdom
import { defineComponent, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { useContentWheelForward } from './useContentWheelForward';

function setGeometry(el: HTMLElement, { clientWidth = 800, clientHeight = 400, scrollHeight = 400, scrollTop = 0 }) {
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: clientWidth });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: clientHeight });
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight });
  el.scrollTop = scrollTop;
}

describe('useContentWheelForward', () => {
  it('forwards vertical wheel events from blank margins to the active primary scroll container', () => {
    const Host = defineComponent({
      setup() {
        const main = ref<HTMLElement | null>(null);
        useContentWheelForward(main);
        return { main };
      },
      template: `
        <main ref="main" style="overflow-y: hidden">
          <div data-margin style="height: 600px">
            <header data-header>Title</header>
            <div data-scroller style="overflow-y: auto">Content</div>
          </div>
        </main>
      `,
    });

    const wrapper = mount(Host, { attachTo: document.body });
    const margin = wrapper.get('[data-margin]').element as HTMLElement;
    const scroller = wrapper.get('[data-scroller]').element as HTMLElement;
    setGeometry(scroller, { clientWidth: 1000, clientHeight: 500, scrollHeight: 1500, scrollTop: 0 });

    const wheel = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true });
    margin.dispatchEvent(wheel);

    expect(scroller.scrollTop).toBe(120);
    expect(wheel.defaultPrevented).toBe(true);
    wrapper.unmount();
  });

  it('does not hijack native wheel events when the pointer is already inside a scrollable container', () => {
    const Host = defineComponent({
      setup() {
        const main = ref<HTMLElement | null>(null);
        useContentWheelForward(main);
        return { main };
      },
      template: `
        <main ref="main" style="overflow-y: hidden">
          <div data-scroller style="overflow-y: auto">
            <div data-child>Inner</div>
          </div>
        </main>
      `,
    });

    const wrapper = mount(Host, { attachTo: document.body });
    const scroller = wrapper.get('[data-scroller]').element as HTMLElement;
    const child = wrapper.get('[data-child]').element as HTMLElement;
    setGeometry(scroller, { clientWidth: 1000, clientHeight: 500, scrollHeight: 1500, scrollTop: 10 });

    const wheel = new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true });
    child.dispatchEvent(wheel);

    expect(scroller.scrollTop).toBe(10);
    expect(wheel.defaultPrevented).toBe(false);
    wrapper.unmount();
  });

  it('skips hidden/inert TableDetailLayout lists and targets the visible covered detail scroller', () => {
    const Host = defineComponent({
      setup() {
        const main = ref<HTMLElement | null>(null);
        useContentWheelForward(main);
        return { main };
      },
      template: `
        <main ref="main" style="overflow-y: hidden">
          <div data-blank>Blank</div>
          <div inert aria-hidden="true" style="visibility: hidden">
            <div data-list-scroller style="overflow-y: auto">Hidden list</div>
          </div>
          <div>
            <div data-detail-scroller style="overflow-y: auto">Visible detail</div>
          </div>
        </main>
      `,
    });

    const wrapper = mount(Host, { attachTo: document.body });
    const blank = wrapper.get('[data-blank]').element as HTMLElement;
    const listScroller = wrapper.get('[data-list-scroller]').element as HTMLElement;
    const detailScroller = wrapper.get('[data-detail-scroller]').element as HTMLElement;
    setGeometry(listScroller, { clientWidth: 1200, clientHeight: 800, scrollHeight: 2400, scrollTop: 0 });
    setGeometry(detailScroller, { clientWidth: 900, clientHeight: 500, scrollHeight: 1600, scrollTop: 0 });

    const wheel = new WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true });
    blank.dispatchEvent(wheel);

    expect(listScroller.scrollTop).toBe(0);
    expect(detailScroller.scrollTop).toBe(80);
    wrapper.unmount();
  });

  it('does nothing on narrow viewports where #main-content uses overflow-y: visible', () => {
    const Host = defineComponent({
      setup() {
        const main = ref<HTMLElement | null>(null);
        useContentWheelForward(main);
        return { main };
      },
      template: `
        <main ref="main" style="overflow-y: visible">
          <div data-blank>Blank</div>
          <div data-scroller style="overflow-y: auto">Content</div>
        </main>
      `,
    });

    const wrapper = mount(Host, { attachTo: document.body });
    const blank = wrapper.get('[data-blank]').element as HTMLElement;
    const scroller = wrapper.get('[data-scroller]').element as HTMLElement;
    setGeometry(scroller, { clientWidth: 400, clientHeight: 300, scrollHeight: 900, scrollTop: 0 });

    const wheel = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true });
    blank.dispatchEvent(wheel);

    expect(scroller.scrollTop).toBe(0);
    expect(wheel.defaultPrevented).toBe(false);
    wrapper.unmount();
  });

  it('ignores horizontal scrolling and ctrl+wheel zoom gestures', () => {
    const Host = defineComponent({
      setup() {
        const main = ref<HTMLElement | null>(null);
        useContentWheelForward(main);
        return { main };
      },
      template: `
        <main ref="main" style="overflow-y: hidden">
          <div data-blank>Blank</div>
          <div data-scroller style="overflow-y: auto">Content</div>
        </main>
      `,
    });

    const wrapper = mount(Host, { attachTo: document.body });
    const blank = wrapper.get('[data-blank]').element as HTMLElement;
    const scroller = wrapper.get('[data-scroller]').element as HTMLElement;
    setGeometry(scroller, { clientWidth: 1000, clientHeight: 500, scrollHeight: 1500, scrollTop: 0 });

    blank.dispatchEvent(new WheelEvent('wheel', { deltaX: 120, deltaY: 10, bubbles: true, cancelable: true }));
    blank.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, ctrlKey: true, bubbles: true, cancelable: true }));

    expect(scroller.scrollTop).toBe(0);
    wrapper.unmount();
  });
});
