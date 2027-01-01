// @vitest-environment jsdom
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MetricSeriesData } from '@/utils/metrics';

/**
 * MetricChart 直接调用 `echarts/core` 的 `init()`；这里 mock `init`/`use`
 * 并捕获每次 `setOption` 的 option 与实例方法，避免 jsdom 真正绘制 canvas。
 */
const captured = vi.hoisted(() => ({
  options: [] as unknown[],
  charts: [] as Array<{ setOption: (option: unknown) => void; resize: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }>,
}));

vi.mock('echarts/core', () => ({
  use: vi.fn(),
  init: vi.fn(() => {
    const chart = {
      setOption: (option: unknown) => {
        captured.options.push(option);
      },
      resize: vi.fn(),
      dispose: vi.fn(),
    };
    captured.charts.push(chart);
    return chart;
  }),
}));
vi.mock('echarts/charts', () => ({ LineChart: {} }));
vi.mock('echarts/components', () => ({ GridComponent: {}, MarkLineComponent: {}, TooltipComponent: {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: {} }));

import MetricChart from './MetricChart';

type MediaHandlers = Set<(event: MediaQueryListEvent) => void>;

function stubMatchMedia(initial: Record<string, boolean> = {}) {
  const current = { ...initial };
  const listeners = new Map<string, MediaHandlers>();
  const makeQuery = (query: string) => ({
    media: query,
    get matches() {
      return Boolean(current[query]);
    },
    onchange: null,
    addEventListener: (_type: 'change', handler: (event: MediaQueryListEvent) => void) => {
      if (!listeners.has(query)) listeners.set(query, new Set());
      listeners.get(query)!.add(handler);
    },
    removeEventListener: (_type: 'change', handler: (event: MediaQueryListEvent) => void) => {
      listeners.get(query)?.delete(handler);
    },
    addListener: (handler: (event: MediaQueryListEvent) => void) => {
      if (!listeners.has(query)) listeners.set(query, new Set());
      listeners.get(query)!.add(handler);
    },
    removeListener: (handler: (event: MediaQueryListEvent) => void) => {
      listeners.get(query)?.delete(handler);
    },
    dispatchEvent: () => true,
  });
  vi.stubGlobal('matchMedia', vi.fn((query: string) => makeQuery(query)));
  return {
    set(query: string, matches: boolean) {
      current[query] = matches;
      listeners.get(query)?.forEach((handler) => handler({ matches } as MediaQueryListEvent));
    },
  };
}

interface ResizeObserverStub {
  callback: ResizeObserverCallback;
  targets: Element[];
  disconnect: ReturnType<typeof vi.fn>;
}

function stubResizeObserver(): ResizeObserverStub[] {
  const observers: ResizeObserverStub[] = [];
  class ResizeObserverMock {
    callback: ResizeObserverCallback;
    targets: Element[] = [];
    observe = vi.fn((target: Element) => {
      this.targets.push(target);
    });
    unobserve = vi.fn();
    disconnect = vi.fn();
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
      observers.push(this as unknown as ResizeObserverStub);
    }
  }
  vi.stubGlobal('ResizeObserver', ResizeObserverMock);
  return observers;
}

function series(id: string, name: string, value: number): MetricSeriesData {
  return { id, name, points: [{ time: '2026-08-01T00:00:00.000Z', value }] };
}

function latestOption(): Record<string, any> {
  return captured.options[captured.options.length - 1] as Record<string, any>;
}

function setHostSize(container: HTMLElement, width: number, height: number) {
  const host = container.querySelector('.metric-chart__host') as HTMLElement;
  Object.defineProperty(host, 'clientWidth', { value: width, configurable: true });
  Object.defineProperty(host, 'clientHeight', { value: height, configurable: true });
  return host;
}

beforeEach(() => {
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.dataset.theme = 'light';
  for (const name of ['--color-accent', '--color-info', '--color-success', '--color-warning', '--color-danger', '--color-text', '--color-text-secondary', '--color-border', '--color-border-strong', '--color-surface-overlay']) {
    document.documentElement.style.removeProperty(name);
  }
  captured.options.length = 0;
  captured.charts.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute('data-theme');
});

