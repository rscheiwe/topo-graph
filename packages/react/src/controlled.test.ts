import { describe, expect, it } from 'vitest';
import { createGraphStore, parseColor } from '@topo-graph/core';
import { controlledCommands, type FlowEdge, type FlowNode } from './controlled';

const node = (id: string, extra: Partial<FlowNode> = {}): FlowNode => ({ id, position: { x: 0, y: 0, z: 0 }, ...extra });

function sync(nodes: FlowNode[], edges: FlowEdge[], prev?: { store: ReturnType<typeof createGraphStore>; pn: Map<string, FlowNode>; pe: Map<string, FlowEdge> }) {
  const store = prev?.store ?? createGraphStore({ dims: 3 });
  const cmds = controlledCommands(store, prev?.pn ?? new Map(), prev?.pe ?? new Map(), nodes, edges);
  if (cmds.length) store.apply(cmds);
  return { store, cmds, pn: new Map(nodes.map((n) => [n.id, n])), pe: new Map(edges.map((e) => [e.id, e])) };
}

describe('controlled mode', () => {
  it('passes edge color and width on add', () => {
    const { store } = sync([node('a'), node('b'), node('c')], [
      { id: 'ab', source: 'a', target: 'b', color: '#ff0000', width: 3 },
      { id: 'bc', source: 'b', target: 'c' },
    ]);
    expect(store.edges.color[store.edgeSlotOf('ab')]).toBe(parseColor('#ff0000'));
    expect(store.edges.width[store.edgeSlotOf('ab')]).toBe(3);
    expect(store.edges.color[store.edgeSlotOf('bc')]).toBe(0xffaa8866);
    expect(store.edges.width[store.edgeSlotOf('bc')]).toBe(1);
  });

  it('updates color, size and label of existing ids handed a new object', () => {
    const first = sync([node('a', { color: '#ff0000', size: 1, data: { label: 'A' } }), node('b')], [
      { id: 'ab', source: 'a', target: 'b', color: '#00ff00' },
    ]);
    const next = sync(
      [node('a', { color: '#0000ff', size: 4, data: { label: 'Alpha' } }), first.pn.get('b')!],
      [{ id: 'ab', source: 'a', target: 'b', color: '#123456', width: 2 }],
      first,
    );
    const s = next.store.slotOf('a');
    expect(next.store.nodes.color[s]).toBe(parseColor('#0000ff'));
    expect(next.store.nodes.size[s]).toBe(4);
    expect(next.store.edges.color[next.store.edgeSlotOf('ab')]).toBe(parseColor('#123456'));
    expect(next.store.edges.width[next.store.edgeSlotOf('ab')]).toBe(2);
    expect(next.cmds.map((c) => c.type)).not.toContain('addNodes');
    expect(next.cmds.some((c) => c.type === 'setAttrs' && c.column === 'label')).toBe(true);
  });

  it('emits nothing when the props are unchanged or equal', () => {
    const first = sync([node('a', { color: '#ff0000' })], []);
    expect(sync([...first.pn.values()], [], first).cmds).toEqual([]);
    expect(sync([node('a', { color: '#ff0000' })], [], first).cmds).toEqual([]);
  });

  it('moves a node only when its position prop changes', () => {
    const first = sync([node('a', { color: '#ff0000' })], []);
    const s = first.store.slotOf('a');
    first.store.apply({ type: 'move', ids: ['a'], positions: Float32Array.from([5, 6, 7]) }); // e.g. the layout
    const recolored = sync([node('a', { color: '#00ff00' })], [], first);
    expect(recolored.cmds.map((c) => c.type)).toEqual(['setAttrs']);
    expect(Array.from(recolored.store.nodes.position.slice(s * 4, s * 4 + 3))).toEqual([5, 6, 7]);
    const moved = sync([node('a', { color: '#00ff00', position: { x: 1, y: 2, z: 3 } })], [], recolored);
    expect(Array.from(moved.store.nodes.position.slice(s * 4, s * 4 + 3))).toEqual([1, 2, 3]);
  });
});
