import { describe, it, expect } from 'vitest';
import { shortestPathsTo, type PathGraph } from './paths';

/** Undirected graph from an edge list; edge slot = index. */
function graph(n: number, edges: [number, number][]): PathGraph {
  const adj: [number, number][][] = Array.from({ length: n }, () => []);
  edges.forEach(([a, b], e) => {
    adj[a].push([b, e]);
    adj[b].push([a, e]);
  });
  return { nodeHighWater: n, forEachNeighbor: (s, fn) => adj[s].forEach(([nb, e]) => fn(nb, e)) };
}

const sorted = (r: { nodes: number[]; edges: number[] }) => ({ nodes: [...r.nodes].sort(), edges: [...r.edges].sort() });

describe('shortestPathsTo', () => {
  it('keeps every shortest path, and only shortest ones', () => {
    // 0-1-3, 0-2-3 (two ties), 0-4-5-3 (longer)
    const g = graph(6, [[0, 1], [1, 3], [0, 2], [2, 3], [0, 4], [4, 5], [5, 3]]);
    expect(sorted(shortestPathsTo(g, 0, [3]))).toEqual({ nodes: [0, 1, 2, 3], edges: [0, 1, 2, 3] });
  });
  it('reaches several targets, through another target', () => {
    // 0-1-2-3 with targets 2 and 3
    const g = graph(5, [[0, 1], [1, 2], [2, 3], [3, 4]]);
    expect(sorted(shortestPathsTo(g, 0, [2, 3]))).toEqual({ nodes: [0, 1, 2, 3], edges: [0, 1, 2] });
  });
  it('is empty when no target is in reach', () => {
    const g = graph(4, [[0, 1], [2, 3]]);
    expect(shortestPathsTo(g, 0, [3])).toEqual({ nodes: [], edges: [] });
    const line = graph(4, [[0, 1], [1, 2], [2, 3]]);
    expect(shortestPathsTo(line, 0, [3], 2)).toEqual({ nodes: [], edges: [] });
    expect(shortestPathsTo(line, 0, [0])).toEqual({ nodes: [], edges: [] });
  });
});
