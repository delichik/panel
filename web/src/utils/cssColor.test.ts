// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { normalizeColorForCanvas, resolveCssColor } from './cssColor';

describe('resolveCssColor', () => {
  it('resolves hex/rgb tokens through computed style for canvas consumers', () => {
    expect(resolveCssColor('#ff0000')).toContain('rgb');
    expect(resolveCssColor('rgb(1, 2, 3)')).toContain('rgb');
  });

  it('falls back to the raw token for invalid values and empty input', () => {
    expect(resolveCssColor('')).toBe('');
    expect(resolveCssColor('definitely-not-a-color')).toBe('definitely-not-a-color');
  });

  it('returns the raw token when no document is available (SSR/tests)', () => {
    expect(resolveCssColor('color-mix(in srgb, #0078d4 45%, white)', null)).toBe('color-mix(in srgb, #0078d4 45%, white)');
  });
});

describe('normalizeColorForCanvas', () => {
  it('converts the computed dark-theme accent (color(srgb ...)) into legacy rgb() that zrender parses', () => {
    // Chromium 对 `color-mix(in srgb, #1463d5 58%, #ffffff)` 的 computed 值序列化。
    expect(normalizeColorForCanvas('color(srgb 0.46549 0.645176 0.904471)')).toBe('rgb(119, 165, 231)');
  });

  it('keeps alpha as rgba() and clamps out-of-gamut components', () => {
    expect(normalizeColorForCanvas('color(srgb 1 0 0 / 0.5)')).toBe('rgba(255, 0, 0, 0.5)');
    expect(normalizeColorForCanvas('color(srgb 1.2 -0.1 0.5 / 50%)')).toBe('rgba(255, 0, 128, 0.5)');
    expect(normalizeColorForCanvas('color(srgb 0 0 0 / 1)')).toBe('rgb(0, 0, 0)');
  });

  it('converts srgb-linear and display-p3 spaces to sRGB', () => {
    expect(normalizeColorForCanvas('color(srgb-linear 0.5 0.5 0.5)')).toBe('rgb(188, 188, 188)');
    // 纯 P3 绿超出 sRGB 色域 → 裁剪到 (0, 255, 0) 附近。
    const p3Green = normalizeColorForCanvas('color(display-p3 0 1 0)');
    expect(p3Green).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
    const channels = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(p3Green)!.slice(1).map(Number);
    expect(channels[1]!).toBeGreaterThan(240);
    expect(channels[0]!).toBeLessThan(10);
    expect(channels[2]!).toBeLessThan(60);
  });

  it('passes through legacy colors and unparseable values unchanged', () => {
    expect(normalizeColorForCanvas('#1463d5')).toBe('#1463d5');
    expect(normalizeColorForCanvas('rgb(1, 2, 3)')).toBe('rgb(1, 2, 3)');
    expect(normalizeColorForCanvas('')).toBe('');
    expect(normalizeColorForCanvas('color(oklch 0.6 0.1 240)')).toBe('color(oklch 0.6 0.1 240)');
    expect(normalizeColorForCanvas('color(srgb 1 2)')).toBe('color(srgb 1 2)');
    expect(normalizeColorForCanvas('color(srgb nope 0 0)')).toBe('color(srgb nope 0 0)');
    expect(normalizeColorForCanvas('color(srgb 1 0 0 / nope)')).toBe('color(srgb 1 0 0 / nope)');
  });
});
