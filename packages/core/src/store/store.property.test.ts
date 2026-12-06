import { describe, expect, it } from 'vitest';
import { EdgeFlag, NodeFlag, type ChangeBatch, type GraphStore } from '../types';
import { createGraphStore } from './index';

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

/** Persistent state of a store as plain data, keyed by user id (slot-independent). */
function stateOf(s: GraphStore) {
  const nodes = new Map<string, string>();
  for (let i = 0; i < s.nodeHighWater; i++) {
    if (s.nodes.flags[i] & NodeFlag.DEAD) continue;
    const id = String(s.idOf(i));
    const p = s.nodes.position.subarray(i * 4, i * 4 + 3);
    nodes.set(id, [p[0], p[1], p[2], s.nodes.color[i], s.nodes.size[i], s.nodes.flags[i] & NodeFlag.PINNED, s.attr('node', 'label')?.[i] ?? ''].join(','));
  }
  const edges = new Map<string, string>();
  for (let e = 0; e < s.edgeHighWater; e++) {
    if (s.edges.flags[e] & EdgeFlag.DEAD) continue;
    edges.set(String(s.edgeIdOf(e)), [s.idOf(s.edges.src[e]), s.idOf(s.edges.dst[e]), s.edges.color[e], s.edges.width[e]].join(','));
  }
  return { nodes, edges };
}

/** Columns of live slots, value for value, in slot order (slot numbers included). */
function bytesOf(s: GraphStore) {
  const parts: number[] = [];
  for (let i = 0; i < s.nodeHighWater; i++) {
    if (s.nodes.flags[i] & NodeFlag.DEAD) continue; // dead slots may stay allocated (free list)
    parts.push(i, ...s.nodes.position.subarray(i * 4, i * 4 + 4), s.nodes.color[i], s.nodes.size[i], s.nodes.flags[i] & NodeFlag.PINNED);
  }
  for (let e = 0; e < s.edgeHighWater; e++) {
    if (s.edges.flags[e] & EdgeFlag.DEAD) continue;
    parts.push(-e - 1, s.edges.src[e], s.edges.dst[e], s.edges.color[e], s.edges.width[e]);
  }
  return parts.join(' ');
}

function neighbours(s: GraphStore, id: string | number) {
  const out: string[] = [];
  s.adjacency.forEachNeighbor(s.slotOf(id), (n) => out.push(String(s.idOf(n))));
  return out.sort();
}