describe('MetricChart series differentiation', () => {
  it('uses dashed lines and different symbols for multiple series (not color-only)', () => {
    const { getByTestId } = render(
      <MetricChart series={[series('rx', 'RX', 10), series('tx', 'TX', 20)]} valueKind="bytes" label="Traffic" />,
    );
    const option = latestOption();
    expect(option.series).toHaveLength(2);
    expect(option.series[0].lineStyle.type).toBe('solid');
    expect(option.series[1].lineStyle.type).toBe('dashed');
    expect(option.series[0].symbol).not.toBe(option.series[1].symbol);
    expect(option.series[0].showSymbol).toBe(true);
    expect(option.series[1].showSymbol).toBe(true);
    expect(option.series[0].emphasis.focus).toBe('none');
    expect(getByTestId('metric-chart')).toHaveAttribute('role', 'img');
  });

  it('keeps a single series solid/without symbols and still has no focus emphasis', () => {
    render(<MetricChart series={[series('rx', 'RX', 10)]} valueKind="bytes" label="Traffic" />);
    const option = latestOption();
    expect(option.series[0].lineStyle.type).toBe('solid');
    expect(option.series[0].showSymbol).toBe(false);
    expect(option.series[0].emphasis.focus).toBe('none');
  });

  it('colors the average line and band portions above the warning threshold red', () => {
    document.documentElement.style.setProperty('--color-danger', '#cc0000');
    const time = '2026-08-01T00:00:00.000Z';
    const banded: MetricSeriesData = {
      id: 'cpu',
      name: 'CPU',
      points: [{ time, value: 20 }],
      band: { min: [{ time, value: 10 }], max: [{ time, value: 30 }] },
    };
    render(
      <MetricChart
        series={[banded]}
        valueKind="percent"
        label="CPU usage"
        threshold={{ value: 15, label: 'Warning 15%' }}
      />,
    );
    const option = latestOption();

    // 阈值把阴影带拆成正常段和超阈值段，并把平均线拆成正常/超阈值两条。
    expect(option.series.map((item: { id: string }) => item.id)).toEqual([
      'cpu-band-min', 'cpu-band-normal', 'cpu-band-over', 'cpu', 'cpu-over',
    ]);
    expect(option.series[2].areaStyle.color).toBeTruthy();
    expect(option.series[4].markLine.data[0].yAxis).toBe(15);
    expect(option.series[4].lineStyle.color).toBeTruthy();
    expect(option.visualMap).toBeUndefined();
    document.documentElement.style.removeProperty('--color-danger');
  });

  it('renders a min–max band behind the average line and reports all three values in the tooltip', () => {
    const time = '2026-08-01T00:00:00.000Z';
    const banded: MetricSeriesData = {
      id: 'cpu',
      name: 'CPU',
      points: [{ time, value: 20 }],
      band: { min: [{ time, value: 10 }], max: [{ time, value: 30 }] },
    };
    render(
      <MetricChart
        series={[banded]}
        valueKind="percent"
        label="CPU usage"
        bandLabels={{ average: 'Avg', minimum: 'Min', maximum: 'Max' }}
      />,
    );
    const option = latestOption();

    // 两条透明堆叠线组成阴影带，第三条是平均值线。
    expect(option.series).toHaveLength(3);
    expect(option.series[0].stack).toBe(option.series[1].stack);
    expect(option.series[1].areaStyle.opacity).toBeGreaterThan(0);
    expect(option.series[1].data).toEqual([[new Date(time).getTime(), 20]]);
    expect(option.series[2].id).toBe('cpu');

    const html = option.tooltip.formatter([{
      seriesId: 'cpu',
      value: [new Date(time).getTime(), 20],
      marker: '<span class="marker"></span>',
    }]);
    expect(html).toContain('Avg 20.0%');
    expect(html).toContain('Min 10.0% – Max 30.0%');
    // marker 被收进固定宽度的格子，避免不同序列 marker 尺寸不一导致行错位。
    expect(html).toContain('metric-chart-tooltip__marker');
  });

  it('draws a separate threshold line for each series from the thresholds map', () => {
    const time = '2026-08-01T00:00:00.000Z';
    const read: MetricSeriesData = { id: 'read', name: 'Read', points: [{ time, value: 20 }] };
    const write: MetricSeriesData = { id: 'write', name: 'Write', points: [{ time, value: 5 }] };
    render(
      <MetricChart
        series={[read, write]}
        valueKind="bytes"
        label="Disk throughput"
        thresholds={{
          read: { value: 15, label: 'Read ≥ 15' },
          write: { value: 10, label: 'Write ≥ 10' },
        }}
      />,
    );
    const items = latestOption().series as Array<{
      id: string;
      markLine?: { data: Array<{ yAxis: number; name: string }> };
    }>;
    const readOver = items.find((item) => item.id === 'read-over');
    const writeNormal = items.find((item) => item.id === 'write');
    const writeOver = items.find((item) => item.id === 'write-over');
    expect(readOver?.markLine?.data[0]).toMatchObject({ yAxis: 15, name: 'Read ≥ 15' });
    expect(writeNormal?.markLine?.data[0]).toMatchObject({ yAxis: 10, name: 'Write ≥ 10' });
    expect(writeOver?.markLine).toBeUndefined();
  });

  it('mounts tooltips inside the enclosing dialog and falls back to document.body', () => {
    const dialog = document.createElement('dialog');
    document.body.appendChild(dialog);
    const { container, unmount } = render(
      <MetricChart series={[series('rx', 'RX', 10)]} valueKind="bytes" label="Traffic" />,
      { container: dialog.appendChild(document.createElement('div')) },
    );
    const option = latestOption();
    expect(option.tooltip.appendToBody).toBeUndefined();
    const host = container.querySelector('.metric-chart__host') as HTMLElement;
    expect(option.tooltip.appendTo(host)).toBe(dialog);
    unmount();
    dialog.remove();

    const outside = render(<MetricChart series={[series('rx', 'RX', 10)]} valueKind="bytes" label="Traffic" />);
    const outsideHost = outside.container.querySelector('.metric-chart__host') as HTMLElement;
    expect(latestOption().tooltip.appendTo(outsideHost)).toBe(document.body);
    outside.unmount();
  });

  it('disposes the ECharts instance on unmount', () => {
    const { unmount } = render(<MetricChart series={[series('rx', 'RX', 10)]} valueKind="bytes" label="Traffic" />);
    expect(captured.charts).toHaveLength(1);
    const chart = captured.charts[0]!;
    unmount();
    expect(chart.dispose).toHaveBeenCalledTimes(1);
  });
});

