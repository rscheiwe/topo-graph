import type { EdgeStyle, HighlightOptions, NodeStyle, QualityPreset, RenderMode } from '../types';

/** Fully-resolved render settings (what the backend reads each frame). */
export interface RenderSettings {
  mode: RenderMode;
  background: [number, number, number]; // sRGB 0..1
  accent: [number, number, number]; // sRGB 0..1
  sizeScale: number;
  minPx: number;
  shading: 'studio' | 'flat' | 'matcap' | 'pbr';
  rim: number;
  ao: boolean;
  aoStrength: number;
  aoRadius: number; // world units
  outline: boolean;
  outlineWidth: number;
  outlineStrength: number;
  fog: boolean;
  fogStrength: number;
  bloom: number;
  exposure: number;
  tonemap: 'aces' | 'agx' | 'none';
  edgeOpacity: number;
  edgeWidthScale: number;
  edgeCurve: number;
  arrows: boolean;
  edgeGradient: boolean;
  dimAlpha: number;
  highlightActive: boolean;
  /** highlight.hoverEdge === 'soft'. */
  hoverEdgeSoft: boolean;
  hoverEdgeStrength: number;
  pathColor: [number, number, number]; // sRGB 0..1
  renderScale: number;
  newDuration: number; // seconds of "new" accent
  /** density-splat sub-3px edges when the graph has > 1.5M edges (T39) */
  edgeSplat: boolean;
}

export const QUALITY_PRESETS: Record<Exclude<QualityPreset, 'auto'>, Partial<RenderSettings>> = {
  low: { ao: false, outline: false, fog: false, bloom: 0, renderScale: 0.75 },
  medium: { ao: false, outline: true, fog: true, bloom: 0, renderScale: 1 },
  high: { ao: true, outline: true, fog: true, bloom: 1, renderScale: 1 },
  ultra: { ao: true, aoStrength: 1.2, outline: true, fog: true, bloom: 1.5, renderScale: 1 },
};

export function defaultSettings(): RenderSettings {
  return {
    mode: '3d',
    background: [0.055, 0.06, 0.075],
    accent: [1.0, 0.62, 0.18],
    sizeScale: 1,
    minPx: 0,
    shading: 'studio',
    rim: 0.4,
    ao: true,
    aoStrength: 0.6,
    aoRadius: 2,
    outline: true,
    outlineWidth: 1,
    outlineStrength: 0.55,
    fog: true,
    fogStrength: 0.55,
    bloom: 1,
    exposure: 1.0,
    tonemap: 'aces',
    edgeOpacity: 0.3,
    edgeWidthScale: 1,
    edgeCurve: 0,
    arrows: true,
    edgeGradient: false,
    dimAlpha: 0.15,
    highlightActive: false,
    hoverEdgeSoft: false,
    hoverEdgeStrength: 0.8,
    pathColor: [0.231, 0.51, 0.965],
    renderScale: 1,
    newDuration: 0.8,
    edgeSplat: true,
  };
}

export function applyStyle(
  s: RenderSettings,
  o: { nodeStyle?: NodeStyle; edgeStyle?: EdgeStyle; highlight?: HighlightOptions; quality?: QualityPreset; mode?: RenderMode },
): RenderSettings {
  const r = { ...s };
  if (o.mode) r.mode = o.mode;
  if (o.quality && o.quality !== 'auto') Object.assign(r, QUALITY_PRESETS[o.quality]);
  const n = o.nodeStyle;
  if (n) {
    if (n.shading) r.shading = n.shading;
    if (n.ao !== undefined) r.ao = n.ao;
    if (n.outline === false) r.outline = false;
    else if (n.outline) {
      r.outline = true;
      if (n.outline.width) r.outlineWidth = n.outline.width;
    }
    if (n.rim !== undefined) r.rim = n.rim;
    if (n.sizeScale !== undefined) r.sizeScale = n.sizeScale;
    if (n.minPx !== undefined) r.minPx = n.minPx;
  }
  const e = o.edgeStyle;
  if (e) {
    if (e.opacity !== undefined) r.edgeOpacity = e.opacity;
    if (e.widthPx !== undefined) r.edgeWidthScale = e.widthPx;
    if (e.curve !== undefined) r.edgeCurve = e.curve;
    if (e.arrows) r.arrows = e.arrows !== 'never';
    if (e.gradient !== undefined) r.edgeGradient = e.gradient;
  }
  if (o.highlight?.dimOthers !== undefined) r.dimAlpha = o.highlight.dimOthers;
  if (o.highlight) r.hoverEdgeSoft = o.highlight.hoverEdge === 'soft';
  if (o.highlight?.hoverEdgeStrength !== undefined) r.hoverEdgeStrength = Math.min(1, Math.max(0, o.highlight.hoverEdgeStrength));
  return r;
}

export const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));

/** Pack an sRGB color (0..1 floats or 0..255 ints) into RGBA8 little-endian u32. */
export function packColor(r: number, g: number, b: number, a = 1): number {
  const k = r > 1 || g > 1 || b > 1 ? 1 : 255;
  return (((Math.round(a * 255) & 255) << 24) | ((Math.round(b * k) & 255) << 16) | ((Math.round(g * k) & 255) << 8) | (Math.round(r * k) & 255)) >>> 0;
}

export function parseColor(css: string | number): number {
  if (typeof css === 'number') return css >>> 0;
  let s = css.trim();
  if (s.startsWith('#')) {
    s = s.slice(1);
    if (s.length === 3 || s.length === 4) s = s.split('').map((c) => c + c).join('');
    const v = parseInt(s.slice(0, 6), 16);
    const a = s.length === 8 ? parseInt(s.slice(6, 8), 16) / 255 : 1;
    return packColor((v >> 16) & 255, (v >> 8) & 255, v & 255, a);
  }
  const m = s.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const p = m[1].split(',').map((x) => parseFloat(x));
    return packColor(p[0], p[1], p[2], p[3] ?? 1);
  }
  return packColor(0.6, 0.6, 0.6);
}

/** Perceptually-uniform-ish categorical palette (Okabe-Ito + extras), RGBA8 packed. */
export const PALETTE = [
  '#4C9AFF', '#FF8B3D', '#36B37E', '#E5484D', '#A78BFA', '#F5C542', '#22C3D6', '#EC6FB0', '#8BA35A', '#9AA4B2',
].map(parseColor);
