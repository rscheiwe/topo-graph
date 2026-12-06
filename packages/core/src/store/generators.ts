import type { GraphStoreInit } from '../types';

export interface GeneratedGraph { nodes: Float32Array; edges: Uint32Array; init: GraphStoreInit; }

function rng(seed: number): () => number { let state = seed >>> 0; return () => { state = (1664525 * state + 1013904223) >>> 0; return state / 0x100000000; }; }
function nodeIds(n: number): Uint32Array { const out = new Uint32Array(n); for (let i = 0; i < n; i++) out[i] = i; return out; }
function cubePositions(n: number, random: () => number): Float32Array { const out = new Float32Array(n * 3), side = Math.max(1, Math.sqrt(n)); for (let i = 0; i < out.length; i++) out[i] = (random() - 0.5) * side; return out; }

/** O(n + E) BA generation using the repeated-endpoint sampling list. */
export function barabasiAlbert(nodeCount: number, m = 2, seed = 1): GeneratedGraph {
  const n = Math.max(0, Math.floor(nodeCount)), links: number[] = [], endpoints: number[] = [], random = rng(seed), degree = Math.min(Math.max(1, Math.floor(m)), Math.max(0, n - 1));
  for (let i = 1; i < n; i++) { const selected = new Set<number>(); while (selected.size < Math.min(degree, i)) { const t = endpoints.length ? endpoints[Math.floor(random() * endpoints.length)] : Math.floor(random() * i); selected.add(t); } for (const t of selected) { links.push(t, i); endpoints.push(t, i); } }
  const p = cubePositions(n, random), source = new Uint32Array(links.length / 2), target = new Uint32Array(links.length / 2); for (let i = 0; i < source.length; i++) { source[i] = links[i * 2]; target[i] = links[i * 2 + 1]; }
  return { nodes: p, edges: Uint32Array.from(links), init: { nodes: { ids: nodeIds(n), position: p }, edges: { source, target, bySlot: true } } };
}

export function grid3d(width: number, height = width, depth = width): GeneratedGraph {
  const w = Math.max(0, Math.floor(width)), h = Math.max(0, Math.floor(height)), d = Math.max(0, Math.floor(depth)), n = w * h * d, source: number[] = [], target: number[] = [], p = new Float32Array(n * 3), side = Math.max(w, h, d, 1), id = (x: number, y: number, z: number) => x + y * w + z * w * h;
  let slot = 0; for (let z = 0; z < d; z++) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++, slot++) { p[slot * 3] = x - side / 2; p[slot * 3 + 1] = y - side / 2; p[slot * 3 + 2] = z - side / 2; if (x + 1 < w) { source.push(slot); target.push(id(x + 1, y, z)); } if (y + 1 < h) { source.push(slot); target.push(id(x, y + 1, z)); } if (z + 1 < d) { source.push(slot); target.push(id(x, y, z + 1)); } }
  return { nodes: p, edges: Uint32Array.from(source.flatMap((s, i) => [s, target[i]])), init: { nodes: { ids: nodeIds(n), position: p }, edges: { source: Uint32Array.from(source), target: Uint32Array.from(target), bySlot: true } } };
}

/** RGG generation with uniform-grid hashing; expected O(n + E). */
export function randomGeometric(nodeCount: number, radius = 0.1, seed = 1): GeneratedGraph {
  const n = Math.max(0, Math.floor(nodeCount)), r = Math.max(radius, Number.EPSILON), p = new Float32Array(n * 3), random = rng(seed), cells = new Map<string, number[]>(), cell = (x: number) => Math.floor(x / r), key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  for (let i = 0; i < n; i++) { p[i * 3] = random(); p[i * 3 + 1] = random(); p[i * 3 + 2] = random(); const k = key(cell(p[i * 3]), cell(p[i * 3 + 1]), cell(p[i * 3 + 2])), bucket = cells.get(k); if (bucket) bucket.push(i); else cells.set(k, [i]); }
  const source: number[] = [], target: number[] = [], r2 = r * r;
  for (let a = 0; a < n; a++) { const cx = cell(p[a * 3]), cy = cell(p[a * 3 + 1]), cz = cell(p[a * 3 + 2]); for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) { const bucket = cells.get(key(cx + dx, cy + dy, cz + dz)); if (!bucket) continue; for (const b of bucket) { if (b <= a) continue; const ux = p[a * 3] - p[b * 3], uy = p[a * 3 + 1] - p[b * 3 + 1], uz = p[a * 3 + 2] - p[b * 3 + 2]; if (ux * ux + uy * uy + uz * uz <= r2) { source.push(a); target.push(b); } } } }
  return { nodes: p, edges: Uint32Array.from(source.flatMap((s, i) => [s, target[i]])), init: { nodes: { ids: nodeIds(n), position: p }, edges: { source: Uint32Array.from(source), target: Uint32Array.from(target), bySlot: true } } };
}

/** R-MAT/Graph500 generator. */
export function rmat(scale: number, edgeCount: number, seed = 1, a = 0.57, b = 0.19, c = 0.19): GeneratedGraph {
  const s = Math.max(0, Math.floor(scale)), n = 2 ** s, m = Math.max(0, Math.floor(edgeCount)), random = rng(seed), source = new Uint32Array(m), target = new Uint32Array(m), d = 1 - a - b - c;
  for (let e = 0; e < m; e++) { let u = 0, v = 0, aa = a, bb = b, cc = c, dd = d; for (let bit = 1 << Math.max(0, s - 1); bit > 0; bit >>>= 1) { const x = random(), cut1 = aa, cut2 = aa + bb, cut3 = aa + bb + cc; if (x < cut1) { u |= 0; v |= 0; } else if (x < cut2) { v |= bit; } else if (x < cut3) { u |= bit; } else { u |= bit; v |= bit; } const sum = aa + bb + cc + dd; aa = aa / sum; bb = bb / sum; cc = cc / sum; dd = dd / sum; } source[e] = u; target[e] = v; }
  const p = cubePositions(n, random), flat = new Uint32Array(m * 2);
  for (let i = 0; i < m; i++) { flat[i * 2] = source[i]; flat[i * 2 + 1] = target[i]; }
  return { nodes: p, edges: flat, init: { nodes: { ids: nodeIds(n), position: p }, edges: { source, target, bySlot: true } } };
}

export const rgg = randomGeometric;
