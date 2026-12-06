import { NodeFlag, type ChangeBatch, type ForceParams, type GraphStore, type NodeId } from '../types';

/**
 * Incremental rebalancing (spec "Incremental rebalancing after edits", T29):
 * - per-node heat in [0,1]; an edit heats touched nodes, spread over the graph with decay 0.5/hop
 * - each node moves with alpha_i = max(heat_i, globalAlpha); heat cools by alphaDecay per iteration
 * - new nodes without explicit positions are placed at the mean of their placed neighbours + jitter
 *   (radius ~ 0.3 x median edge length), or near the origin when they have none yet
 */
export class Incremental {
  heatValues = new Float32Array(0);
  maxHeat = 0;
  /** slot range whose heat changed since the last takeDirty() (for GPU upload) */
  private dLo = Infinity;
  private dHi = -1;
  private unplaced = new Set<number>();
  private off: () => void;
  readonly hops: number;

  constructor(
    private store: GraphStore,
    opts: { hops?: number; alpha?: number } | undefined,
    private params: () => ForceParams,
  ) {
    this.hops = opts?.hops ?? 2;
    this.off = store.onChange((b) => this.onChange(b));
  }

  ensure() {
    const cap = this.store.nodeCapacity;
    if (this.heatValues.length >= cap) return;
    const h = new Float32Array(cap);
    h.set(this.heatValues.subarray(0, Math.min(this.heatValues.length, cap)));
    this.heatValues = h;
  }

  /** Set heat on slots and spread it `hops` levels with decay 0.5/hop (max-combine). */
  heat(slots: ArrayLike<number>, value: number, hops = this.hops) {
    this.ensure();
    const s = this.store, H = this.heatValues, F = s.nodes.flags;
    let frontier: number[] = [];
    for (let i = 0; i < slots.length; i++) {
      const x = slots[i];
      if (x < 0 || x >= s.nodeHighWater || F[x] & NodeFlag.DEAD) continue;
      if (value === 0) H[x] = 0;
      else if (H[x] < value) H[x] = value;
      frontier.push(x);
      this.mark(x);
    }
    if (value <= 0) return;
    let v = value;
    const seen = new Set(frontier);
    for (let h = 0; h < hops && frontier.length; h++) {
      v *= 0.5;
      const next: number[] = [];
      for (const x of frontier) {
        s.adjacency.forEachNeighbor(x, (n) => {
          if (seen.has(n) || F[n] & NodeFlag.DEAD) return;
          seen.add(n);
          if (H[n] < v) H[n] = v;
          this.mark(n);
          next.push(n);
        });
      }
      frontier = next;
    }
    this.maxHeat = Math.max(this.maxHeat, value);
  }

  private mark(i: number) {
    if (i < this.dLo) this.dLo = i;
    if (i > this.dHi) this.dHi = i;
  }

  takeDirty(): { start: number; end: number } | null {
    if (this.dHi < this.dLo) return null;
    const r = { start: this.dLo, end: this.dHi + 1 };
    this.dLo = Infinity;
    this.dHi = -1;
    return r;
  }

  /** CPU-side cooling bookkeeping (GPU engines cool on the GPU and only track maxHeat here). */
  cool(decay: number, cpu = true) {
    if (this.maxHeat <= 0) return;
    const k = 1 - decay;
    this.maxHeat *= k;
    if (cpu) {
      const H = this.heatValues, n = Math.min(H.length, this.store.nodeHighWater);
      for (let i = 0; i < n; i++) if (H[i] > 0) H[i] = H[i] * k < 1e-4 ? 0 : H[i] * k;
    }
    if (this.maxHeat < 1e-4) this.maxHeat = 0;
  }

  private onChange(b: ChangeBatch) {
    if (b.source !== 'apply') return;
    const s = this.store;
    for (const op of b.ops) {
      if (op.type === 'addNodes') {
        const unplaced = (op as { unplaced?: NodeId[] }).unplaced;
        if (unplaced) for (const id of unplaced) {
          const slot = s.slotOf(id);
          if (slot >= 0) this.unplaced.add(slot);
        }
      }
    }
    // place unplaced nodes once they have placed neighbours (edges may arrive in the same batch)
    if (this.unplaced.size) this.placePending();
  }

  placePending() {
    const s = this.store, P = s.nodes.position;
    const median = this.medianEdgeLength();
    const r = Math.max(1e-3, median * 0.3);
    const done: number[] = [];
    let lo = Infinity, hi = -1;
    for (const slot of this.unplaced) {
      if (s.nodes.flags[slot] & NodeFlag.DEAD) {
        done.push(slot);
        continue;
      }
      let cx = 0, cy = 0, cz = 0, c = 0;
      s.adjacency.forEachNeighbor(slot, (n) => {
        if (this.unplaced.has(n)) return;
        cx += P[n * 4];
        cy += P[n * 4 + 1];
        cz += P[n * 4 + 2];
        c++;
      });
      if (!c) continue;
      const dims = this.params().dims;
      const th = Math.random() * Math.PI * 2, ph = Math.acos(2 * Math.random() - 1);
      P[slot * 4] = cx / c + r * Math.sin(ph) * Math.cos(th);
      P[slot * 4 + 1] = cy / c + r * Math.sin(ph) * Math.sin(th);
      P[slot * 4 + 2] = dims === 3 ? cz / c + r * Math.cos(ph) : 0;
      lo = Math.min(lo, slot);
      hi = Math.max(hi, slot);
      done.push(slot);
    }
    for (const d of done) this.unplaced.delete(d);
    if (hi >= lo) s.markDirty('node', 'position', lo, hi + 1);
    if (done.length) this.heat(done, 1, this.hops);
  }

  private medianEdgeLength() {
    const s = this.store, P = s.nodes.position, E = s.edges;
    const n = s.edgeHighWater;
    if (!n) return this.params().linkDistance;
    const step = Math.max(1, Math.floor(n / 512));
    const ls: number[] = [];
    for (let e = 0; e < n; e += step) {
      const a = E.src[e], b = E.dst[e];
      ls.push(Math.hypot(P[a * 4] - P[b * 4], P[a * 4 + 1] - P[b * 4 + 1], P[a * 4 + 2] - P[b * 4 + 2]));
    }
    ls.sort((x, y) => x - y);
    return ls[ls.length >> 1] || this.params().linkDistance;
  }

  dispose() {
    this.off();
  }
}
