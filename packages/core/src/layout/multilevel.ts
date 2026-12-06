import { createGraphStore } from '../store';
import { NodeFlag, type ForceParams, type GraphStore } from '../types';
import { ForceCPU } from './cpu';
import { radixSortPairs } from './morton';

/**
 * Multilevel initialization (spec T21; the sfdp / FM3 idea): coarsen by heavy-edge matching down to
 * ~targetNodes, lay out the coarsest graph, then prolong level by level (children start at their
 * parent's position + jitter) with a short CPU refinement on levels up to `refineMaxNodes`.
 * The fine levels are then refined by the main (GPU) engine with a moderate alpha.
 * Runs in chunks separated by macrotask yields so no single long task blocks the page.
 */

interface Level {
  n: number;
  src: Uint32Array;
  dst: Uint32Array;
  /** fine node -> coarse node of the next (coarser) level */
  parent?: Uint32Array;
}

const yieldTask = () => new Promise<void>((r) => setTimeout(r, 0));

export function coarsen(n: number, src: Uint32Array, dst: Uint32Array, seed = 1): { parent: Uint32Array; cn: number; src: Uint32Array; dst: Uint32Array } {
  // CSR of the (undirected) level graph
  const deg = new Uint32Array(n + 1);
  for (let e = 0; e < src.length; e++) {
    deg[src[e]]++;
    deg[dst[e]]++;
  }
  const off = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) off[i + 1] = off[i] + deg[i];
  const nbr = new Uint32Array(off[n]);
  const cur = off.slice(0, n);
  for (let e = 0; e < src.length; e++) {
    nbr[cur[src[e]]++] = dst[e];
    nbr[cur[dst[e]]++] = src[e];
  }
  // heavy-edge matching (weight = multiplicity; ties broken toward low degree to keep levels balanced)
  const match = new Int32Array(n).fill(-1);
  let s = seed >>> 0 || 1;
  const perm = new Uint32Array(n);
  for (let i = 0; i < n; i++) perm[i] = i;
  for (let i = n - 1; i > 0; i--) {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    const j = (s >>> 0) % (i + 1);
    const t = perm[i]; perm[i] = perm[j]; perm[j] = t;
  }
  for (let k = 0; k < n; k++) {
    const u = perm[k];
    if (match[u] >= 0) continue;
    let best = -1, bestScore = -Infinity;
    for (let q = off[u]; q < off[u + 1]; q++) {
      const v = nbr[q];
      if (v === u || match[v] >= 0) continue;
      const score = -(off[v + 1] - off[v]);
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    match[u] = best >= 0 ? best : u;
    if (best >= 0) match[best] = u;
  }
  const parent = new Uint32Array(n).fill(0xffffffff);
  let cn = 0;
  for (let u = 0; u < n; u++) {
    if (parent[u] !== 0xffffffff) continue;
    parent[u] = cn;
    const v = match[u];
    if (v >= 0 && v !== u) parent[v] = cn;
    cn++;
  }
  // coarse edges: map, drop self loops, dedupe via radix sort on (a * cn + b) packed into two passes
  const tmpA: number[] = [], tmpB: number[] = [];
  for (let e = 0; e < src.length; e++) {
    let a = parent[src[e]], b = parent[dst[e]];
    if (a === b) continue;
    if (a > b) [a, b] = [b, a];
    tmpA.push(a);
    tmpB.push(b);
  }
  const m = tmpA.length;
  const A = Uint32Array.from(tmpA), B = Uint32Array.from(tmpB);
  const idx = new Uint32Array(m);
  for (let i = 0; i < m; i++) idx[i] = i;
  const byB = radixSortPairs(B, idx, m);
  const keysA = new Uint32Array(m);
  for (let i = 0; i < m; i++) keysA[i] = A[byB[i]];
  const sorted = radixSortPairs(keysA, byB, m); // stable: sorted by (a, b)
  const cs: number[] = [], cd: number[] = [];
  let la = -1, lb = -1;
  for (let i = 0; i < m; i++) {
    const a = A[sorted[i]], b = B[sorted[i]];
    if (a === la && b === lb) continue;
    cs.push(a);
    cd.push(b);
    la = a;
    lb = b;
  }
  return { parent, cn, src: Uint32Array.from(cs), dst: Uint32Array.from(cd) };
}

