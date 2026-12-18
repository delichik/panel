import { useEffect, useRef, type CSSProperties } from 'react';
import * as echarts from 'echarts';
import type { EChartsOption } from 'echarts';
import { useI18n } from '@/i18n';
import { cn } from '@/utils/cn';

export interface ChartProps {
  option: EChartsOption;
  /** Chart height in px or any CSS length (default 260). */
  height?: number | string;
  ariaLabel?: string;
  loading?: boolean;
  className?: string;
  /** Replace the whole option instead of merging with the previous one (default true). */
  notMerge?: boolean;
}

function readToken(styles: CSSStyleDeclaration, name: string, fallback: string): string {
  const value = styles.getPropertyValue(name).trim();
  return value || fallback;
}

/**
 * Build an ECharts theme object from the live Seamark CSS custom properties.
 * Reading them on every init keeps charts in sync with the active light/dark
 * theme without maintaining a second palette table in JS.
 */
function buildChartTheme(): { signature: string; theme: Record<string, unknown> } {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const text = readToken(styles, '--color-text', '#1f2937');
  const secondary = readToken(styles, '--color-text-secondary', '#5b6472');
  const tertiary = readToken(styles, '--color-text-tertiary', '#8a94a3');
  const border = readToken(styles, '--color-border', '#d9dee7');
  const gridLine = readToken(styles, '--color-border-subtle', border);
  const accent = readToken(styles, '--color-accent', '#2563eb');
  const success = readToken(styles, '--color-success', '#16a34a');
  const warning = readToken(styles, '--color-warning', '#d97706');
  const danger = readToken(styles, '--color-danger', '#dc2626');
  const info = readToken(styles, '--color-info', accent);
  const surface = readToken(styles, '--color-surface', '#ffffff');
  const muted = readToken(styles, '--color-surface-muted', '#f5f6f8');

  const palette = [accent, success, warning, danger, info, secondary];
  const axisStyle = {
    axisLine: { lineStyle: { color: border } },
    axisTick: { lineStyle: { color: border } },
    axisLabel: { color: secondary },
    splitLine: { lineStyle: { color: gridLine } },
    nameTextStyle: { color: secondary },
  };

  const theme: Record<string, unknown> = {
    color: palette,
    backgroundColor: 'transparent',
    textStyle: { color: secondary, fontFamily: readToken(styles, '--font-sans', 'inherit') },
    title: { textStyle: { color: text }, subtextStyle: { color: secondary } },
    legend: { textStyle: { color: secondary }, pageTextStyle: { color: secondary } },
    tooltip: {
      backgroundColor: surface,
      borderColor: border,
      borderWidth: 1,
      textStyle: { color: text },
      extraCssText: 'box-shadow: none; border-radius: var(--radius-control, 8px);',
    },
    categoryAxis: axisStyle,
    valueAxis: axisStyle,
    logAxis: axisStyle,
    timeAxis: axisStyle,
    line: { symbol: 'circle', symbolSize: 6, lineStyle: { width: 2 } },
    bar: { barMaxWidth: 28, itemStyle: { borderRadius: [3, 3, 0, 0] } },
    pie: { itemStyle: { borderColor: surface, borderWidth: 2 } },
    visualMap: { textStyle: { color: secondary } },
    dataZoom: {
      textStyle: { color: secondary },
      borderColor: border,
      fillerColor: muted,
      handleStyle: { color: accent, borderColor: accent },
    },
  };

  return {
    signature: [text, secondary, border, gridLine, accent, success, warning, danger, surface, muted].join('|'),
    theme,
  };
}

/**
 * Thin ECharts wrapper: initializes once, follows option/loading changes,
 * resizes with its container or the window, and rebuilds its theme when
 * `document.documentElement.dataset.theme` (or the token values behind it)
 * changes. Disposes on unmount.
 */
export function Chart({
  option,
  height = 260,
  ariaLabel,
  loading = false,
  className,
  notMerge = true,
}: ChartProps) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const optionRef = useRef(option);
  optionRef.current = option;
  const notMergeRef = useRef(notMerge);
  notMergeRef.current = notMerge;
  const loadingRef = useRef(loading);
  loadingRef.current = loading;
  const labelRef = useRef(ariaLabel);
  labelRef.current = ariaLabel;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;

    let chart: echarts.ECharts | null = null;
    let signature = '';
    let disposed = false;

    const loadingOptions = () => {
      const styles = getComputedStyle(document.documentElement);
      return {
        text: t('ui.loading'),
        color: readToken(styles, '--color-accent', '#2563eb'),
        textColor: readToken(styles, '--color-text-secondary', '#5b6472'),
        maskColor: 'transparent',
        fontSize: 12,
      };
    };

    const applyLoading = () => {
      if (!chart) return;
      if (loadingRef.current) chart.showLoading('default', loadingOptions());
      else chart.hideLoading();
    };

    const mount = () => {
      if (disposed) return;
      const built = buildChartTheme();
      signature = built.signature;
      if (chart) {
        chart.dispose();
        chart = null;
        chartRef.current = null;
      }
      try {
        chart = echarts.init(el, built.theme, { renderer: 'canvas' });
      } catch {
        // No canvas (e.g. jsdom): leave the empty container rather than break the page.
        chart = null;
        chartRef.current = null;
        return;
      }
      chartRef.current = chart;
      try {
        chart.setOption(optionRef.current, { notMerge: notMergeRef.current });
      } catch {
        // Ignore malformed partial options; ECharts logs details in dev.
      }
      applyLoading();
      chart.resize();
    };

    mount();

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        if (chart) chart.resize();
      });
      observer.observe(el);
    }
    const onWindowResize = () => {
      if (chart) chart.resize();
    };
    window.addEventListener('resize', onWindowResize);

    // Theme changes happen through data-theme or a class on <html> (plus any
    // inline token override). Rebuild only when the resolved palette moved.
    let themeObserver: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined') {
      themeObserver = new MutationObserver(() => {
        const next = buildChartTheme();
        if (next.signature === signature) return;
        mount();
      });
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme', 'class', 'style'],
      });
    }

    return () => {
      disposed = true;
      observer?.disconnect();
      themeObserver?.disconnect();
      window.removeEventListener('resize', onWindowResize);
      if (chart) {
        chart.dispose();
        chart = null;
      }
      chartRef.current = null;
    };
    // The chart instance lives for the component's lifetime; option/loading are synced below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    try {
      chart.setOption(option, { notMerge });
    } catch {
      // Keep the previous render when a partial update is malformed.
    }
  }, [option, notMerge]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    if (loading) {
      const styles = getComputedStyle(document.documentElement);
      chart.showLoading('default', {
        text: t('ui.loading'),
        color: readToken(styles, '--color-accent', '#2563eb'),
        textColor: readToken(styles, '--color-text-secondary', '#5b6472'),
        maskColor: 'transparent',
        fontSize: 12,
      });
    } else {
      chart.hideLoading();
    }
  }, [loading, t]);

  const resolvedHeight = typeof height === 'number' ? `${Math.max(1, height)}px` : height;
  const style: CSSProperties = { height: resolvedHeight };

  return (
    <div
      ref={containerRef}
      className={cn('ui-chart', className)}
      style={style}
      role="img"
      aria-label={ariaLabel ?? t('ui.chart')}
      aria-busy={loading || undefined}
      data-loading={loading ? 'true' : undefined}
    />
  );
}

export default Chart;
