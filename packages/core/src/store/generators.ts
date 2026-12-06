import type { GraphStoreInit } from '../types';

export interface GeneratedGraph { nodes: Float32Array; edges: Uint32Array; init: GraphStoreInit; }

/** Barabási–Albert graph with m edges per newly added node. */
export function barabasiAlbert(nodeCount: number, m = 2, seed = 1): GeneratedGraph {
  const n = Math.max(0, Math.floor(nodeCount)), links: number[] = [], degree: number[] = Array(n).fill(0); let state = seed >>> 0;
  const random = (): number => { state = (1664525 * state + 1013904223) >>> 0; return state / 0x100000000; };
  for (let i = 1; i < n; i++) { const targets = new Set<number>(); const total = degree.slice(0, i).reduce((a, b) => a + b, 0) || i; while (targets.size < Math.min(m, i)) { let r = random() * total, t = 0; for (; t < i - 1 && r > degree[t]; t++) r -= degree[t]; targets.add(t); } for (const t of targets) { links.push(t, i); degree[t]++; degree[i]++; } }
  const init: GraphStoreInit = { nodes: { ids: Array.from({ length: n }, (_, i) => i) }, edges: { source: Uint32Array.from(links.filter((_, i) => i % 2 === 0)), target: Uint32Array.from(links.filter((_, i) => i % 2 === 1)), bySlot: true } }; return { nodes: Float32Array.from({ length: n * 3 }, () => random() - 0.5), edges: Uint32Array.from(links), init };
}

export function grid3d(width: number, height = width, depth = width): GeneratedGraph {
  const n = Math.max(0, width * height * depth), source: number[] = [], target: number[] = [], id = (x: number, y: number, z: number) => x + y * width + z * width * height;
  for (let z = 0; z < depth; z++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const a = id(x, y, z); if (x + 1 < width) { source.push(a); target.push(id(x + 1, y, z)); } if (y + 1 < height) { source.push(a); target.push(id(x, y + 1, z)); } if (z + 1 < depth) { source.push(a); target.push(id(x, y, z + 1)); } }
  return { nodes: new Float32Array(n * 3), edges: Uint32Array.from(source.flatMap((s, i) => [s, target[i]])), init: { nodes: { ids: Array.from({ length: n }, (_, i) => i) }, edges: { source: Uint32Array.from(source), target: Uint32Array.from(target), bySlot: true } } };
}

export function randomGeometric(nodeCount: number, radius = 0.1, seed = 1): GeneratedGraph {
  const n = Math.max(0, Math.floor(nodeCount)), p = new Float32Array(n * 3), source: number[] = [], target: number[] = []; let state = seed >>> 0; const rnd = () => { state = (1664525 * state + 1013904223) >>> 0; return state / 0x100000000; };
  for (let i = 0; i < p.length; i++) p[i] = rnd(); const r2 = radius * radius;
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) { const dx = p[a * 3] - p[b * 3], dy = p[a * 3 + 1] - p[b * 3 + 1], dz = p[a * 3 + 2] - p[b * 3 + 2]; if (dx * dx + dy * dy + dz * dz <= r2) { source.push(a); target.push(b); } }
  return { nodes: p, edges: Uint32Array.from(source.flatMap((s, i) => [s, target[i]])), init: { nodes: { ids: Array.from({ length: n }, (_, i) => i), position: p }, edges: { source: Uint32Array.from(source), target: Uint32Array.from(target), bySlot: true } } };
}

export const rgg = randomGeometric;
