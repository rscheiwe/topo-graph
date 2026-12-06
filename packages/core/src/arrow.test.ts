import { describe, expect, it } from 'vitest';
import { graphStoreFromArrow } from './arrow';

const table = (cols: Record<string, ArrayLike<unknown>>) => ({
  numRows: Object.values(cols)[0].length,
  getChild: (n: string) => (cols[n] ? { toArray: () => cols[n] } : null),
});

describe('graphStoreFromArrow', () => {
  it('builds from node + edge tables', () => {
    const s = graphStoreFromArrow(
      { nodes: table({ id: Uint32Array.from([10, 20, 30]), x: Float32Array.from([1, 2, 3]), y: Float32Array.from([4, 5, 6]), name: ['a', 'b', 'c'] }), edges: table({ src: Uint32Array.from([10, 20]), dst: Uint32Array.from([20, 30]) }) },
      { source: 'src', target: 'dst', label: 'name' },
    );
    expect(s.nodeCount).toBe(3);
    expect(s.edgeCount).toBe(2);
    const k = s.slotOf(20);
    expect(Array.from(s.nodes.position.subarray(k * 4, k * 4 + 2))).toEqual([2, 5]);
    expect(s.attr('node', 'label')?.[k]).toBe('b');
  });
  it('infers nodes from an edge table', () => {
    const s = graphStoreFromArrow(table({ source: ['a', 'b', 'c'], target: ['b', 'c', 'a'] }));
    expect(s.nodeCount).toBe(3);
    expect(s.edgeCount).toBe(3);
    expect(s.adjacency.degree(s.slotOf('a'))).toBe(2);
  });
});
