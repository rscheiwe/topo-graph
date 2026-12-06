import { NodeFlag, type ForceParams, type GraphStore, type LayoutEngine, type LayoutOptions } from '../types';
import { buildHierarchy, buildTopology, manyBody, type Hierarchy, type Topology } from './bvh';
import { mortonSort } from './morton';
import { DIST_MIN2, resolveParams } from './params';
import { Incremental } from './incremental';
import { multilevelInit } from './multilevel';

const SKIP = NodeFlag.DEAD;
const FIXED = NodeFlag.PINNED | NodeFlag.DRAGGING;

/**
 * CPU Barnes-Hut force layout (fallback for WebGL2 / no compute), time-sliced on the calling thread.
 * Same math as the WGSL engine; also the reference for GPU kernel tests.
 * Capped at `maxNodes` (default 100k) as in the spec; above that it refuses with a warning.
 */
export class ForceCPU implements LayoutEngine {
  params: ForceParams;
  private alpha: number;
  private active = false;
  private vel = new Float32Array(0);
  private order: Uint32Array = new Uint32Array(0);
  private orderAge = Infinity;
  private h: Hierarchy | null = null;
  private topo: Topology | null = null;
  private stack = new Int32Array(512);
  private tmp = new Float64Array(3);
  private csrVersion = -1;
  private csr: { offsets: Uint32Array; neighbors: Uint32Array } | null = null;
  readonly inc: Incremental;
  iterations = 0;
  maxNodes: number;

  constructor(
    private store: GraphStore,
    private opts: LayoutOptions & { maxNodes?: number },
  ) {
    this.params = resolveParams(opts);
    this.alpha = this.params.alpha;
    this.maxNodes = opts.maxNodes ?? 100_000;
    this.inc = new Incremental(store, opts.incremental, () => this.params);
  }

  get running() {
    return this.active;
  }
  get hot() {
    return this.active && (this.alpha > this.params.alphaMin || this.inc.maxHeat > 0.001);
  }
  get currentAlpha() {
    return this.alpha;
  }

  initializing = false;
  private mlDone = false;
  private mlSignal = { cancelled: false };

  start() {
    if (this.opts.multilevel && !this.mlDone && this.store.nodeCount > 5000 && this.store.nodeHighWater <= this.maxNodes) {
      this.mlDone = true;
      this.initializing = true;
      multilevelInit(this.store, this.params, { signal: this.mlSignal }).then((ok) => {
        this.initializing = false;
        if (this.mlSignal.cancelled) return;
        if (ok) {
          this.alpha = 0.35;
          this.orderAge = Infinity;
          this.vel.fill(0);
        }
        this.active = true;
      });
      return;
    }
    if (this.store.nodeHighWater > this.maxNodes) {
      console.warn(`[topo-graph] CPU layout is capped at ${this.maxNodes} nodes (graph has ${this.store.nodeHighWater}); use WebGPU or precomputed positions.`);
      return;
    }
    this.active = true;
  }
  stop() {
    this.active = false;
  }

  heat(slots: ArrayLike<number>, value: number, hops = 2) {
    this.inc.heat(slots, value, hops);
    if (value > 0 && !this.active && this.store.nodeHighWater <= this.maxNodes) this.active = true;
  }

  relayout(scope: 'all' | ArrayLike<number>) {
    if (scope === 'all') {
      this.alpha = Math.max(this.params.alpha, 1);
      this.orderAge = Infinity;
      this.start();
    } else this.heat(scope, 1, 1);
  }

  setParams(p: Partial<ForceParams>) {
    this.params = { ...this.params, ...p };
    if (p.alpha !== undefined) this.alpha = p.alpha;
  }

  step(budgetMs: number): number {
    if (!this.active || !this.hot) return 0;
    const t0 = performance.now();
    let it = 0;
    do {
      this.tick();
      it++;
    } while (performance.now() - t0 < budgetMs * 0.8 && it < 16 && this.hot);
    return it;
  }