describe('MetricChart canvas-safe colors', () => {
  it('always hands concrete, parseable colors to ECharts even before tokens are read', () => {
    render(<MetricChart series={[series('cpu', 'CPU', 10)]} valueKind="percent" label="CPU usage" />);
    // 首次以及主题读取后的每次 setOption 都不能出现空 palette / undefined 颜色。
    expect(captured.options.length).toBeGreaterThan(0);
    for (const raw of captured.options as Array<Record<string, any>>) {
      expect(Array.isArray(raw.color)).toBe(true);
      expect(raw.color.length).toBe(6);
      for (const color of raw.color) {
        expect(typeof color).toBe('string');
        expect(color).not.toBe('');
        expect(color).not.toContain('color(');
      }
      expect(raw.series[0].lineStyle.color).toBeTruthy();
      expect(raw.series[0].itemStyle.color).toBeTruthy();
    }
  });

  it('reads the accent token and concretizes it for zrender', () => {
    document.documentElement.style.setProperty('--color-accent', '#123456');
    render(<MetricChart series={[series('rx', 'RX', 10)]} valueKind="bytes" label="Traffic" />);
    const option = latestOption();
    // resolveCssColor 把 hex 具体化为 canvas 可用的 rgb()。
    expect(option.color[0]).toBe('rgb(18, 52, 86)');
    expect(option.series[0].lineStyle.color).toBe('rgb(18, 52, 86)');
  });

  it('normalizes Chromium color(srgb ...) computed results before they reach ECharts', async () => {
    // jsdom 不序列化 color-mix；直接模拟 Chromium 对深色 accent 的 computed 结果。
    const realGetComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element: Element, pseudo?: string | null) => {
      const computed = realGetComputedStyle(element, pseudo ?? undefined);
      if ((element as HTMLElement).style?.color?.startsWith('color-mix(')) {
        return new Proxy(computed, {
          get(target, prop, receiver) {
            if (prop === 'color') return 'color(srgb 0.46549 0.645176 0.904471)';
            return Reflect.get(target, prop, receiver);
          },
        }) as CSSStyleDeclaration;
      }
      return computed;
    });
    const raw = 'color-mix(in srgb, #1463d5 58%, #ffffff)';
    const probe = document.createElement('span');
    probe.style.color = raw;
    const accepted = probe.style.color !== '';
    probe.remove();
    if (!accepted) {
      // 若 jsdom 的 CSSOM 不认 color-mix，则走原始值回退（真实浏览器始终可用）。
      document.documentElement.style.setProperty('--color-accent', '#1463d5');
      render(<MetricChart series={[series('rx', 'RX', 10)]} valueKind="bytes" label="Traffic" />);
      expect(latestOption().color[0]).toBe('rgb(20, 99, 213)');
      return;
    }
    document.documentElement.style.setProperty('--color-accent', raw);
    render(<MetricChart series={[series('rx', 'RX', 10)]} valueKind="bytes" label="Traffic" />);
    expect(latestOption().color[0]).toBe('rgb(119, 165, 231)');
  });
});

