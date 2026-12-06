import { EdgeFlag, NodeFlag } from '../types';
import type { GraphView } from '../view';

const hex = (c: number) => {
  const r = c & 255, g = (c >>> 8) & 255, b = (c >>> 16) & 255;
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
};
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/**
 * SVG export of the selected subgraph (or the visible graph) in screen space (spec F16).
 * Capped at `maxElements` (default 10k nodes + edges); throws above it.
 */
export function exportSVG(view: GraphView, opts: { selectionOnly?: boolean; maxElements?: number; labels?: boolean } = {}): string {
  const store = view.store, cam = view.camera;
  const m = cam.matrices();
  const P = store.nodes.position, F = store.nodes.flags, S = store.nodes.size, C = store.nodes.color;
  const max = opts.maxElements ?? 10_000;
  const selOnly = opts.selectionOnly ?? view.selectedNodes.size > 0;
  const nodes: number[] = [];
  const inSel = new Set<number>();
  if (selOnly) for (const s of view.selectedNodes) {
    nodes.push(s);
    inSel.add(s);
  }
  else for (let i = 0; i < store.nodeHighWater; i++) if (!(F[i] & (NodeFlag.DEAD | NodeFlag.HIDDEN))) {
    nodes.push(i);
    inSel.add(i);
  }
  const edges: number[] = [];
  for (let e = 0; e < store.edgeHighWater; e++) {
    if (store.edges.flags[e] & (EdgeFlag.DEAD | EdgeFlag.HIDDEN)) continue;
    if (inSel.has(store.edges.src[e]) && inSel.has(store.edges.dst[e])) edges.push(e);
  }
  if (nodes.length + edges.length > max) throw new Error(`SVG export is capped at ${max} elements (${nodes.length + edges.length} requested); select a smaller subgraph.`);
  const proj = new Map<number, [number, number, number]>();
  const wpp = cam.worldPerPixel();
  for (const i of nodes) {
    const p = cam.project([P[i * 4], P[i * 4 + 1], P[i * 4 + 2]], m);
    const r = (S[i] * view.settings.sizeScale) / wpp / (m.ortho ? 1 : Math.max(p[3], 1e-6) / cam.state.distance);
    proj.set(i, [p[0], p[1], Math.max(r, 0.5)]);
  }
  const bg = view.settings.background.map((v) => Math.round(v * 255));
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${cam.width}" height="${cam.height}" viewBox="0 0 ${cam.width} ${cam.height}">`,
    `<rect width="100%" height="100%" fill="rgb(${bg.join(',')})"/>`,
    `<g stroke-linecap="round" fill="none">`,
  ];
  const op = view.settings.edgeOpacity;
  for (const e of edges) {
    const a = proj.get(store.edges.src[e])!, b = proj.get(store.edges.dst[e])!;
    const c = store.edges.color[e];
    out.push(`<line x1="${a[0].toFixed(1)}" y1="${a[1].toFixed(1)}" x2="${b[0].toFixed(1)}" y2="${b[1].toFixed(1)}" stroke="${hex(c)}" stroke-opacity="${(((c >>> 24) / 255) * op).toFixed(3)}" stroke-width="${Math.max(0.5, store.edges.width[e]).toFixed(2)}"/>`);
  }
  out.push('</g><g stroke="rgba(0,0,0,0.45)" stroke-width="1">');
  // back-to-front for 3D
  const order = [...nodes].sort((x, y) => (m.ortho ? 0 : cam.project([P[y * 4], P[y * 4 + 1], P[y * 4 + 2]], m)[3] - cam.project([P[x * 4], P[x * 4 + 1], P[x * 4 + 2]], m)[3]));
  for (const i of order) {
    const [x, y, r] = proj.get(i)!;
    out.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(2)}" fill="${hex(C[i])}"/>`);
  }
  out.push('</g>');
  if (opts.labels !== false) {
    const lab = store.attr('node', 'label');
    out.push('<g font-family="system-ui, sans-serif" font-size="11" fill="#e8ebf2" text-anchor="middle">');
    for (const i of nodes.slice(0, 2000)) {
      const t = lab?.[i] ?? store.idOf(i);
      if (t === undefined || t === null || t === '') continue;
      const [x, y, r] = proj.get(i)!;
      out.push(`<text x="${x.toFixed(1)}" y="${(y - r - 4).toFixed(1)}">${esc(String(t))}</text>`);
    }
    out.push('</g>');
  }
  out.push('</svg>');
  return out.join('\n');
}