  /** One simulation iteration. */
  tick() {
    const s = this.store, p = this.params;
    const n = s.nodeHighWater;
    if (this.vel.length < s.nodeCapacity * 3) {
      const v = new Float32Array(s.nodeCapacity * 3);
      v.set(this.vel.subarray(0, Math.min(this.vel.length, v.length)));
      this.vel = v;
    }
    this.inc.ensure();
    const P = s.nodes.position, F = s.nodes.flags, M = s.nodes.mass, S = s.nodes.size;
    // refresh Morton order every 8 iterations or after topology/size changes
    if (this.orderAge++ > 8 || this.order.length > n) {
      const sorted = mortonSort(P, n, p.dims, (i) => !(F[i] & SKIP));
      this.order = sorted.order;
      this.topo = buildTopology(sorted.codes, sorted.order.length, p.dims);
      this.orderAge = 0;
    }
    const order = this.order, m = order.length;
    if (m === 0) return;
    this.h = buildHierarchy(this.topo!, order, P, M, this.h?.cells);
    if (this.csrVersion !== s.adjacency.version) {
      const c = s.adjacency.csr();
      this.csr = { offsets: c.offsets, neighbors: c.neighbors };
      this.csrVersion = s.adjacency.version;
    }
    const csr = this.csr!;
    const heat = this.inc.heatValues;
    const theta2 = p.theta * p.theta;
    const V = this.vel;
    const out = this.tmp;
    const deg = (i: number) => (i + 1 < csr.offsets.length ? csr.offsets[i + 1] - csr.offsets[i] : 0);
    for (let q = 0; q < m; q++) {
      const i = order[q];
      if (F[i] & FIXED) continue;
      const a = Math.max(heat[i], this.alpha);
      if (a < 1e-4) continue;
      // many-body + collision
      manyBody(this.h, order, P, M, S, i, p.charge * a, theta2, DIST_MIN2, p.collide * Math.min(1, a * 10), out, this.stack);
      let vx = out[0], vy = out[1], vz = out[2];
      // links (node-centric d3 semantics: strength 1/min(deg), bias by the other endpoint's degree)
      const di = deg(i);
      for (let k = csr.offsets[i], e = csr.offsets[i + 1] ?? k; k < e; k++) {
        const j = csr.neighbors[k];
        if (j === i) continue;
        const dj = deg(j);
        const dx = P[j * 4] - P[i * 4], dy = P[j * 4 + 1] - P[i * 4 + 1], dz = P[j * 4 + 2] - P[i * 4 + 2];
        const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
        const f = (((l - p.linkDistance) / l) * a * p.linkStrength) / Math.max(1, Math.min(di, dj));
        const bias = dj / (di + dj);
        vx += dx * f * bias;
        vy += dy * f * bias;
        vz += dz * f * bias;
      }
      // gravity toward origin
      vx -= P[i * 4] * p.gravity * a;
      vy -= P[i * 4 + 1] * p.gravity * a;
      vz -= P[i * 4 + 2] * p.gravity * a;
      V[i * 3] += vx;
      V[i * 3 + 1] += vy;
      V[i * 3 + 2] += vz;
    }
    // integrate
    const decay = 1 - p.velocityDecay;
    const vmax = p.linkDistance * 2;
    let lo = Infinity, hi = -1;
    for (let q = 0; q < m; q++) {
      const i = order[q];
      if (F[i] & FIXED) {
        V[i * 3] = V[i * 3 + 1] = V[i * 3 + 2] = 0;
        continue;
      }
      let vx = V[i * 3] * decay, vy = V[i * 3 + 1] * decay, vz = p.dims === 3 ? V[i * 3 + 2] * decay : 0;
      const sp = Math.hypot(vx, vy, vz);
      if (sp > vmax) {
        vx *= vmax / sp;
        vy *= vmax / sp;
        vz *= vmax / sp;
      }
      V[i * 3] = vx;
      V[i * 3 + 1] = vy;
      V[i * 3 + 2] = vz;
      if (vx === 0 && vy === 0 && vz === 0) continue;
      P[i * 4] += vx;
      P[i * 4 + 1] += vy;
      if (p.dims === 3) P[i * 4 + 2] += vz;
      else P[i * 4 + 2] = 0;
      if (i < lo) lo = i;
      if (i > hi) hi = i;
    }
    if (hi >= lo) s.markDirty('node', 'position', lo, hi + 1);
    this.alpha += (p.alphaTarget - this.alpha) * p.alphaDecay;
    if (this.alpha < p.alphaMin && p.alphaTarget < p.alphaMin) this.alpha = 0;
    this.inc.cool(p.alphaDecay);
    this.iterations++;
  }

  dispose() {
    this.active = false;
    this.mlSignal.cancelled = true;
    this.inc.dispose();
  }
}