describe('MetricChart self-contained sizing', () => {
  it('embeds size rules for the root and host so zero-height pages cannot collapse the canvas', () => {
    const { container } = render(<MetricChart series={[series('rx', 'RX', 10)]} valueKind="bytes" label="Traffic" />);
    const styleText = container.querySelector('style')?.textContent ?? '';
    expect(styleText).toContain('.metric-chart {');
    expect(styleText).toContain('height: 176px;');
    expect(styleText).toContain('.metric-chart__host {');
    expect(styleText).toContain('height: 100%;');
    const root = container.querySelector('[data-testid="metric-chart"]')!;
    expect(root).toHaveClass('metric-chart');
    expect(root.querySelector('.metric-chart__host')).not.toBeNull();
  });

  it('embeds tooltip styles (including forced-colors) with the component, not only in servers.css', () => {
    const { container } = render(<MetricChart series={[series('rx', 'RX', 10)]} valueKind="bytes" label="Traffic" />);
    const styleText = container.querySelector('style')?.textContent ?? '';
    expect(styleText).toContain('.metric-chart-tooltip {');
    // Tooltip hosts appended to <body> stay display:none until ECharts first
    // shows them; otherwise their empty border boxes grow document scrollHeight.
    expect(styleText).toMatch(/\.metric-chart-tooltip\s*\{[^}]*display:\s*none;/);
    expect(styleText).toContain('.metric-chart-tooltip__body');
    expect(styleText).toContain('.metric-chart-tooltip__time');
    expect(styleText).toContain('.metric-chart-tooltip__row');
    expect(styleText).toContain('.metric-chart-tooltip__name');
    expect(styleText).toContain('.metric-chart-tooltip__value');
    expect(styleText).toContain('forced-colors: active');
    expect(styleText).toContain('background: Canvas !important;');
  });

  it('skips resizing while the host has zero size and catches up when it becomes visible', () => {
    const observers = stubResizeObserver();
    const { container } = render(<MetricChart series={[series('rx', 'RX', 10)]} valueKind="bytes" label="Traffic" />);
    const chart = captured.charts[0]!;
    const host = setHostSize(container, 0, 0);

    // 隐藏 tab：0 尺寸时 ResizeObserver 回调不应触发 ECharts 告警。
    observers[0]!.callback([{ target: host } as unknown as ResizeObserverEntry], observers[0] as unknown as ResizeObserver);
    expect(chart.resize).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('resize'));
    expect(chart.resize).not.toHaveBeenCalled();

    // 变为可见后恢复 resize。
    Object.defineProperty(host, 'clientWidth', { value: 560, configurable: true });
    Object.defineProperty(host, 'clientHeight', { value: 176, configurable: true });
    observers[0]!.callback([{ target: host } as unknown as ResizeObserverEntry], observers[0] as unknown as ResizeObserver);
    expect(chart.resize).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('resize'));
    expect(chart.resize).toHaveBeenCalledTimes(2);
  });

  it('falls back to window resize when ResizeObserver is unavailable', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    const { container } = render(<MetricChart series={[series('rx', 'RX', 10)]} valueKind="bytes" label="Traffic" />);
    const chart = captured.charts[0]!;
    setHostSize(container, 560, 176);
    window.dispatchEvent(new Event('resize'));
    expect(chart.resize).toHaveBeenCalledTimes(1);
  });
});

