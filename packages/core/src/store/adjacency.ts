import { EdgeFlag, NodeFlag, type Adjacency, type CSR } from '../types';

/** What the adjacency needs to read from the store (columns may be reallocated: read through getters). */
export interface AdjacencySource {
  readonly nodeHighWater: number;
  readonly edgeHighWater: number;
  readonly edgeCount: number;
  readonly nodes: { flags: Uint32Array };
  readonly edges: { src: Uint32Array; dst: Uint32Array; flags: Uint32Array };
}

/**
 * Undirected adjacency = base CSR + delta log (spec "Adjacency under edits").
 *
 * - The base CSR (offsets / neighbors / edge slots, both directions) is built in O(N + E).
 * - Added edges go to per-node delta lists. Removed edges need no tombstones: every entry is
 *   validated against the live edge columns (edge not DEAD and its endpoints still match), which
 *   also makes reused edge slots safe.
 * - When the delta exceeds `rebuildFraction` of the edge count the CSR is rebuilt lazily on the next
 *   query.
 *
 * The store calls: edgesAdded(slots), edgesRemoved(count), nodesChanged(), invalidate().
 */
export class DeltaAdjacency implements Adjacency {
  version = 0;
  rebuildFraction = 0.05;
  private base: CSR = { offsets: new Uint32Array(1), neighbors: new Uint32Array(0), edges: new Uint32Array(0) };
  private baseValid = false;
  private delta = new Map<number, number[]>();
  /** edge slots (re)added since the base build: base entries for them are stale */
  private deltaEdges = new Set<number>();
  private deltaAdds = 0;
  private deltaRemoves = 0;
  rebuilds = 0;

  constructor(private s: AdjacencySource) {}

  /* --------------------------------------------------------- store hooks */

  edgesAdded(slots: ArrayLike<number>) {
    if (!this.baseValid) {
      this.version++;
      return;
    }
    const E = this.s.edges;
    for (let i = 0; i < slots.length; i++) {
      const e = slots[i];
      if (this.deltaEdges.has(e)) {
        // slot reused twice since the base build: drop the stale delta entries for it
        for (const [node, l] of this.delta) {
          const k = l.indexOf(e);
          if (k >= 0) l.splice(k, 1);
          if (!l.length) this.delta.delete(node);
        }
      }
      this.deltaEdges.add(e);
      const a = E.src[e], b = E.dst[e];
      this.push(a, e);
      if (b !== a) this.push(b, e);
    }
    this.deltaAdds += slots.length;
    this.version++;
  }

  edgesRemoved(count: number) {
    this.deltaRemoves += count;
    this.version++;
  }

  /** Node flags changed (deaths/revivals): entries are validated on read, just bump the version. */
  nodesChanged() {
    this.version++;
  }

  /** Slots were remapped (compaction, bulk restore): rebuild from scratch on next query. */
  invalidate() {
    this.baseValid = false;
    this.delta.clear();
    this.deltaEdges.clear();
    this.deltaAdds = this.deltaRemoves = 0;
    this.version++;
  }

  private push(node: number, e: number) {
    let l = this.delta.get(node);
    if (!l) this.delta.set(node, (l = []));
    l.push(e);
  }

  /* ---------------------------------------------------------------- build */

  private ensure() {
    const over = this.deltaAdds + this.deltaRemoves > Math.max(64, this.s.edgeCount * this.rebuildFraction);
    // nodes beyond the base CSR are served from the delta log alone
    if (this.baseValid && !over) return;
    this.build();
  }

