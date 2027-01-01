import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { init, use as registerECharts } from 'echarts/core';
import { LineChart } from 'echarts/charts';
import { GridComponent, MarkLineComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { EChartsOption } from 'echarts';
import type { MetricSeriesData, MetricThreshold } from '@/utils/metrics';
import { resolveCssColor } from '@/utils/cssColor';
import { formatLatency, formatMetricAxisTime, formatMetricDateTime, formatPercent, formatRate, formatRateAxis } from '@/utils/metrics';

registerECharts([CanvasRenderer, LineChart, GridComponent, TooltipComponent, MarkLineComponent]);

/**
 * 指标历史图表（平均线 + 最小~最大阴影带 + 警告阈值）。
 *
 * 迁移说明：旧实现用 vue-echarts 的 `<VChart :option autoresize>`；React 版本不再引入
 * 任何 Vue 生态，改为在 `useEffect` 里用 `echarts/core` 的 `init()` 直接挂到 DOM，
 * ResizeObserver 等价 `autoresize`，卸载时 `dispose()`。option 计算逻辑（阈值分段、
 * 阴影带堆叠、tooltip、forced-colors / prefers-contrast 降级与 token 主题订阅）
 * 与旧实现一致。
 */
export interface MetricChartProps {
  series: MetricSeriesData[];
  valueKind: 'percent' | 'bytes' | 'latency';
  label: string;
  /** 警告阈值；达到/超过该值的平均线与最小~最大区间显示红色。 */
  threshold?: MetricThreshold;
  /** 按序列 id 指定的警告阈值；多序列图（如读/写、下载/上传）为每个序列单独画线。 */
  thresholds?: Record<string, MetricThreshold>;
  /** 阴影带 tooltip 文案；不传时 tooltip 只显示数值。 */
  bandLabels?: { average: string; minimum: string; maximum: string };
}

interface ChartTheme {
  palette: string[];
  surface: string;
  border: string;
  text: string;
  textMuted: string;
  gridLine: string;
  danger: string;
  highContrast: boolean;
}

/**
 * 令牌缺失（样式尚未加载、测试环境未注入 tokens.css）时的兜底主题。
 * 必须是完整、canvas 可解析的具体颜色：首帧就在 effect 之前渲染 option，
 * 空 palette 会让 zrender 拿到 `undefined` 而丢掉整条曲线。
 */
const FALLBACK_THEME: ChartTheme = {
  // 与 tokens.css 的浅色语义色顺序一致：accent、info、success、warning、danger、text-secondary。
  palette: ['#1463d5', '#1463d5', '#078466', '#99510a', '#cc4646', '#607186'],
  surface: '#ffffff',
  border: '#c7d1dc',
  text: '#132438',
  textMuted: '#607186',
  gridLine: '#e1e7ee',
  danger: '#cc4646',
  highContrast: false,
};

const EMPTY_THEME: ChartTheme = FALLBACK_THEME;

/** Canvas 需要具体颜色；CSS token 可能是 `color-mix(...)`/`var(...)`。 */
function tokenColor(styles: CSSStyleDeclaration, name: string): string {
  return resolveCssColor(styles.getPropertyValue(name).trim());
}

/** 读取系统色（forced-colors 下 Canvas/CanvasText 可读）；不支持时回退主题黑/白。 */
function systemColor(name: 'Canvas' | 'CanvasText', fallback: string): string {
  if (typeof document === 'undefined' || !document.body) return fallback;
  const probe = document.createElement('span');
  probe.style.color = name;
  probe.style.position = 'absolute';
  probe.style.visibility = 'hidden';
  document.body.appendChild(probe);
  try {
    const raw = window.getComputedStyle(probe).color;
    const resolved = resolveCssColor(raw);
    // jsdom/旧浏览器可能不解析系统色（返回空或原样关键字）→ 回退主题黑/白。
    if (!resolved || resolved.toLowerCase() === name.toLowerCase()) return fallback;
    return resolved;
  } finally {
    probe.remove();
  }
}

function readHighContrastTheme(): ChartTheme {
  const dark = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';
  // HC 下统一用系统前景/背景色：两条线同色，靠线型 + symbol 区分。
  const hcText = systemColor('CanvasText', dark ? '#ffffff' : '#000000');
  const hcSurface = systemColor('Canvas', dark ? '#000000' : '#ffffff');
  return {
    palette: [hcText, hcText, hcText, hcText, hcText, hcText],
    surface: hcSurface,
    border: hcText,
    text: hcText,
    textMuted: hcText,
    gridLine: hcText,
    danger: hcText,
    highContrast: true,
  };
}

function readTokenTheme(): ChartTheme {
  const styles = window.getComputedStyle(document.documentElement);
  const token = (name: string, fallback: string) => tokenColor(styles, name) || fallback;
  return {
    // 首序列优先取 accent ramp（随 data-accent 变化），其余沿用语义状态色。
    palette: [
      token('--color-accent', FALLBACK_THEME.palette[0]!),
      token('--color-info', FALLBACK_THEME.palette[1]!),
      token('--color-success', FALLBACK_THEME.palette[2]!),
      token('--color-warning', FALLBACK_THEME.palette[3]!),
      token('--color-danger', FALLBACK_THEME.palette[4]!),
      token('--color-text-secondary', FALLBACK_THEME.palette[5]!),
    ],
    surface: token('--color-surface-overlay', FALLBACK_THEME.surface),
    border: token('--color-border-strong', FALLBACK_THEME.border),
    text: token('--color-text', FALLBACK_THEME.text),
    textMuted: token('--color-text-secondary', FALLBACK_THEME.textMuted),
    gridLine: token('--color-border', FALLBACK_THEME.gridLine),
    danger: token('--color-danger', FALLBACK_THEME.danger),
    highContrast: false,
  };
}

function formatValueFor(valueKind: MetricChartProps['valueKind'], value: number) {
  if (valueKind === 'latency') return formatLatency(value);
  return valueKind === 'percent' ? formatPercent(value, 1) : formatRate(value);
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 第二条及后续序列用虚线 + 不同 symbol，避免只靠颜色区分（HC 下颜色会趋同）。 */
function seriesLineType(index: number): 'solid' | 'dashed' {
  return index % 2 === 1 ? 'dashed' : 'solid';
}

function seriesSymbol(index: number): 'circle' | 'diamond' | 'rect' {
  if (index === 1) return 'diamond';
  return index % 2 === 1 ? 'rect' : 'circle';
}

/** 取某个时间点（毫秒）的值；时间轴按毫秒对齐，找不到返回 null。 */
function valueAt(points: MetricSeriesData['points'], timeMs: number): number | null {
  for (const point of points) {
    if (new Date(point.time).getTime() === timeMs) return point.value;
  }
  return null;
}

function timeSpanOf(series: MetricSeriesData[]): number {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const item of series) {
    for (const point of item.points) {
      const at = new Date(point.time).getTime();
      if (!Number.isFinite(at)) continue;
      min = Math.min(min, at);
      max = Math.max(max, at);
    }
  }
  return Number.isFinite(min) && Number.isFinite(max) && max > min ? max - min : 0;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * Preferred split count for the ECharts time scale. Clamping the time scale
 * with minInterval/maxInterval = 6h collapsed a 24h extent to day-level ticks
 * (a single 00:00 label, FAC F-08); a denser split yields 6+ HH:mm labels for
 * 24h and 6-8 date labels for multi-day ranges (hideOverlap thins them).
 */
export function metricAxisSplitNumber(spanMs: number): number {
  if (!Number.isFinite(spanMs) || spanMs <= 0) return 4;
  return spanMs <= 12 * HOUR_MS ? 4 : 6;
}

/**
 * 按警告阈值拆分平均线：<= 阈值进入 normal，>= 阈值进入 over，并在穿越点插入
 * 阈值交点，避免两条线在跨越处断线。无阈值时只返回 normal。
 */
function splitAverageByThreshold(
  points: MetricSeriesData['points'],
  threshold?: MetricThreshold,
): { normal: Array<[number, number | null]>; over: Array<[number, number | null]> } {
  const raw = points.map((point) => ({ at: new Date(point.time).getTime(), value: point.value }));
  const normal: Array<[number, number | null]> = [];
  const over: Array<[number, number | null]> = [];
  if (!threshold) return { normal: raw.map((point) => [point.at, point.value]), over: [] };
  for (let index = 0; index < raw.length; index += 1) {
    const point = raw[index]!;
    if (point.value === null) {
      normal.push([point.at, null]);
      over.push([point.at, null]);
      continue;
    }
    const above = point.value >= threshold.value;
    // 两侧都保留同一时间轴：不属于自己的一段写 null，避免跨过另一段时错误连线。
    normal.push([point.at, above ? null : point.value]);
    over.push([point.at, above ? point.value : null]);
    const previous = raw[index - 1];
    if (!previous || previous.value === null) continue;
    const previousAbove = previous.value >= threshold.value;
    if (previousAbove === above) continue;
    const span = point.value - previous.value;
    const ratio = span === 0 ? 0 : (threshold.value - previous.value) / span;
    const crossing = previous.at + ratio * (point.at - previous.at);
    normal.push([crossing, threshold.value]);
    over.push([crossing, threshold.value]);
  }
  normal.sort((a, b) => a[0] - b[0]);
  over.sort((a, b) => a[0] - b[0]);
  return { normal, over };
}

/**
 * 最小~最大阴影带：用透明折线堆叠出区间。设置警告阈值后拆成“正常区间”和
 * “超阈值区间”两层，后者用 danger 色填充，使平均线与区间同时表达越界。
 */
function bandSeriesFor(
  item: MetricSeriesData,
  index: number,
  color: string,
  threshold: MetricThreshold | undefined,
  theme: ChartTheme,
) {
  const band = item.band;
  if (!band || !band.min.length || !band.max.length) return [];
  const lower = band.min.map((point) => [new Date(point.time).getTime(), point.value] as [number, number | null]);
  const normal = band.max.map((point, position) => {
    const at = new Date(point.time).getTime();
    const minValue = band.min[position]?.value;
    const maxValue = point.value;
    if (minValue === null || minValue === undefined || maxValue === null) return [at, null] as [number, number | null];
    const top = threshold ? Math.min(maxValue, threshold.value) : maxValue;
    return [at, Math.max(0, top - minValue)] as [number, number | null];
  });
  const over = threshold
    ? band.max.map((point, position) => {
      const at = new Date(point.time).getTime();
      const minValue = band.min[position]?.value;
      const maxValue = point.value;
      if (minValue === null || minValue === undefined || maxValue === null || maxValue <= threshold.value) {
        return [at, null] as [number, number | null];
      }
      return [at, Math.max(0, maxValue - Math.max(minValue, threshold.value))] as [number, number | null];
    })
    : [];
  const stack = `metric-band-${item.id || index}`;
  const series = [
    {
      id: `${item.id}-band-min`,
      name: `${item.name} band min`,
      type: 'line' as const,
      data: lower,
      stack,
      showSymbol: false,
      symbol: 'none',
      silent: true,
      z: 1,
      connectNulls: false,
      lineStyle: { opacity: 0, width: 0 },
      emphasis: { disabled: true },
    },
    {
      id: `${item.id}-band-normal`,
      name: `${item.name} band normal`,
      type: 'line' as const,
      data: normal,
      stack,
      showSymbol: false,
      symbol: 'none',
      silent: true,
      z: 1,
      connectNulls: false,
      lineStyle: { opacity: 0, width: 0 },
      areaStyle: { opacity: theme.highContrast ? 0.22 : 0.14, color },
      emphasis: { disabled: true },
    },
  ];
  if (threshold) {
    series.push({
      id: `${item.id}-band-over`,
      name: `${item.name} band over`,
      type: 'line' as const,
      data: over,
      stack,
      showSymbol: false,
      symbol: 'none',
      silent: true,
      z: 1,
      connectNulls: false,
      lineStyle: { opacity: 0, width: 0 },
      areaStyle: { opacity: theme.highContrast ? 0.32 : 0.24, color: theme.danger },
      emphasis: { disabled: true },
    });
  }
  return series;
}

function buildOption(input: {
  series: MetricSeriesData[];
  valueKind: MetricChartProps['valueKind'];
  threshold?: MetricThreshold;
  thresholds?: MetricChartProps['thresholds'];
  bandLabels?: MetricChartProps['bandLabels'];
  theme: ChartTheme;
}): EChartsOption {
  const { series: seriesData, valueKind, threshold, thresholds, bandLabels, theme } = input;
  const colors = theme.palette.length ? theme.palette : FALLBACK_THEME.palette;
  const hc = theme.highContrast;
  const timeSpanMs = timeSpanOf(seriesData);
  const hasBands = seriesData.some((item) => Boolean(item.band && item.band.min.length));
  const multipleSeries = seriesData.length > 1;
  const lineWidth = hc ? 3 : 2;
  // Seamark type scale: auxiliary chart text is 12px, never 10/11px (FAC F-09).
  const axisFontSize = 12;
  const axisSplitNumber = metricAxisSplitNumber(timeSpanMs);
  let thresholdLabels = 0;
  const showSymbol = hc || multipleSeries;
  const symbolSize = hc ? 7 : 5;
  const seriesList: Record<string, unknown>[] = [];
  const hasAnyThreshold = Boolean(threshold || (thresholds && Object.keys(thresholds).length > 0));

  seriesData.forEach((item, index) => {
    const color = colors[index % Math.max(colors.length, 1)]!;
    const itemThreshold = thresholds?.[item.id] ?? threshold;
    seriesList.push(...bandSeriesFor(item, index, color, itemThreshold, theme));
    const split = splitAverageByThreshold(item.points, itemThreshold);
    const hasOver = split.over.some((point) => typeof point[1] === 'number');
    // Multi-threshold charts alternate the label above/below the dashed line
    // and give it an opaque chip so it stays readable over curves (FAC F-09).
    const thresholdLabelPosition = thresholdLabels % 2 === 0 ? 'insideEndTop' : 'insideEndBottom';
    if (itemThreshold) thresholdLabels += 1;
    const markLine = itemThreshold
      ? {
          silent: true,
          symbol: 'none',
          label: {
            position: thresholdLabelPosition,
            color: theme.text,
            fontSize: axisFontSize,
            backgroundColor: theme.surface,
            borderColor: theme.border,
            borderWidth: 1,
            borderRadius: 3,
            padding: [2, 5],
          },
          lineStyle: {
            color: hc ? theme.palette[0] : theme.danger,
            type: 'dashed',
            width: hc ? 2 : 1,
            opacity: hc ? 1 : 0.75,
          },
          data: [{ yAxis: itemThreshold.value, name: itemThreshold.label, label: { formatter: itemThreshold.label } }],
        }
      : undefined;
    const normalSeries = {
      id: item.id,
      name: item.name,
      type: 'line',
      data: split.normal,
      showSymbol,
      symbol: seriesSymbol(index),
      symbolSize,
      connectNulls: false,
      lineStyle: { width: lineWidth, color, type: seriesLineType(index) },
      itemStyle: { color },
      // HC 下不铺面积；有阴影带时不给平均线铺面积，避免叠色。
      areaStyle: !hc && !item.band && seriesData.length === 1 && index === 0
        ? { opacity: 0.16, color }
        : undefined,
      emphasis: { focus: 'none', lineStyle: { width: hc ? 4 : 3, color } },
      markLine: !hasOver ? markLine : undefined,
    };
    seriesList.push(normalSeries);
    if (itemThreshold) {
      seriesList.push({
        id: `${item.id}-over`,
        name: item.name,
        type: 'line',
        data: split.over,
        showSymbol,
        symbol: seriesSymbol(index),
        symbolSize,
        connectNulls: false,
        lineStyle: {
          width: lineWidth,
          color: hc ? theme.palette[0] : theme.danger,
          type: seriesLineType(index),
        },
        itemStyle: { color: hc ? theme.palette[0] : theme.danger },
        areaStyle: !hc && !item.band && seriesData.length === 1 && index === 0
          ? { opacity: 0.16, color: theme.danger }
          : undefined,
        emphasis: {
          focus: 'none',
          lineStyle: { width: hc ? 4 : 3, color: hc ? theme.palette[0] : theme.danger },
        },
        markLine: hasOver ? markLine : undefined,
      });
    }
  });

  return {
    animation: false,
    color: colors,
    grid: { left: 4, right: 10, top: 10, bottom: 4, containLabel: true },
    tooltip: {
      trigger: 'axis',
      // Charts live inside native <dialog>.showModal() top-layer modals; appending
      // to <body> buries the tooltip behind the dialog and its backdrop. Mount
      // into the enclosing <dialog> when present (overflow is visible) so the
      // tooltip escapes card clipping while remaining in the top layer.
      appendTo: (chartContainer: HTMLElement) => chartContainer.closest('dialog') ?? document.body,
      className: 'metric-chart-tooltip',
      renderMode: 'html',
      backgroundColor: theme.surface,
      borderColor: theme.border,
      borderWidth: hc ? 2 : 1,
      padding: 0,
      textStyle: { color: theme.text, fontSize: 12 },
      axisPointer: {
        type: 'line',
        lineStyle: {
          color: theme.textMuted,
          width: hc ? 2 : 1,
          type: hc ? 'solid' : 'dashed',
          opacity: hc ? 1 : 0.6,
        },
      },
      formatter: (params: unknown) => {
        const rows = (Array.isArray(params) ? params : [params]) as Array<{
          name?: string;
          seriesId?: string;
          seriesName?: string;
          marker?: string;
          value?: unknown;
        }>;
        const rendered = rows.filter((row) => {
          const value = Array.isArray(row.value) ? row.value.at(-1) : row.value;
          return typeof value === 'number' && Number.isFinite(value);
        });
        if (!rendered.length) return '';
        const rawTime = Array.isArray(rendered[0]?.value) ? rendered[0]?.value?.[0] : undefined;
        const time = typeof rawTime === 'number' ? formatMetricDateTime(rawTime) : (rendered[0]?.name ?? '');
        // 有 band 时按时间点从原始序列取平均/最小/最大；堆叠序列的值只是差值，
        // 不能直接展示。tooltip 行数固定为每个实际序列一行。
        if ((hasBands || hasAnyThreshold) && typeof rawTime === 'number') {
          const markers = new Map<string, string>();
          for (const row of rows) {
            if (row.seriesId && row.marker) markers.set(row.seriesId, row.marker);
          }
          const labels = bandLabels;
          const body = seriesData.map((item) => {
            const average = valueAt(item.points, rawTime);
            const minimum = item.band ? valueAt(item.band.min, rawTime) : null;
            const maximum = item.band ? valueAt(item.band.max, rawTime) : null;
            if (average === null && minimum === null && maximum === null) return '';
            const pieces: string[] = [];
            if (average !== null) {
              pieces.push(labels ? `${labels.average} ${formatValueFor(valueKind, average)}` : formatValueFor(valueKind, average));
            }
            if (minimum !== null && maximum !== null) {
              pieces.push(labels
                ? `${labels.minimum} ${formatValueFor(valueKind, minimum)} – ${labels.maximum} ${formatValueFor(valueKind, maximum)}`
                : `${formatValueFor(valueKind, minimum)} – ${formatValueFor(valueKind, maximum)}`);
            }
            return `<div class="metric-chart-tooltip__row"><span class="metric-chart-tooltip__marker">${markers.get(item.id) ?? markers.get(`${item.id}-over`) ?? ''}</span><span class="metric-chart-tooltip__name">${escapeHtml(item.name)}</span><span class="metric-chart-tooltip__value">${escapeHtml(pieces.join(' · '))}</span></div>`;
          }).join('');
          return `<div class="metric-chart-tooltip__body">${time ? `<div class="metric-chart-tooltip__time">${escapeHtml(time)}</div>` : ''}${body}</div>`;
        }
        const body = rendered.map((row) => {
          const value = Array.isArray(row.value) ? Number(row.value.at(-1)) : Number(row.value);
          return `<div class="metric-chart-tooltip__row"><span class="metric-chart-tooltip__marker">${row.marker ?? ''}</span><span class="metric-chart-tooltip__name">${escapeHtml(String(row.seriesName ?? ''))}</span><span class="metric-chart-tooltip__value">${formatValueFor(valueKind, value)}</span></div>`;
        }).join('');
        return `<div class="metric-chart-tooltip__body">${time ? `<div class="metric-chart-tooltip__time">${escapeHtml(time)}</div>` : ''}${body}</div>`;
      },
    },
    xAxis: {
      type: 'time',
      splitNumber: axisSplitNumber,
      axisLine: { lineStyle: { color: theme.gridLine } },
      axisTick: { show: false },
      axisLabel: {
        color: theme.textMuted,
        fontSize: axisFontSize,
        hideOverlap: true,
        // Keep the edge labels out of the way so inner HH:mm ticks always show.
        showMinLabel: false,
        showMaxLabel: false,
        formatter: (value: number) => formatMetricAxisTime(value, timeSpanMs),
      },
      splitLine: { show: false },
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: valueKind === 'percent' ? 100 : undefined,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: theme.textMuted,
        fontSize: axisFontSize,
        formatter: (value: number) => {
          if (valueKind === 'latency') return `${value} ms`;
          return valueKind === 'percent' ? `${value}%` : formatRateAxis(value);
        },
      },
      splitLine: { lineStyle: { color: theme.gridLine, type: hc ? 'solid' : 'dashed', opacity: 1 } },
    },
    series: seriesList,
  } as unknown as EChartsOption;
}

/**
 * 组件自带尺寸与 tooltip 样式，不依赖所在页面加载 servers.css：
 * 服务器详情、概览首页的延迟/丢包图与设施页（MetricsFacility/NetworkProbeFacility）
 * 都直接挂载 MetricChart，任何一处漏写高度都会让 ECharts 拿到 0 高画布。
 * 父级若需要接管高度（如 `.srv-metric-chart > .metric-chart`）可用更高优先级覆盖。
 */
const METRIC_CHART_CSS = `
.metric-chart {
  position: relative;
  width: 100%;
  min-width: 0;
  height: 176px;
  min-height: 168px;
}
.metric-chart__host {
  width: 100%;
  height: 100%;
  min-height: 0;
}
.metric-chart-tooltip {
  /* appendTo leaves an empty, still-static div inside the target container
     (enclosing <dialog> or <body>) before the first show; those placeholders
     would each add border height. ECharts sets an inline display:block when
     showing, which overrides this default. */
  display: none;
  overflow: hidden;
  border-radius: var(--radius-control);
  background: var(--color-surface-overlay) !important;
  border: 1px solid var(--color-border-strong) !important;
  box-shadow: var(--shadow-overlay);
  color: var(--color-text);
  font-family: var(--font-sans);
  font-size: 12px;
  line-height: 18px;
}
.metric-chart-tooltip__body {
  display: grid;
  gap: 6px;
  min-width: 150px;
  max-width: min(320px, calc(100vw - 32px));
  padding: 10px;
}
.metric-chart-tooltip__time {
  color: var(--color-text-secondary);
  font-size: 12px;
  line-height: 18px;
  letter-spacing: 0.02em;
  white-space: nowrap;
}
.metric-chart-tooltip__row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  line-height: 18px;
}
.metric-chart-tooltip__marker {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 10px;
  height: 10px;
  flex: none;
}
.metric-chart-tooltip__name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-secondary);
  font-weight: 500;
}
.metric-chart-tooltip__value {
  color: var(--color-text);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
@media (forced-colors: active) {
  .metric-chart-tooltip {
    background: Canvas !important;
    color: CanvasText !important;
    border-color: CanvasText !important;
    box-shadow: none !important;
  }
  .metric-chart-tooltip__time,
  .metric-chart-tooltip__name,
  .metric-chart-tooltip__value {
    color: CanvasText;
  }
}
`;

export function MetricChart({ series, valueKind, label, threshold, thresholds, bandLabels }: MetricChartProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<ReturnType<typeof init> | null>(null);
  const highContrastRef = useRef(false);
  const [theme, setTheme] = useState<ChartTheme>(EMPTY_THEME);

  const applyTheme = useCallback(() => {
    setTheme(highContrastRef.current ? readHighContrastTheme() : readTokenTheme());
  }, []);

  // ECharts 实例：挂载时 init、容器尺寸变化时 resize、卸载时 dispose（替代 vue-echarts 的 autoresize）。
  // 容器为 0 尺寸（隐藏的后台 tab、首帧布局未完成）时跳过 resize，避免 ECharts 反复告警；
  // 待 ResizeObserver / window resize 带来非零尺寸后再恢复。
  useEffect(() => {
    const element = hostRef.current;
    if (!element) return;
    const chart = init(element);
    chartRef.current = chart;
    const resizeIfVisible = () => {
      if (!chartRef.current) return;
      if (element.clientWidth <= 0 || element.clientHeight <= 0) return;
      chartRef.current.resize();
    };
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resizeIfVisible) : null;
    observer?.observe(element);
    window.addEventListener('resize', resizeIfVisible);
    resizeIfVisible();
    return () => {
      window.removeEventListener('resize', resizeIfVisible);
      observer?.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  // 主题 / 高对比度订阅：accent、背景、Mica、主题切换都会改变图表取用的 token，必须重新读取。
  useEffect(() => {
    const contrastQueries: MediaQueryList[] = [];
    const contrastCleanups: Array<() => void> = [];
    const syncContrast = () => {
      highContrastRef.current = contrastQueries.some((query) => query.matches);
      applyTheme();
    };
    const watchContrastQuery = (query: MediaQueryList) => {
      const handler = () => syncContrast();
      if (typeof query.addEventListener === 'function') {
        query.addEventListener('change', handler);
        contrastCleanups.push(() => query.removeEventListener('change', handler));
      } else if (typeof query.addListener === 'function') {
        query.addListener(handler);
        contrastCleanups.push(() => query.removeListener(handler));
      }
    };

    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      for (const media of ['(forced-colors: active)', '(prefers-contrast: more)']) {
        try {
          const query = window.matchMedia(media);
          contrastQueries.push(query);
          watchContrastQuery(query);
        } catch {
          // 老环境不支持该媒体查询时忽略，按普通主题渲染。
        }
      }
      highContrastRef.current = contrastQueries.some((query) => query.matches);
    }
    applyTheme();
    const themeObserver = new MutationObserver(() => applyTheme());
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-accent', 'data-background', 'data-mica'],
    });

    return () => {
      themeObserver.disconnect();
      for (const cleanup of contrastCleanups) cleanup();
    };
  }, [applyTheme]);

  const option = useMemo(
    () => buildOption({ series, valueKind, threshold, thresholds, bandLabels, theme }),
    [series, valueKind, threshold, thresholds, bandLabels, theme],
  );

  useEffect(() => {
    chartRef.current?.setOption(option, { notMerge: true });
  }, [option]);

  return (
    <>
      <style>{METRIC_CHART_CSS}</style>
      <div className="metric-chart" role="img" aria-label={label} data-testid="metric-chart">
        <div ref={hostRef} className="metric-chart__host" aria-hidden="true" />
      </div>
    </>
  );
}

export default MetricChart;
