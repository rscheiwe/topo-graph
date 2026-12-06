import { describe, expect, it } from 'vitest';
import { EdgeFlag, NodeFlag } from '../types';
import { createGraphStore } from './index';

describe('graph store scale invariants', () => {
  it('reuses dead slots and marks new rows', () => {
    const store = createGraphStore({ nodes: { ids: ['a', 'b'] } });
    const old = store.slotOf('a');
    store.apply({ type: 'remove', nodeIds: ['a'] });
    store.apply({ type: 'addNodes', ids: ['c'] });
    expect(store.slotOf('c')).toBe(old);
    expect(store.nodes.flags[old] & NodeFlag.NEW).toBeTruthy();
  });

  it('keeps adjacency undirected and tracks edge NEW', () => {
    const store = createGraphStore({ nodes: { ids: [1, 2] } });
    store.apply({ type: 'addEdges', source: [1], target: [2], directed: true });
    expect(store.adjacency.degree(store.slotOf(1))).toBe(1);
    expect(store.adjacency.degree(store.slotOf(2))).toBe(1);
    expect(store.edges.flags[0] & EdgeFlag.NEW).toBeTruthy();
    expect(store.edges.flags[0] & EdgeFlag.DIRECTED).toBeTruthy();
  });

  it('coalesces dirty writes into one range', () => {
    const store = createGraphStore({ nodes: { ids: [1, 2, 3] } });
    store.setNodeFlag([0, 1, 2], NodeFlag.PINNED, true);
    expect(store.takeDirty().nodes.flags).toEqual([{ start: 0, end: 3 }]);
  });
});
