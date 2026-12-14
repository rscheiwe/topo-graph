import type { CameraMatrices } from '../camera/camera';
import type { RenderSettings } from '../render/settings';
import { NodeFlag, type LabelOptions } from '../types';
import type { GraphView } from '../view';
import { CollisionGrid } from './collision';

interface Placed {
  slot: number;
  text: string;
  alpha: number;
  target: number;
  x: number;
  y: number;
  w: number;
  h: number;
  important: boolean;
}

const IMPORTANT = NodeFlag.SELECTED | NodeFlag.HOVERED | NodeFlag.PINNED | NodeFlag.NEW | NodeFlag.SNAP_TARGET | NodeFlag.DRAGGING;

/**
 * Browser-rasterized labels (spec F6 / T26-T27) drawn on a 2D overlay canvas:
 * full Unicode shaping and page fonts. Candidates = top-K by priority + important nodes.
 * Greedy priority placement on a uniform grid (Mapbox-style), reruns at most every 100 ms
 * or when the camera stops; labels fade in/out over 150 ms.
 */
export class LabelLayer {
  private opts: Required<Omit<LabelOptions, 'column' | 'priority'>> & Pick<LabelOptions, 'column' | 'priority'>;
  private placed = new Map<number, Placed>();
  private order: Uint32Array = new Uint32Array(0);
  private orderVersion = -1;
  private lastCollide = 0;
  private lastCamKey = '';
  private widthCache = new Map<string, number>();
  private lastT = performance.now();
  animating = false;
  private w = 1;
  private h = 1;
  private dpr = 1;

  constructor(
    private view: GraphView,
    o: LabelOptions,
  ) {
    this.opts = {
      maxVisible: 2000,
      font: '500 12px system-ui, -apple-system, Segoe UI, Roboto, sans-serif',
      sizePx: 12,
      color: 'rgba(235,238,245,0.95)',
      halo: 'rgba(10,12,16,0.85)',
      importantColor: '#ffd9a8',
      ...o,
    };
  }

  setOptions(o: LabelOptions) {
    this.opts = { ...this.opts, ...o };
    this.orderVersion = -1;
    this.lastCollide = 0;
  }

  resize(w: number, h: number, dpr: number) {
    this.w = w;
    this.h = h;
    this.dpr = dpr;
  }

  private text(slot: number): string {
    const col = this.opts.column ? this.view.store.attr('node', this.opts.column) : undefined;
    const v = col ? col[slot] : undefined;
    if (v !== undefined && v !== null && v !== '') return String(v);
    if (this.opts.column) return '';
    const id = this.view.store.idOf(slot);
    return id === undefined ? '' : String(id);
  }

  private orderTime = 0;

  /**
   * Priority candidates (descending), rebuilt lazily: at most every 2 s after store changes, in O(n)
   * (sample a threshold for the top K, sort only the survivors) so edits at 1M never cause a long task.
   */
  private ensureOrder() {
    const store = this.view.store;
    const now = performance.now();
    if (this.order.length && (this.orderVersion === store.version || now - this.orderTime < 2000)) return;
    this.orderVersion = store.version;
    this.orderTime = now;
    const n = store.nodeHighWater;
    const K = Math.min(n, Math.max(4000, this.opts.maxVisible * 4));
    const pr = this.opts.priority ?? 'size';
    const custom = pr !== 'size' && pr !== 'degree' ? store.attr('node', pr) : undefined;
    const F = store.nodes.flags, S = store.nodes.size;
    const key = (i: number) => (pr === 'degree' ? store.adjacency.degree(i) : custom ? Number(custom[i]) || 0 : S[i]);
    // threshold from a sample
    let threshold = -Infinity;
    if (n > K * 2) {
      const sample: number[] = [];
      const step = Math.max(1, Math.floor(n / 4096));
      for (let i = 0; i < n; i += step) if (!(F[i] & NodeFlag.DEAD)) sample.push(key(i));
      sample.sort((x, y) => y - x);
      threshold = sample[Math.min(sample.length - 1, Math.floor((K * 1.5 * sample.length) / n))] ?? -Infinity;
    }
    const cand: number[] = [];
    const keys: number[] = [];
    for (let i = 0; i < n; i++) {
      if (F[i] & NodeFlag.DEAD) continue;
      const k = key(i);
      if (k < threshold) continue;
      cand.push(i);
      keys.push(k);
    }
    const idx = cand.map((_, j) => j).sort((x, y) => keys[y] - keys[x] || cand[x] - cand[y]);
    this.order = Uint32Array.from(idx.slice(0, K), (j) => cand[j]);
  }

  private measure(ctx: CanvasRenderingContext2D, t: string) {
    let w = this.widthCache.get(t);
    if (w === undefined) {
      w = ctx.measureText(t).width;
      if (this.widthCache.size > 20000) this.widthCache.clear();
      this.widthCache.set(t, w);
    }
    return w;
  }