export async function multilevelInit(
  store: GraphStore,
  params: ForceParams,
  opts: { targetNodes?: number; refineMaxNodes?: number; coarseIterations?: number; signal?: { cancelled: boolean } } = {},
): Promise<boolean> {
  const target = opts.targetNodes ?? 2000;
  const refineMax = opts.refineMaxNodes ?? 30_000;
  const dims = params.dims;
  // compact live nodes / edges
  const N = store.nodeHighWater, F = store.nodes.flags;
  const toIdx = new Int32Array(N).fill(-1);
  const live: number[] = [];
  for (let i = 0; i < N; i++) if (!(F[i] & NodeFlag.DEAD)) {
    toIdx[i] = live.length;
    live.push(i);
  }
  const n0 = live.length;
  if (n0 <= target) return false;
  const es: number[] = [], ed: number[] = [];
  for (let e = 0; e < store.edgeHighWater; e++) {
    if (store.edges.flags[e] & NodeFlag.DEAD) continue;
    const a = toIdx[store.edges.src[e]], b = toIdx[store.edges.dst[e]];
    if (a < 0 || b < 0 || a === b) continue;
    es.push(a);
    ed.push(b);
  }
  const levels: Level[] = [{ n: n0, src: Uint32Array.from(es), dst: Uint32Array.from(ed) }];
  while (levels[levels.length - 1].n > target && levels.length < 24) {
    if (opts.signal?.cancelled) return false;
    const L = levels[levels.length - 1];
    const c = coarsen(L.n, L.src, L.dst, levels.length);
    if (c.cn > L.n * 0.92) break; // matching stalled (e.g. star graphs)
    L.parent = c.parent;
    levels.push({ n: c.cn, src: c.src, dst: c.dst });
    await yieldTask();
  }
  // lay out coarsest
  let pos: Float32Array = randomBall(levels[levels.length - 1].n, Math.sqrt(levels[levels.length - 1].n) * params.linkDistance * 0.5, dims);
  pos = relax(levels[levels.length - 1], pos, params, opts.coarseIterations ?? 300);
  await yieldTask();
  for (let l = levels.length - 2; l >= 0; l--) {
    if (opts.signal?.cancelled) return false;
    const L = levels[l];
    const fine = new Float32Array(L.n * 4);
    const jitter = params.linkDistance * 0.35;
    let s = 12345 + l;
    const rnd = () => {
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
      return (s >>> 0) / 4294967296 - 0.5;
    };
    for (let i = 0; i < L.n; i++) {
      const p = L.parent![i];
      fine[i * 4] = pos[p * 4] + rnd() * jitter;
      fine[i * 4 + 1] = pos[p * 4 + 1] + rnd() * jitter;
      fine[i * 4 + 2] = dims === 3 ? pos[p * 4 + 2] + rnd() * jitter : 0;
    }
    pos = L.n <= refineMax ? relax(L, fine, { ...params, alpha: 0.3 }, 40) : fine;
    await yieldTask();
  }
  // write back
  const P = store.nodes.position;
  for (let k = 0; k < n0; k++) {
    const i = live[k];
    P[i * 4] = pos[k * 4];
    P[i * 4 + 1] = pos[k * 4 + 1];
    P[i * 4 + 2] = dims === 3 ? pos[k * 4 + 2] : 0;
  }
  store.markDirty('node', 'position', 0, N);
  return true;
}

function randomBall(n: number, r: number, dims: 2 | 3) {
  const p = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    p[i * 4] = (Math.random() - 0.5) * 2 * r;
    p[i * 4 + 1] = (Math.random() - 0.5) * 2 * r;
    p[i * 4 + 2] = dims === 3 ? (Math.random() - 0.5) * 2 * r : 0;
  }
  return p;
}

/** Run the CPU engine on a standalone level graph. */
function relax(L: Level, pos: Float32Array, params: ForceParams, iterations: number): Float32Array {
  return relaxImpl(L, pos, params, iterations) as Float32Array;
}
function relaxImpl(L: Level, pos: Float32Array, params: ForceParams, iterations: number): Float32Array {
  const ids = new Uint32Array(L.n);
  for (let i = 0; i < L.n; i++) ids[i] = i;
  const p3 = new Float32Array(L.n * 3);
  for (let i = 0; i < L.n; i++) {
    p3[i * 3] = pos[i * 4];
    p3[i * 3 + 1] = pos[i * 4 + 1];
    p3[i * 3 + 2] = pos[i * 4 + 2];
  }
  const s = createGraphStore({ dims: params.dims, nodes: { ids, position: p3 }, edges: { source: L.src, target: L.dst, bySlot: true } });
  const f = new ForceCPU(s, { ...params, type: 'force', maxNodes: Infinity });
  f.setParams({ alpha: params.alpha });
  f.start();
  for (let i = 0; i < iterations && f.hot; i++) f.tick();
  return s.nodes.position.slice(0, L.n * 4);
}
