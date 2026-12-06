import { describe, expect, it } from 'vitest';
import { createGraphStore } from '../store';
import { buildHierarchy, buildTopology, CELL, manyBody } from './bvh';
import { ForceCPU } from './cpu';
import { morton2, morton3, mortonOrder, mortonSort, radixSortPairs } from './morton';
import { LEAF } from './params';

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

describe('morton + radix sort', () => {
  it('morton codes interleave bits', () => {
    expect(morton2(0, 0)).toBe(0);
    expect(morton2(0.99999, 0.99999)).toBe(0xffffffff >>> 0);
    expect(morton3(0, 0, 0)).toBe(0);
    expect(morton3(0.5, 0, 0)).toBe(1 << 27);
    expect(morton3(0, 0.5, 0)).toBe(1 << 28);
  });
  it('radix sort matches Array.sort (stable)', () => {
    const r = rng(1);
    const n = 5000;
    const keys = new Uint32Array(n), vals = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      keys[i] = Math.floor(r() * 64) * 0x1000000 + Math.floor(r() * 3);
      vals[i] = i;
    }
    const sorted = radixSortPairs(keys, vals);
    const ref = Array.from(vals).sort((a, b) => keys[a] - keys[b] || a - b);
    expect(Array.from(sorted)).toEqual(ref);
  });
  it('mortonOrder skips excluded slots', () => {
    const pos = new Float32Array(4 * 4);
    for (let i = 0; i < 4; i++) pos[i * 4] = i;
    const o = mortonOrder(pos, 4, 2, (i) => i !== 2);
    expect(Array.from(o).sort()).toEqual([0, 1, 3]);
  });
});

describe('BVH hierarchy', () => {
  const r = rng(7);
  const n = 3000;
  const pos = new Float32Array(n * 4);
  const mass = new Float32Array(n).fill(1);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) pos[i * 4 + k] = (r() - 0.5) * 100;
  const sorted = mortonSort(pos, n, 3, () => true);
  const order = sorted.order;
  const topo = buildTopology(sorted.codes, n, 3);
  const h = buildHierarchy(topo, order, pos, mass);

  it('conserves mass and center of mass (root and children sum)', () => {
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < n; i++) {
      cx += pos[i * 4]; cy += pos[i * 4 + 1]; cz += pos[i * 4 + 2];
    }
    expect(h.cells[3]).toBeCloseTo(n, 3);
    expect(h.cells[0]).toBeCloseTo(cx / n, 2);
    expect(h.cells[1]).toBeCloseTo(cy / n, 2);
    expect(h.cells[2]).toBeCloseTo(cz / n, 2);
    // every internal cell's mass equals the sum of its children; leaves partition all bodies
    let leafBodies = 0;
    for (let c = 0; c < topo.count; c++) {
      const [leaf, s, e] = [topo.info[c * 4], topo.info[c * 4 + 1], topo.info[c * 4 + 2]];
      if (leaf) {
        leafBodies += e - s;
        if (topo.info[c * 4 + 3] < 10) expect(e - s).toBeLessThanOrEqual(LEAF);
      } else {
        let m = 0;
        for (let k = s; k < e; k++) m += h.cells[k * CELL + 3];
        expect(m).toBeCloseTo(h.cells[c * CELL + 3], 3);
        expect(e - s).toBeLessThanOrEqual(8);
      }
    }
    expect(leafBodies).toBe(n);
  });

  it('bounding boxes contain their bodies and nest', () => {
    for (let c = 0; c < topo.count; c++) {
      const o = c * CELL;
      const [leaf, s, e] = [topo.info[c * 4], topo.info[c * 4 + 1], topo.info[c * 4 + 2]];
      for (let k = s; k < e; k++) {
        for (let a = 0; a < 3; a++) {
          const lo = leaf ? pos[order[k] * 4 + a] : h.cells[k * CELL + 4 + a];
          const hi = leaf ? pos[order[k] * 4 + a] : h.cells[k * CELL + 7 + a];
          expect(lo).toBeGreaterThanOrEqual(h.cells[o + 4 + a]);
          expect(hi).toBeLessThanOrEqual(h.cells[o + 7 + a]);
        }
      }
    }
  });

  it('Barnes-Hut force approximates brute force (theta 0.5)', () => {
    const out = new Float64Array(3), stack = new Int32Array(512);
    const size = new Float32Array(n).fill(0);
    let errSum = 0;
    for (let t = 0; t < 50; t++) {
      const i = Math.floor(r() * n);
      manyBody(h, order, pos, mass, size, i, -30, 0.25, 1, 0, out, stack);
      let fx = 0, fy = 0, fz = 0;
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const dx = pos[j * 4] - pos[i * 4], dy = pos[j * 4 + 1] - pos[i * 4 + 1], dz = pos[j * 4 + 2] - pos[i * 4 + 2];
        const k = -30 / Math.max(dx * dx + dy * dy + dz * dz, 1);
        fx += dx * k; fy += dy * k; fz += dz * k;
      }
      const ref = Math.hypot(fx, fy, fz);
      errSum += Math.hypot(out[0] - fx, out[1] - fy, out[2] - fz) / ref;
    }
    expect(errSum / 50).toBeLessThan(0.05);
  });
});

