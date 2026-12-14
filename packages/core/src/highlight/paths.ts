/**
 * Shortest paths from one node to a set of targets, for the hover-path highlight.
 *
 * Breadth-first from `from` (unweighted, undirected), up to `maxHops`. Every shortest path to every
 * reached target is kept, so ties all show; a path may pass through other targets. Returns the
 * nodes and edges on those paths (`from` and the reached targets included), or empty when no target
 * is within reach.
 */
export interface PathGraph {
  readonly nodeHighWater: number;
  forEachNeighbor(slot: number, fn: (neighborSlot: number, edgeSlot: number) => void): void;
}

export function shortestPathsTo(
  g: PathGraph,
  from: number,
  targets: Iterable<number>,
  maxHops = 6,
): { nodes: number[]; edges: number[] } {
  const n = g.nodeHighWater;
  const want = new Set<number>();
  for (const t of targets) if (t !== from && t >= 0 && t < n) want.add(t);
  if (from < 0 || from >= n || !want.size) return { nodes: [], edges: [] };

  const dist = new Int32Array(n).fill(-1);
  dist[from] = 0;
  let frontier = [from];
  const reached: number[] = [];
  let left = want.size;
  for (let h = 1; h <= maxHops && frontier.length && left > 0; h++) {
    const next: number[] = [];
    for (const x of frontier) {
      g.forEachNeighbor(x, (nb) => {
        if (dist[nb] !== -1) return;
        dist[nb] = h;
        next.push(nb);
        if (want.has(nb)) {
          reached.push(nb);
          left--;
        }
      });
    }
    frontier = next;
  }
  if (!reached.length) return { nodes: [], edges: [] };

  // Walk back from each reached target along every neighbour one step closer to `from`.
  const onPath = new Uint8Array(n);
  const edges = new Set<number>();
  const nodes: number[] = [];
  const stack: number[] = [];
  for (const t of reached) {
    if (!onPath[t]) {
      onPath[t] = 1;
      nodes.push(t);
      stack.push(t);
    }
  }
  while (stack.length) {
    const x = stack.pop()!;
    const d = dist[x];
    if (d <= 0) continue;
    g.forEachNeighbor(x, (nb, e) => {
      if (dist[nb] !== d - 1) return;
      edges.add(e);
      if (!onPath[nb]) {
        onPath[nb] = 1;
        nodes.push(nb);
        stack.push(nb);
      }
    });
  }
  return { nodes, edges: [...edges] };
}