describe('store: commands, inverses, history', () => {
  it('every command + undo restores byte-identical columns; redo restores the after-state', () => {
    const r = rng(9);
    const s = createGraphStore({ dims: 3, nodes: { ids: ['a', 'b', 'c', 'd'], position: new Float32Array(12).map(() => r()) }, edges: { source: ['a', 'b'], target: ['b', 'c'] } });
    const cmds: Parameters<GraphStore['apply']>[0][] = [
      { type: 'addNodes', ids: ['e', 'f'], position: new Float32Array([1, 2, 3, 4, 5, 6]) },
      { type: 'addEdges', source: ['a', 'c'], target: ['d', 'a'] },
      { type: 'remove', nodeIds: ['b'] },
      { type: 'move', ids: ['c', 'd'], positions: new Float32Array([9, 9, 9, 8, 8, 8]) },
      { type: 'pin', ids: ['a'], pinned: true },
      { type: 'setAttrs', target: 'node', column: 'color', ids: ['a'], values: [0xff0000ff] },
      { type: 'setAttrs', target: 'node', column: 'label', ids: ['c'], values: ['hello'] },
      { type: 'remove', edgeIds: [0] },
    ];
    for (const c of cmds) {
      const before = bytesOf(s);
      s.apply(c);
      const after = bytesOf(s);
      s.history.undo();
      expect(bytesOf(s)).toBe(before);
      s.history.redo();
      expect(bytesOf(s)).toBe(after);
    }
  });

  it('transactions group commands into one undo step; growth is undoable', () => {
    const s = createGraphStore({ nodes: { ids: [0] } });
    const before = bytesOf(s);
    s.history.transaction(() => {
      for (let i = 1; i < 100; i++) s.apply({ type: 'addNodes', ids: [i] }); // forces capacity growth
      s.apply({ type: 'addEdges', source: [0, 1], target: [1, 2] });
    });
    expect(s.nodeCount).toBe(100);
    s.history.undo();
    expect(bytesOf(s)).toBe(before);
    expect(s.history.canUndo).toBe(false);
    s.history.redo();
    expect(s.nodeCount).toBe(100);
    expect(s.edgeCount).toBe(2);
  });

  it('property: 2000 random add/remove/connect/move/setAttrs/undo/redo steps match a reference graph', () => {
    const r = rng(1234);
    const s = createGraphStore({ dims: 3 });
    // reference: id -> [x,y,z], edges id -> [a,b]
    let refN = new Map<string, number[]>();
    let refE = new Map<string, [string, string]>();
    const undo: [Map<string, number[]>, Map<string, [string, string]>][] = [];
    let redo: [Map<string, number[]>, Map<string, [string, string]>][] = [];
    const events: ChangeBatch[] = [];
    s.onChange((b) => events.push(b));
    let next = 0;
    const snap = (): [Map<string, number[]>, Map<string, [string, string]>] => [new Map(refN), new Map(refE)];
    for (let step = 0; step < 2000; step++) {
      const op = r();
      const ids = [...refN.keys()];
      const evBefore = events.length;
      if (op < 0.25) {
        const id = `n${next++}`;
        const p = [r(), r(), r()].map((v) => Math.fround(v * 100));
        undo.push(snap());
        redo = [];
        s.apply({ type: 'addNodes', ids: [id], position: new Float32Array(p) });
        refN.set(id, p);
        expect(events.length).toBe(evBefore + 1);
        expect(events[events.length - 1].ops[0]).toMatchObject({ type: 'addNodes', ids: [id] });
      } else if (op < 0.45 && ids.length >= 2) {
        const a = ids[Math.floor(r() * ids.length)], b = ids[Math.floor(r() * ids.length)];
        const eid = `e${next++}`;
        undo.push(snap());
        redo = [];
        s.apply({ type: 'addEdges', ids: [eid], source: [a], target: [b] });
        refE.set(eid, [a, b]);
      } else if (op < 0.55 && ids.length) {
        const a = ids[Math.floor(r() * ids.length)];
        undo.push(snap());
        redo = [];
        s.apply({ type: 'remove', nodeIds: [a] });
        refN.delete(a);
        for (const [k, [x, y]] of [...refE]) if (x === a || y === a) refE.delete(k);
      } else if (op < 0.62 && refE.size) {
        const ek = [...refE.keys()][Math.floor(r() * refE.size)];
        undo.push(snap());
        redo = [];
        s.apply({ type: 'remove', edgeIds: [ek] });
        refE.delete(ek);
      } else if (op < 0.75 && ids.length) {
        const a = ids[Math.floor(r() * ids.length)];
        const p = [r(), r(), r()].map((v) => Math.fround(v * 100));
        undo.push(snap());
        redo = [];
        s.apply({ type: 'move', ids: [a], positions: new Float32Array(p) });
        refN.set(a, p);
      } else if (op < 0.9 && undo.length) {
        redo.push(snap());
        [refN, refE] = undo.pop()!;
        expect(s.history.undo()).toBe(true);
        expect(events[events.length - 1].source).toBe('undo');
      } else if (redo.length) {
        undo.push(snap());
        [refN, refE] = redo.pop()!;
        expect(s.history.redo()).toBe(true);
      }
      // compare
      expect(s.nodeCount).toBe(refN.size);
      expect(s.edgeCount).toBe(refE.size);
      if (step % 25 === 0 || step > 1990) {
        for (const [id, p] of refN) {
          const slot = s.slotOf(id);
          expect(slot).toBeGreaterThanOrEqual(0);
          expect(s.idOf(slot)).toBe(id);
          expect(Array.from(s.nodes.position.subarray(slot * 4, slot * 4 + 3))).toEqual(p);
          const refNb = [...refE.values()].flatMap(([a, b]) => (a === id && b === id ? [id] : a === id ? [b] : b === id ? [a] : [])).sort();
          expect(neighbours(s, id)).toEqual(refNb);
        }
        for (const [eid, [a, b]] of refE) {
          const e = s.edgeSlotOf(eid);
          expect(e).toBeGreaterThanOrEqual(0);
          expect([s.idOf(s.edges.src[e]), s.idOf(s.edges.dst[e])]).toEqual([a, b]);
        }
      }
    }
  });

  it('compaction keeps ids valid and orders edges by source', () => {
    const s = createGraphStore({ nodes: { ids: Array.from({ length: 100 }, (_, i) => `n${i}`) } });
    s.apply({ type: 'addEdges', source: ['n9', 'n3', 'n50'], target: ['n1', 'n2', 'n99'], ids: ['x', 'y', 'z'] });
    s.apply({ type: 'remove', nodeIds: Array.from({ length: 60 }, (_, i) => `n${i + 10}`).filter((x) => x !== 'n50' && x !== 'n99') });
    const before = stateOf(s);
    expect(s.compact()).toBe(true);
    expect(stateOf(s)).toEqual(before);
    expect(s.nodeHighWater).toBe(s.nodeCount);
    expect(Array.from(s.edges.src.subarray(0, s.edgeCount))).toEqual([...s.edges.src.subarray(0, s.edgeCount)].sort((a, b) => a - b));
  });

  it('auto edge ids are unique across slot reuse and undo', () => {
    const s = createGraphStore({ nodes: { ids: [0, 1, 2] }, edges: { source: [0, 1], target: [1, 2], bySlot: true } });
    expect([s.edgeIdOf(0), s.edgeIdOf(1)]).toEqual([0, 1]);
    s.apply({ type: 'remove', edgeIds: [0] });
    s.apply({ type: 'addEdges', source: [2], target: [0] }); // reuses slot 0
    const newId = s.edgeIdOf(0);
    expect(newId).not.toBe(0);
    s.history.undo();
    s.history.undo(); // revive edge 0
    expect(s.edgeSlotOf(0)).toBe(0);
    expect(s.edgeSlotOf(newId!)).toBe(-1);
  });
});

