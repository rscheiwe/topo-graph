import { PALETTE, type GraphStoreInit } from '@topo-graph/core';

/** Deterministic xorshift RNG. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

function gauss(r: () => number) {
  const u = Math.max(1e-9, r()), v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function part1by2(x: number) {
  x &= 0x3ff;
  x = (x | (x << 16)) & 0x30000ff;
  x = (x | (x << 8)) & 0x300f00f;
  x = (x | (x << 4)) & 0x30c30c3;
  x = (x | (x << 2)) & 0x9249249;
  return x;
}

const SYLLABLES = ['ka', 'ri', 'to', 'ne', 'mo', 'la', 'sen', 'vi', 'dra', 'quo', 'zel', 'phi', 'ra', 'nu', 'bel', 'cor', 'tis', 'gan', 'lu', 'ex'];
function name(r: () => number) {
  const n = 2 + Math.floor(r() * 2);
  let s = '';
  for (let i = 0; i < n; i++) s += SYLLABLES[Math.floor(r() * SYLLABLES.length)];
  return s[0].toUpperCase() + s.slice(1);
}

export interface Dataset {
  init: GraphStoreInit;
  label: string[];
  nodeCount: number;
  edgeCount: number;
}

/**
 * Clustered "galaxy" graph: Gaussian clusters, edges mostly between spatial neighbours
 * (Morton order within a cluster) plus a few long-range bridges. O(n + E).
 */
export function clusteredGraph(nodeCount: number, avgDegree = 5, dims: 2 | 3 = 3, seed = 7, sortEdges = true): Dataset {
  const r = rng(seed);
  const n = nodeCount;
  const clusters = Math.max(3, Math.round(Math.sqrt(n) / 6));
  const R = Math.cbrt(n) * (dims === 3 ? 6 : 10);
  const centers = new Float32Array(clusters * 3), sigma = new Float32Array(clusters), weight = new Float32Array(clusters);
  let wsum = 0;
  for (let c = 0; c < clusters; c++) {
    const rr = R * Math.pow(r(), dims === 3 ? 1 / 3 : 1 / 2);
    const th = r() * Math.PI * 2, ph = Math.acos(2 * r() - 1);
    centers[c * 3] = rr * Math.sin(ph) * Math.cos(th);
    centers[c * 3 + 1] = rr * Math.sin(ph) * Math.sin(th) * (dims === 3 ? 1 : 0) + (dims === 2 ? rr * Math.cos(ph) : 0);
    centers[c * 3 + 2] = dims === 3 ? rr * Math.cos(ph) : 0;
    weight[c] = Math.pow(r(), 2) + 0.15;
    wsum += weight[c];
  }
  // cluster sizes
  const start = new Uint32Array(clusters + 1);
  let acc = 0;
  for (let c = 0; c < clusters; c++) {
    start[c] = acc;
    acc += Math.round((weight[c] / wsum) * n);
  }
  start[clusters] = n;
  for (let c = 0; c < clusters; c++) if (start[c] > n) start[c] = n;
  for (let c = 0; c < clusters; c++) sigma[c] = Math.cbrt(Math.max(1, start[c + 1] - start[c])) * (dims === 3 ? 2.2 : 3.2);

  const pos = new Float32Array(n * 3);
  const color = new Uint32Array(n);
  const size = new Float32Array(n);
  const cluster = new Uint32Array(n);
  for (let c = 0; c < clusters; c++) {
    const a = start[c], b = start[c + 1];
    const m = b - a;
    if (m <= 0) continue;
    const tmp = new Float32Array(m * 3);
    const keys = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      const s = sigma[c];
      const x = gauss(r) * s, y = gauss(r) * s * 0.8, z = dims === 3 ? gauss(r) * s * 0.9 : 0;
      tmp[i * 3] = x;
      tmp[i * 3 + 1] = y;
      tmp[i * 3 + 2] = z;
      const q = (v: number) => Math.max(0, Math.min(1023, Math.floor((v / (s * 8) + 0.5) * 1024)));
      keys[i] = part1by2(q(x)) | (part1by2(q(y)) << 1) | (part1by2(q(z)) << 2);
    }
    const order = Array.from({ length: m }, (_, i) => i).sort((i, j) => keys[i] - keys[j]);
    const col = PALETTE[c % PALETTE.length];
    for (let k = 0; k < m; k++) {
      const i = order[k], o = a + k;
      pos[o * 3] = centers[c * 3] + tmp[i * 3];
      pos[o * 3 + 1] = centers[c * 3 + 1] + tmp[i * 3 + 1];
      pos[o * 3 + 2] = centers[c * 3 + 2] + tmp[i * 3 + 2];
      color[o] = col;
      cluster[o] = c;
    }
  }
  // edges
  const E = Math.round((n * avgDegree) / 2);
  const src = new Uint32Array(E), dst = new Uint32Array(E);
  const deg = new Uint32Array(n);
  for (let e = 0; e < E; e++) {
    const i = Math.floor(r() * n);
    const c = cluster[i];
    let j: number;
    if (r() < 0.985) {
      const span = Math.max(2, Math.floor(Math.pow(r(), 3) * 24));
      j = i + (r() < 0.5 ? -span : span);
      j = Math.max(start[c], Math.min(start[c + 1] - 1, j));
    } else {
      // bridge to a hub-ish node of another cluster
      const oc = Math.floor(r() * clusters);
      j = start[oc] + Math.floor(Math.pow(r(), 4) * Math.max(1, start[oc + 1] - start[oc]));
    }
    if (j === i || j >= n) j = (i + 1) % n;
    src[e] = i;
    dst[e] = j;
    deg[i]++;
    deg[j]++;
  }
  if (sortEdges) {
    // edge slots in source order: better memory locality for culling / drawing (CSR-like order)
    const keys = new Uint32Array(src);
    const idx = new Uint32Array(E);
    for (let e = 0; e < E; e++) idx[e] = e;
    const perm = Array.from(idx).sort((a, b) => keys[a] - keys[b]);
    const s2 = new Uint32Array(E), d2 = new Uint32Array(E);
    for (let k = 0; k < E; k++) {
      s2[k] = src[perm[k]];
      d2[k] = dst[perm[k]];
    }
    src.set(s2);
    dst.set(d2);
  }
  for (let i = 0; i < n; i++) size[i] = 0.55 + Math.min(4, Math.sqrt(deg[i]) * 0.28);
  const label: string[] = new Array(n);
  // give the 4000 largest nodes names; others fall back to their id
  const top = Array.from({ length: n }, (_, i) => i)
    .sort((a, b) => deg[b] - deg[a])
    .slice(0, Math.min(n, 4000));
  for (const i of top) label[i] = name(r);
  const ids = new Uint32Array(n);
  for (let i = 0; i < n; i++) ids[i] = i;
  return {
    init: {
      dims,
      nodes: { ids, position: pos, color, size, attrs: { label } },
      edges: { source: src, target: dst, bySlot: true },
      capacity: { nodes: Math.ceil(n * 1.25), edges: Math.ceil(E * 1.25) },
    },
    label,
    nodeCount: n,
    edgeCount: E,
  };
}
