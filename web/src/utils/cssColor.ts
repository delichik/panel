function parseComponent(token: string): number | null {
  const value = token.trim();
  if (!value) return null;
  if (value.endsWith('%')) {
    const percent = Number(value.slice(0, -1));
    return Number.isFinite(percent) ? percent / 100 : null;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function linearToSrgb(value: number): number {
  const clamped = Math.min(1, Math.max(0, value));
  return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
}

function srgbToLinear(value: number): number {
  const clamped = Math.min(1, Math.max(0, value));
  return clamped <= 0.04045 ? clamped / 12.92 : ((clamped + 0.055) / 1.055) ** 2.4;
}

/**
 * Convert modern CSS Color 4 serializations produced by `getComputedStyle`
 * (Chromium prints `color-mix(...)` results as `color(srgb r g b / a)`) into
 * the legacy `rgb()/rgba()` form that ECharts' zrender parser accepts.
 *
 * zrender 5.x `parse()` does not understand `color(...)` and returns
 * `undefined`, which silently drops a series' line/area colour. Plain
 * hex/rgb/hsl strings (and anything we cannot safely convert) pass through
 * unchanged so callers never silently inherit an unrelated colour.
 */
export function normalizeColorForCanvas(value: string): string {
  if (!value) return value;
  const match = /^color\(\s*([a-z0-9-]+)\s+([^)]+)\)$/i.exec(value.trim());
  if (!match) return value;
  const space = match[1]!.toLowerCase();
  if (space !== 'srgb' && space !== 'srgb-linear' && space !== 'display-p3') return value;
  const [componentPart, alphaPart] = match[2]!.split('/');
  const tokens = componentPart!.trim().split(/\s+/);
  if (tokens.length !== 3) return value;
  const components = tokens.map(parseComponent);
  if (components.some((component) => component === null)) return value;
  const [r0, g0, b0] = components as [number, number, number];

  let r = r0;
  let g = g0;
  let b = b0;
  if (space === 'srgb-linear') {
    r = linearToSrgb(r0);
    g = linearToSrgb(g0);
    b = linearToSrgb(b0);
  } else if (space === 'display-p3') {
    // P3 与 sRGB 共用传递曲线，只差一个线性 RGB 原色矩阵；负值/越界按 sRGB 色域裁剪。
    const lr = srgbToLinear(r0);
    const lg = srgbToLinear(g0);
    const lb = srgbToLinear(b0);
    r = 1.22494017628056 * lr - 0.22494017628056 * lg;
    g = -0.042056954709688 * lr + 1.04205695470969 * lg;
    b = -0.019637554590334 * lr - 0.078636045550631 * lg + 1.09827360014097 * lb;
  }

  const toByte = (component: number) => Math.min(255, Math.max(0, Math.round(component * 255)));
  let alpha = 1;
  if (alphaPart !== undefined) {
    const parsedAlpha = parseComponent(alphaPart);
    if (parsedAlpha === null) return value;
    alpha = Math.min(1, Math.max(0, parsedAlpha));
  }
  const rgb = `${toByte(r)}, ${toByte(g)}, ${toByte(b)}`;
  return alpha >= 1 ? `rgb(${rgb})` : `rgba(${rgb}, ${Number(alpha.toFixed(4))})`;
}

/**
 * Resolve a CSS color token (hex / rgb(a) / color-mix(...) / etc.) to a concrete
 * color string that canvas renderers can parse.
 *
 * CSS custom properties can hold functional colors such as `color-mix(...)`
 * (the dark-theme accent ramp does); ECharts/zrender cannot parse those, so a
 * hidden element's computed `color` is used to materialize the real value.
 * Chromium serializes the computed result as `color(srgb ...)`, which zrender
 * also rejects, so the computed value is normalized to `rgb()/rgba()`.
 * Invalid values fall back to the raw token so callers never silently inherit
 * an unrelated color.
 */
export function resolveCssColor(raw: string, doc: Document | null = typeof document === 'undefined' ? null : document): string {
  if (!raw || !doc) return raw;
  const probe = doc.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;inline-size:0;block-size:0';
  doc.body.appendChild(probe);
  try {
    probe.style.color = '';
    probe.style.color = raw;
    // The CSSOM rejects invalid values by clearing style.color.
    if (!probe.style.color) return raw;
    const computed = doc.defaultView?.getComputedStyle(probe).color || raw;
    return normalizeColorForCanvas(computed);
  } finally {
    probe.remove();
  }
}