describe('MetricChart high contrast', () => {
  it('degrades to readable system colors and stronger strokes under forced-colors', () => {
    stubMatchMedia({ '(forced-colors: active)': true });
    render(<MetricChart series={[series('rx', 'RX', 10), series('tx', 'TX', 20)]} valueKind="bytes" label="Traffic" />);
    const option = latestOption();

    // 2 条线同色（系统前景），靠 dashed + symbol 区分。
    expect(option.color[0]).toBe(option.color[1]);
    expect(option.color[0]).toMatch(/^#(?:000000|ffffff)$/);
    expect(option.series[0].lineStyle.color).toBe(option.color[0]);
    expect(option.series[1].lineStyle.color).toBe(option.color[0]);
    expect(option.series[0].lineStyle.width).toBe(3);
    expect(option.series[1].lineStyle.type).toBe('dashed');
    expect(option.series[0].symbol).not.toBe(option.series[1].symbol);
    expect(option.series[0].showSymbol).toBe(true);
    expect(option.series[0].areaStyle).toBeUndefined();

    // 轴 / tooltip 也必须是可读系统色，且与前景不同（背景）。
    expect(option.yAxis.axisLabel.color).toBe(option.color[0]);
    expect(option.xAxis.axisLine.lineStyle.color).toBe(option.color[0]);
    expect(option.tooltip.backgroundColor).toBe(option.tooltip.textStyle.color === '#000000' ? '#ffffff' : '#000000');
    expect(option.tooltip.textStyle.color).toBe(option.color[0]);
    expect(option.tooltip.borderWidth).toBe(2);
    expect(option.series[0].emphasis.focus).toBe('none');
  });

  it('reacts to prefers-contrast change events at runtime', async () => {
    const media = stubMatchMedia({ '(forced-colors: active)': false, '(prefers-contrast: more)': false });
    render(<MetricChart series={[series('rx', 'RX', 10)]} valueKind="bytes" label="Traffic" />);
    expect(latestOption().series[0].lineStyle.width).toBe(2);

    await act(async () => {
      media.set('(prefers-contrast: more)', true);
    });
    expect(latestOption().series[0].lineStyle.width).toBe(3);
    expect(latestOption().series[0].lineStyle.color).toMatch(/^#(?:000000|ffffff)$/);
  });

  it('falls back to the normal token palette when no contrast query matches', () => {
    document.documentElement.style.setProperty('--color-accent', '#123456');
    stubMatchMedia({ '(forced-colors: active)': false, '(prefers-contrast: more)': false });
    render(<MetricChart series={[series('rx', 'RX', 10)]} valueKind="bytes" label="Traffic" />);
    expect(latestOption().color[0]).toBe('rgb(18, 52, 86)');
  });

  it('re-reads tokens when data-theme or data-accent changes', async () => {
    document.documentElement.style.setProperty('--color-accent', '#123456');
    render(<MetricChart series={[series('rx', 'RX', 10)]} valueKind="bytes" label="Traffic" />);
    expect(latestOption().color[0]).toBe('rgb(18, 52, 86)');

    document.documentElement.style.setProperty('--color-accent', '#654321');
    await act(async () => {
      document.documentElement.dataset.theme = 'dark';
      await Promise.resolve();
    });
    expect(latestOption().color[0]).toBe('rgb(101, 67, 33)');
  });

  it('asks ECharts for a denser 24h time split instead of collapsing the x-axis to day ticks', () => {
    const start = Date.UTC(2026, 7, 1);
    const points = Array.from({ length: 49 }, (_, index) => ({
      time: new Date(start + index * 30 * 60 * 1000).toISOString(),
      value: 10 + (index % 5),
    }));
    render(<MetricChart series={[{ id: 'latency', name: 'Latency', points }]} valueKind="latency" label="Latency" />);
    const option = latestOption();
    expect(option.xAxis.splitNumber).toBe(6);
    expect(option.xAxis.minInterval).toBeUndefined();
    expect(option.xAxis.maxInterval).toBeUndefined();
    expect(option.xAxis.axisLabel.hideOverlap).toBe(true);
    expect(option.xAxis.axisLabel.showMinLabel).toBe(false);
    expect(option.xAxis.axisLabel.showMaxLabel).toBe(false);
  });
});