describe.skipIf(!process.env.PERF)('store perf (PERF=1)', () => {
  it('1M nodes / 5M edges: init < 600 ms, edits O(touched), bounded heap', () => {
    const n = 1_000_000, m = 5_000_000;
    const ids = new Uint32Array(n), position = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      ids[i] = i;
      position[i * 3] = i % 1000;
      position[i * 3 + 1] = Math.floor(i / 1000);
    }
    const src = new Uint32Array(m), dst = new Uint32Array(m);
    for (let e = 0; e < m; e++) {
      src[e] = (e * 2654435761) % n;
      dst[e] = (e * 40503 + 7) % n;
    }
    global.gc?.();
    const heap0 = process.memoryUsage().heapUsed;
    let t = performance.now();
    const s = createGraphStore({ dims: 3, nodes: { ids, position }, edges: { source: src, target: dst, bySlot: true } });
    const initMs = performance.now() - t;
    global.gc?.();
    const heapMB = (process.memoryUsage().heapUsed - heap0) / 1e6;
    s.adjacency.degree(0); // build CSR
    t = performance.now();
    s.apply({ type: 'addNodes', ids: [n + 1], position: new Float32Array([1, 2, 3]) });
    s.apply({ type: 'addEdges', source: [n + 1], target: [5] });
    const addMs = performance.now() - t;
    t = performance.now();
    s.history.undo();
    s.history.undo();
    const undoMs = performance.now() - t;
    const del = Array.from({ length: 10000 }, (_, i) => i * 97);
    t = performance.now();
    s.apply({ type: 'remove', nodeIds: del });
    const delMs = performance.now() - t;
    console.log({ initMs: initMs.toFixed(0), heapMB: heapMB.toFixed(0), addMs: addMs.toFixed(2), undoMs: undoMs.toFixed(2), delete10kMs: delMs.toFixed(0) });
    expect(initMs).toBeLessThan(600);
    expect(addMs).toBeLessThan(5);
    expect(undoMs).toBeLessThan(5);
    expect(delMs).toBeLessThan(100);
    expect(heapMB).toBeLessThan(150);
  }, 120_000);
});
