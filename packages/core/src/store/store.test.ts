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

  it('undoes moves at nonzero slots byte-for-byte and cascades node deletes', () => {
    const store = createGraphStore({ nodes: { ids: [1, 2, 3], position: new Float32Array([0, 0, 0, 1, 2, 3, 4, 5, 6]) }, edges: { source: [1, 2], target: [2, 3] } });
    store.apply({ type: 'move', ids: [2], positions: new Float32Array([9, 9, 9]) });
    expect(store.history.undo()).toBe(true);
    expect(Array.from(store.nodes.position.subarray(4, 8))).toEqual([1, 2, 3, 0]);
    store.apply({ type: 'remove', nodeIds: [2] });
    expect(store.edgeCount).toBe(0);
    expect(store.history.undo()).toBe(true);
    expect(store.edgeCount).toBe(2);
  });

  it('orders bulk edges by source while preserving edge identity', () => {
    const store = createGraphStore({
      nodes: { ids: new Uint32Array([0, 1, 2, 3]) },
      edges: {
        source: new Uint32Array([3, 1, 2]),
        target: new Uint32Array([0, 3, 0]),
        ids: ['e3', 'e1', 'e2'],
        bySlot: true,
      },
    });
    expect(Array.from(store.edges.src.subarray(0, 3))).toEqual([1, 2, 3]);
    expect(store.edges.dst[store.edgeSlotOf('e3')]).toBe(0);
    expect(store.edges.dst[store.edgeSlotOf('e1')]).toBe(3);
    expect(store.edges.dst[store.edgeSlotOf('e2')]).toBe(0);
  });
});