function ring(n: number, dims: 2 | 3) {
  const r = rng(3);
  const ids = new Uint32Array(n), position = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    ids[i] = i;
    position[i * 3] = (r() - 0.5) * 10;
    position[i * 3 + 1] = (r() - 0.5) * 10;
    position[i * 3 + 2] = dims === 3 ? (r() - 0.5) * 10 : 0;
  }
  const src = new Uint32Array(n), dst = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    src[i] = i;
    dst[i] = (i + 1) % n;
  }
  return createGraphStore({ dims, nodes: { ids, position }, edges: { source: src, target: dst, bySlot: true } });
}

function edgeLengthStats(store: ReturnType<typeof createGraphStore>) {
  const P = store.nodes.position, E = store.edges;
  const ls: number[] = [];
  for (let e = 0; e < store.edgeHighWater; e++) {
    const a = E.src[e], b = E.dst[e];
    ls.push(Math.hypot(P[a * 4] - P[b * 4], P[a * 4 + 1] - P[b * 4 + 1], P[a * 4 + 2] - P[b * 4 + 2]));
  }
  const mean = ls.reduce((x, y) => x + y, 0) / ls.length;
  const sd = Math.sqrt(ls.reduce((x, y) => x + (y - mean) ** 2, 0) / ls.length);
  return { mean, cv: sd / mean };
}

describe('ForceCPU', () => {
  it('spreads a random start toward link distance without collapsing (2D)', () => {
    const s = ring(200, 2);
    const L = new ForceCPU(s, { type: 'force', dims: 2, linkDistance: 30 });
    L.start();
    for (let i = 0; i < 300; i++) L.tick();
    const st = edgeLengthStats(s);
    expect(st.mean).toBeGreaterThan(15);
    expect(st.mean).toBeLessThan(120); // repulsion stretches a 200-ring beyond linkDistance, as in d3
    // 2D layout keeps z = 0
    for (let i = 0; i < 200; i++) expect(s.nodes.position[i * 4 + 2]).toBe(0);
    // no NaNs
    expect(s.nodes.position.subarray(0, 800).every((v) => Number.isFinite(v))).toBe(true);
  });

  it('cools to sleep and stops costing work', () => {
    const s = ring(50, 3);
    const L = new ForceCPU(s, { type: 'force', dims: 3, alphaDecay: 0.05 });
    L.start();
    let it = 0;
    while (L.hot && it < 2000) {
      L.tick();
      it++;
    }
    expect(L.hot).toBe(false);
    expect(L.step(10)).toBe(0);
  });

  it('incremental heat moves only the neighbourhood (E5-style mental map)', () => {
    const s = ring(400, 2);
    const L = new ForceCPU(s, { type: 'force', dims: 2 });
    L.start();
    for (let i = 0; i < 400; i++) L.tick();
    L.setParams({ alpha: 0 });
    const before = s.nodes.position.slice(0, 400 * 4);
    // edit: heat node 0 (2 hops)
    L.heat([0], 1, 2);
    for (let i = 0; i < 60; i++) L.tick();
    const P = s.nodes.position;
    let farMax = 0;
    for (let i = 10; i < 390; i++) farMax = Math.max(farMax, Math.hypot(P[i * 4] - before[i * 4], P[i * 4 + 1] - before[i * 4 + 1]));
    expect(farMax).toBeLessThan(1e-6);
  });

  it('pinned nodes never move', () => {
    const s = ring(100, 3);
    s.apply({ type: 'pin', ids: [5], pinned: true });
    const p0 = Array.from(s.nodes.position.subarray(5 * 4, 5 * 4 + 3));
    const L = new ForceCPU(s, { type: 'force', dims: 3 });
    L.start();
    for (let i = 0; i < 50; i++) L.tick();
    expect(Array.from(s.nodes.position.subarray(5 * 4, 5 * 4 + 3))).toEqual(p0);
  });
});