  render(m: CameraMatrices, _s: RenderSettings) {
    const ctx = this.view.overlay?.ctx;
    if (!ctx) return;
    const t = performance.now();
    const dt = t - this.lastT;
    this.lastT = t;
    const cam = this.view.camera;
    const camKey = JSON.stringify(cam.state) + this.view.store.version;
    const camStopped = camKey === this.lastCamKey;
    this.lastCamKey = camKey;
    ctx.font = this.opts.font;
    const maxVisible = Math.floor(this.opts.maxVisible * this.view.governor.labelScale);
    if (maxVisible > 0 && (t - this.lastCollide > 100 || (camStopped && t - this.lastCollide > 30))) {
      this.lastCollide = t;
      this.collide(ctx, m, maxVisible);
    }
    // animate + draw
    const P = this.view.store.nodes.position;
    const S = this.view.store.nodes.size;
    const F = this.view.store.nodes.flags;
    const scale = this.view.settings.sizeScale;
    const k = Math.min(1, dt / 150);
    this.animating = false;
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (const [slot, p] of this.placed) {
      if (slot >= this.view.store.nodeHighWater || F[slot] & NodeFlag.DEAD) {
        this.placed.delete(slot);
        continue;
      }
      p.alpha += Math.sign(p.target - p.alpha) * Math.min(Math.abs(p.target - p.alpha), k);
      if (p.alpha !== p.target) this.animating = true;
      if (p.alpha <= 0 && p.target === 0) {
        this.placed.delete(slot);
        continue;
      }
      const pr = cam.project([P[slot * 4], P[slot * 4 + 1], P[slot * 4 + 2]], m);
      if (pr[3] <= 0) continue;
      const rpx = (S[slot] * scale) / cam.worldPerPixel() / (m.ortho ? 1 : Math.max(pr[3], 1e-6) / cam.state.distance);
      p.x = pr[0] - p.w / 2;
      p.y = pr[1] - rpx - p.h / 2 - 4;
      const important = (F[slot] & IMPORTANT) !== 0;
      const dimmed = this.view.settings.highlightActive && !(F[slot] & (IMPORTANT | NodeFlag.HIGHLIGHT | NodeFlag.PATH));
      ctx.globalAlpha = p.alpha * (dimmed ? 0.25 : 1);
      ctx.font = important ? this.opts.font.replace(/^\d+ /, '600 ') : this.opts.font;
      ctx.lineWidth = 3;
      ctx.strokeStyle = this.opts.halo;
      ctx.strokeText(p.text, p.x, p.y + p.h / 2);
      ctx.fillStyle = important ? this.opts.importantColor : this.opts.color;
      ctx.fillText(p.text, p.x, p.y + p.h / 2);
    }
    ctx.globalAlpha = 1;
  }

  private collide(ctx: CanvasRenderingContext2D, m: CameraMatrices, maxVisible: number) {
    this.ensureOrder();
    const store = this.view.store;
    const cam = this.view.camera;
    const P = store.nodes.position, S = store.nodes.size, F = store.nodes.flags;
    const grid = new CollisionGrid(this.w, this.h, 64);
    const h = this.opts.sizePx + 4;
    const scale = this.view.settings.sizeScale;
    const wpp = cam.worldPerPixel();
    const next = new Set<number>();
    const tryPlace = (slot: number, important: boolean, minRadiusPx: number, force = false) => {
      if (next.has(slot)) return;
      if (F[slot] & (NodeFlag.DEAD | NodeFlag.HIDDEN)) return;
      const pr = cam.project([P[slot * 4], P[slot * 4 + 1], P[slot * 4 + 2]], m);
      if (pr[3] <= 0 || pr[2] > 1 || pr[0] < -50 || pr[1] < -20 || pr[0] > this.w + 50 || pr[1] > this.h + 20) return;
      const rpx = (S[slot] * scale) / wpp / (m.ortho ? 1 : Math.max(pr[3], 1e-6) / cam.state.distance);
      if (!important && rpx < minRadiusPx) return;
      const text = this.text(slot);
      if (!text) return;
      const w = this.measure(ctx, text) + 6;
      const x = pr[0] - w / 2, y = pr[1] - rpx - h / 2 - 4;
      if (!grid.insert(x, y, w, h) && !force) return;
      next.add(slot);
      const ex = this.placed.get(slot);
      if (ex) {
        ex.target = 1;
        ex.w = w;
        ex.h = h;
        ex.text = text;
        ex.important = important;
      } else this.placed.set(slot, { slot, text, alpha: 0, target: 1, x, y, w, h, important });
    };
    // important first: hovered, selected (cap), pinned/new
    const v = this.view;
    if (v.hovered.kind === 'node') tryPlace(v.hovered.slot, true, 0, true);
    let c = 0;
    for (const s of v.selectedNodes) {
      if (c++ > 500) break;
      tryPlace(s, true, 0);
    }
    // bulk by priority
    const minR = 2.5;
    for (let i = 0; i < this.order.length && next.size < maxVisible; i++) tryPlace(this.order[i], (F[this.order[i]] & IMPORTANT) !== 0, minR);
    for (const [slot, p] of this.placed) if (!next.has(slot)) p.target = 0;
  }

  /** For screenshots: draw current labels into another 2D context at a scale. */
  drawInto(ctx: CanvasRenderingContext2D, scale: number) {
    ctx.save();
    ctx.scale(scale, scale);
    ctx.font = this.opts.font;
    ctx.textBaseline = 'middle';
    for (const p of this.placed.values()) {
      if (p.alpha <= 0) continue;
      ctx.globalAlpha = p.alpha;
      ctx.lineWidth = 3;
      ctx.strokeStyle = this.opts.halo;
      ctx.strokeText(p.text, p.x, p.y + p.h / 2);
      ctx.fillStyle = this.opts.color;
      ctx.fillText(p.text, p.x, p.y + p.h / 2);
    }
    ctx.restore();
  }

  dispose() {
    this.placed.clear();
  }
}