  private build() {
    const n = this.s.nodeHighWater, m = this.s.edgeHighWater;
    const NF = this.s.nodes.flags, E = this.s.edges;
    const deg = new Uint32Array(n + 1);
    const DEADN = NodeFlag.DEAD;
    for (let e = 0; e < m; e++) {
      if (E.flags[e] & EdgeFlag.DEAD) continue;
      const a = E.src[e], b = E.dst[e];
      if (a >= n || b >= n || NF[a] & DEADN || NF[b] & DEADN) continue;
      deg[a]++;
      if (b !== a) deg[b]++;
    }
    const offsets = new Uint32Array(n + 1);
    for (let i = 0; i < n; i++) offsets[i + 1] = offsets[i] + deg[i];
    const neighbors = new Uint32Array(offsets[n]);
    const edges = new Uint32Array(offsets[n]);
    const cur = offsets.slice(0, n);
    for (let e = 0; e < m; e++) {
      if (E.flags[e] & EdgeFlag.DEAD) continue;
      const a = E.src[e], b = E.dst[e];
      if (a >= n || b >= n || NF[a] & DEADN || NF[b] & DEADN) continue;
      let p = cur[a]++;
      neighbors[p] = b;
      edges[p] = e;
      if (b !== a) {
        p = cur[b]++;
        neighbors[p] = a;
        edges[p] = e;
      }
    }
    this.base = { offsets, neighbors, edges };
    this.baseValid = true;
    this.delta.clear();
    this.deltaEdges.clear();
    this.deltaAdds = this.deltaRemoves = 0;
    this.rebuilds++;
  }

  /** Is (slot -> nb via edge e) still a live adjacency? */
  private valid(slot: number, nb: number, e: number) {
    const E = this.s.edges, NF = this.s.nodes.flags;
    if (e >= this.s.edgeHighWater || E.flags[e] & EdgeFlag.DEAD) return false;
    const a = E.src[e], b = E.dst[e];
    if (!((a === slot && b === nb) || (b === slot && a === nb))) return false;
    return !(NF[nb] & NodeFlag.DEAD) && !(NF[slot] & NodeFlag.DEAD);
  }

  /* -------------------------------------------------------------- queries */

  forEachNeighbor(slot: number, fn: (neighborSlot: number, edgeSlot: number) => void) {
    this.ensure();
    if (slot < 0 || slot >= this.s.nodeHighWater) return;
    const B = this.base;
    if (slot + 1 < B.offsets.length) {
      for (let k = B.offsets[slot], end = B.offsets[slot + 1]; k < end; k++) {
        const nb = B.neighbors[k], e = B.edges[k];
        if (!this.deltaEdges.has(e) && this.valid(slot, nb, e)) fn(nb, e);
      }
    }
    const d = this.delta.get(slot);
    if (d) {
      const E = this.s.edges;
      for (const e of d) {
        const nb = E.src[e] === slot ? E.dst[e] : E.src[e];
        if (this.valid(slot, nb, e)) fn(nb, e);
      }
    }
  }

  degree(slot: number) {
    let c = 0;
    this.forEachNeighbor(slot, () => c++);
    return c;
  }

  kHop(seeds: ArrayLike<number>, k: number): Uint32Array {
    const n = this.s.nodeHighWater, NF = this.s.nodes.flags;
    const seen = new Uint8Array(n);
    let frontier: number[] = [];
    const out: number[] = [];
    for (let i = 0; i < seeds.length; i++) {
      const x = seeds[i];
      if (x < 0 || x >= n || seen[x] || NF[x] & NodeFlag.DEAD) continue;
      seen[x] = 1;
      frontier.push(x);
      out.push(x);
    }
    for (let h = 0; h < k && frontier.length; h++) {
      const next: number[] = [];
      for (const x of frontier) {
        this.forEachNeighbor(x, (nb) => {
          if (seen[nb]) return;
          seen[nb] = 1;
          next.push(nb);
          out.push(nb);
        });
      }
      frontier = next;
    }
    return Uint32Array.from(out);
  }

  baseCSR(): CSR {
    if (!this.baseValid) this.build();
    return this.base;
  }

  csr(): CSR {
    if (!this.baseValid || this.deltaAdds + this.deltaRemoves > 0 || this.base.offsets.length - 1 < this.s.nodeHighWater) this.build();
    return this.base;
  }

  deltaSize() {
    return this.deltaAdds + this.deltaRemoves;
  }
}
