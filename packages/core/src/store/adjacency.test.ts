import { describe, expect, it } from 'vitest';
import { EdgeFlag, NodeFlag } from '../types';
import { DeltaAdjacency, type AdjacencySource } from './adjacency';

/** Minimal slot store with free lists (exercises slot reuse) and a reference adjacency. */
class FakeStore implements AdjacencySource {
  nodeHighWater = 0;
  edgeHighWater = 0;
  edgeCount = 0;
  nodes = { flags: new Uint32Array(4096) };
  edges = { src: new Uint32Array(1 << 16), dst: new Uint32Array(1 << 16), flags: new Uint32Array(1 << 16) };
  freeE: number[] = [];
  freeN: number[] = [];
  adj = new DeltaAdjacency(this);

  addNode() {
    const s = this.freeN.pop() ?? this.nodeHighWater++;
    this.nodes.flags[s] = 0;
    this.adj.nodesChanged();
    return s;
  }
  addEdge(a: number, b: number) {
    const e = this.freeE.pop() ?? this.edgeHighWater++;
    this.edges.src[e] = a;
    this.edges.dst[e] = b;
    this.edges.flags[e] = 0;
    this.edgeCount++;
    this.adj.edgesAdded([e]);
    return e;
  }
  removeEdge(e: number) {
    this.edges.flags[e] |= EdgeFlag.DEAD;
    this.edgeCount--;
    this.freeE.push(e);
    this.adj.edgesRemoved(1);
  }
  removeNode(s: number) {
    for (let e = 0; e < this.edgeHighWater; e++)
      if (!(this.edges.flags[e] & EdgeFlag.DEAD) && (this.edges.src[e] === s || this.edges.dst[e] === s)) this.removeEdge(e);
    this.nodes.flags[s] |= NodeFlag.DEAD;
    this.freeN.push(s);
    this.adj.nodesChanged();
  }
  /** reference neighbours (multiset, sorted) */
  ref(s: number) {
    const out: number[] = [];
    if (this.nodes.flags[s] & NodeFlag.DEAD) return out;
    for (let e = 0; e < this.edgeHighWater; e++) {
      if (this.edges.flags[e] & EdgeFlag.DEAD) continue;
      const a = this.edges.src[e], b = this.edges.dst[e];
      if (a === s) out.push(b);
      else if (b === s) out.push(a);
    }
    return out.sort((x, y) => x - y);
  }
}

function rng(seed: number) {
  let s = seed;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

describe('DeltaAdjacency', () => {
  it('matches a reference graph under random adds/removes with slot reuse (property test)', () => {
    const st = new FakeStore();
    const r = rng(42);
    const live: number[] = [];
    for (let i = 0; i < 60; i++) live.push(st.addNode());
    for (let step = 0; step < 3000; step++) {
      const op = r();
      if (op < 0.5 && live.length > 1) {
        const a = live[Math.floor(r() * live.length)], b = live[Math.floor(r() * live.length)];
        st.addEdge(a, b);
      } else if (op < 0.8) {
        const liveEdges = [];
        for (let e = 0; e < st.edgeHighWater; e++) if (!(st.edges.flags[e] & EdgeFlag.DEAD)) liveEdges.push(e);
        if (liveEdges.length) st.removeEdge(liveEdges[Math.floor(r() * liveEdges.length)]);
      } else if (op < 0.9 && live.length > 5) {
        const k = Math.floor(r() * live.length);
        st.removeNode(live[k]);
        live.splice(k, 1);
      } else {
        live.push(st.addNode());
      }
      if (step % 50 === 0 || step > 2950) {
        for (let s = 0; s < st.nodeHighWater; s++) {
          const got: number[] = [];
          st.adj.forEachNeighbor(s, (nb) => got.push(nb));
          expect(got.sort((x, y) => x - y)).toEqual(st.ref(s));
          expect(st.adj.degree(s)).toBe(st.ref(s).length);
        }
      }
    }
    // merged CSR equals the reference too
    const c = st.adj.csr();
    for (let s = 0; s < st.nodeHighWater; s++) {
      const got = Array.from(c.neighbors.subarray(c.offsets[s], c.offsets[s + 1])).sort((x, y) => x - y);
      expect(got).toEqual(st.ref(s));
    }
    expect(st.adj.deltaSize()).toBe(0);
  });

  it('serves edits from the delta log without rebuilding until the threshold', () => {
    const st = new FakeStore();
    for (let i = 0; i < 1000; i++) st.addNode();
    for (let i = 0; i < 3000; i++) st.addEdge(i % 1000, (i * 7 + 1) % 1000);
    st.adj.degree(0); // build
    const r0 = st.adj.rebuilds;
    for (let i = 0; i < 100; i++) st.addEdge(i, i + 500);
    expect(st.adj.degree(0)).toBe(st.ref(0).length);
    expect(st.adj.rebuilds).toBe(r0); // 100 < 5% of 3100 edges ... + min 64 => still delta
    for (let i = 0; i < 200; i++) st.addEdge(i, i + 300);
    st.adj.degree(1);
    expect(st.adj.rebuilds).toBe(r0 + 1);
  });

  it('kHop walks base + delta and skips dead nodes', () => {
    const st = new FakeStore();
    const n = [0, 1, 2, 3, 4].map(() => st.addNode());
    st.addEdge(n[0], n[1]);
    st.addEdge(n[1], n[2]);
    st.adj.degree(0);
    st.addEdge(n[2], n[3]); // delta
    expect(Array.from(st.adj.kHop([n[0]], 3)).sort()).toEqual([0, 1, 2, 3]);
    st.removeNode(n[2]);
    expect(Array.from(st.adj.kHop([n[0]], 3)).sort()).toEqual([0, 1]);
  });
});
