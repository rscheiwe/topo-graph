// ../core/src/types.ts
var NodeFlag = {
  SELECTED: 1 << 0,
  HIDDEN: 1 << 1,
  PINNED: 1 << 2,
  HIGHLIGHT: 1 << 3,
  DEAD: 1 << 4,
  HOVERED: 1 << 5,
  NEW: 1 << 6,
  DIMMED: 1 << 7,
  DRAGGING: 1 << 8,
  SNAP_TARGET: 1 << 9,
  /** On a hover path to the selection (highlight.paths). */
  PATH: 1 << 10
};
var EdgeFlag = {
  SELECTED: 1 << 0,
  HIDDEN: 1 << 1,
  DIRECTED: 1 << 2,
  HIGHLIGHT: 1 << 3,
  DEAD: 1 << 4,
  HOVERED: 1 << 5,
  NEW: 1 << 6,
  DIMMED: 1 << 7,
  /** On a hover path to the selection (highlight.paths). */
  PATH: 1 << 8
};
var HEAT_SHIFT = 24;
var HEAT_MASK = 255 << HEAT_SHIFT;
var PICK_EDGE_BIT = 2147483648;
var PICK_NONE = 4294967295;

// ../core/src/render/settings.ts
var QUALITY_PRESETS = {
  low: { ao: false, outline: false, fog: false, bloom: 0, renderScale: 0.75 },
  medium: { ao: false, outline: true, fog: true, bloom: 0, renderScale: 1 },
  high: { ao: true, outline: true, fog: true, bloom: 1, renderScale: 1 },
  ultra: { ao: true, aoStrength: 1.2, outline: true, fog: true, bloom: 1.5, renderScale: 1 }
};
function defaultSettings() {
  return {
    mode: "3d",
    background: [0.055, 0.06, 0.075],
    accent: [1, 0.62, 0.18],
    sizeScale: 1,
    minPx: 0,
    shading: "studio",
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
    exposure: 1,
    tonemap: "aces",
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
    edgeSplat: true
  };
}
function applyStyle(s, o) {
  const r = { ...s };
  if (o.mode) r.mode = o.mode;
  if (o.quality && o.quality !== "auto") Object.assign(r, QUALITY_PRESETS[o.quality]);
  const n = o.nodeStyle;
  if (n) {
    if (n.shading) r.shading = n.shading;
    if (n.ao !== void 0) r.ao = n.ao;
    if (n.outline === false) r.outline = false;
    else if (n.outline) {
      r.outline = true;
      if (n.outline.width) r.outlineWidth = n.outline.width;
    }
    if (n.rim !== void 0) r.rim = n.rim;
    if (n.sizeScale !== void 0) r.sizeScale = n.sizeScale;
    if (n.minPx !== void 0) r.minPx = n.minPx;
  }
  const e = o.edgeStyle;
  if (e) {
    if (e.opacity !== void 0) r.edgeOpacity = e.opacity;
    if (e.widthPx !== void 0) r.edgeWidthScale = e.widthPx;
    if (e.curve !== void 0) r.edgeCurve = e.curve;
    if (e.arrows) r.arrows = e.arrows !== "never";
    if (e.gradient !== void 0) r.edgeGradient = e.gradient;
  }
  if (o.highlight?.dimOthers !== void 0) r.dimAlpha = o.highlight.dimOthers;
  if (o.highlight) r.hoverEdgeSoft = o.highlight.hoverEdge === "soft";
  if (o.highlight?.hoverEdgeStrength !== void 0) r.hoverEdgeStrength = Math.min(1, Math.max(0, o.highlight.hoverEdgeStrength));
  return r;
}
var srgbToLinear = (c) => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
function packColor(r, g, b, a = 1) {
  const k = r > 1 || g > 1 || b > 1 ? 1 : 255;
  return ((Math.round(a * 255) & 255) << 24 | (Math.round(b * k) & 255) << 16 | (Math.round(g * k) & 255) << 8 | Math.round(r * k) & 255) >>> 0;
}
function parseColor(css) {
  if (typeof css === "number") return css >>> 0;
  let s = css.trim();
  if (s.startsWith("#")) {
    s = s.slice(1);
    if (s.length === 3 || s.length === 4) s = s.split("").map((c) => c + c).join("");
    const v = parseInt(s.slice(0, 6), 16);
    const a = s.length === 8 ? parseInt(s.slice(6, 8), 16) / 255 : 1;
    return packColor(v >> 16 & 255, v >> 8 & 255, v & 255, a);
  }
  const m = s.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const p = m[1].split(",").map((x) => parseFloat(x));
    return packColor(p[0], p[1], p[2], p[3] ?? 1);
  }
  return packColor(0.6, 0.6, 0.6);
}
var PALETTE = [
  "#4C9AFF",
  "#FF8B3D",
  "#36B37E",
  "#E5484D",
  "#A78BFA",
  "#F5C542",
  "#22C3D6",
  "#EC6FB0",
  "#8BA35A",
  "#9AA4B2"
].map(parseColor);

export {
  NodeFlag,
  EdgeFlag,
  HEAT_SHIFT,
  HEAT_MASK,
  PICK_EDGE_BIT,
  PICK_NONE,
  QUALITY_PRESETS,
  defaultSettings,
  applyStyle,
  srgbToLinear,
  packColor,
  parseColor,
  PALETTE
};
