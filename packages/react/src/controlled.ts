import { useEffect, useRef, useState } from 'react';
import { createGraphStore, parseColor, type Command, type GraphStore, type NodeId, type EdgeId } from '@topo-graph/core';

/** React Flow-shaped objects for small graphs (< ~10k nodes). */
export interface FlowNode<D = unknown> {
  id: string;
  position: { x: number; y: number; z?: number };
  data?: D & { label?: string };
  color?: string;
  size?: number;
  selected?: boolean;
}
export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  color?: string;
  width?: number;
  directed?: boolean;
}

export type NodeChange =
  | { type: 'add'; item: FlowNode }
  | { type: 'remove'; id: string }
  | { type: 'position'; id: string; position: { x: number; y: number; z?: number } }
  | { type: 'select'; id: string; selected: boolean };
export type EdgeChange = { type: 'add'; item: FlowEdge } | { type: 'remove'; id: string };
export interface Connection {
  source: string;
  target: string;
}

export interface ControlledProps {
  nodes?: FlowNode[];
  edges?: FlowEdge[];
  onNodesChange?: (changes: NodeChange[]) => void;
  onEdgesChange?: (changes: EdgeChange[]) => void;
  onConnect?: (c: Connection) => void;
}

export function applyNodeChanges(changes: NodeChange[], nodes: FlowNode[]): FlowNode[] {
  let out = nodes;
  const byId = new Map(nodes.map((n, i) => [n.id, i]));
  for (const c of changes) {
    if (c.type === 'add') {
      if (!byId.has(c.item.id)) {
        out = out === nodes ? [...nodes] : out;
        byId.set(c.item.id, out.length);
        out.push(c.item);
      }
    } else if (c.type === 'remove') {
      out = out.filter((n) => n.id !== c.id);
      byId.clear();
      out.forEach((n, i) => byId.set(n.id, i));
    } else {
      const i = byId.get(c.id);
      if (i === undefined) continue;
      out = out === nodes ? [...nodes] : out;
      out[i] = c.type === 'position' ? { ...out[i], position: c.position } : { ...out[i], selected: c.selected };
    }
  }
  return out;
}

export function applyEdgeChanges(changes: EdgeChange[], edges: FlowEdge[]): FlowEdge[] {
  let out = edges;
  for (const c of changes) {
    if (c.type === 'add') out = out.some((e) => e.id === c.item.id) ? out : [...out, c.item];
    else out = out.filter((e) => e.id !== c.id);
  }
  return out;
}

let edgeSeq = 0;
export function addEdge(c: Connection | FlowEdge, edges: FlowEdge[]): FlowEdge[] {
  const id = 'id' in c && c.id ? c.id : `e-${c.source}-${c.target}-${edgeSeq++}`;
  if (edges.some((e) => e.source === c.source && e.target === c.target)) return edges;
  return [...edges, { ...c, id }];
}

// the store's default for edges added without a color (packed ABGR)
const DEFAULT_EDGE_COLOR = 0xffaa8866;

const pos3 = (n: FlowNode) => [n.position.x, n.position.y, n.position.z ?? 0] as const;

/**
 * The store commands that bring `store` from the previous props (`pn`, `pe`) to `nodes`/`edges`:
 * adds, removes, moves, and style changes (color, size, label; edge color, width) on ids whose
 * object was replaced. Exported for tests.
 */
export function controlledCommands(
  store: GraphStore,
  pn: Map<string, FlowNode>,
  pe: Map<string, FlowEdge>,
  nodes: FlowNode[],
  edges: FlowEdge[],
): Command[] {
  const nextN = new Map(nodes.map((n) => [n.id, n]));
  const nextE = new Map(edges.map((e) => [e.id, e]));
  const addN = nodes.filter((n) => !pn.has(n.id) && store.slotOf(n.id) < 0);
  const remN = [...pn.keys()].filter((id) => !nextN.has(id) && store.slotOf(id) >= 0);
  // A move is a change of the position prop (React Flow semantics). A new object with the same
  // position (a recolor) leaves the node where the layout or the user put it.
  const moved = nodes.filter((n) => {
    const o = pn.get(n.id);
    if (!o || o === n) return false;
    const [ox, oy, oz] = pos3(o), [nx, ny, nz] = pos3(n);
    if (ox === nx && oy === ny && oz === nz) return false;
    const s = store.slotOf(n.id);
    if (s < 0) return false;
    const P = store.nodes.position;
    const [x, y, z] = pos3(n);
    return P[s * 4] !== x || P[s * 4 + 1] !== y || P[s * 4 + 2] !== z;
  });
  // existing ids handed a new object: push changed style columns (theme switches, recolors)
  const nodeAttr = (col: 'color' | 'size' | 'label') => {
    const ids: string[] = [], values: unknown[] = [];
    for (const n of nodes) {
      const o = pn.get(n.id);
      if (!o || o === n || store.slotOf(n.id) < 0) continue;
      const a = col === 'label' ? o.data?.label : o[col], b = col === 'label' ? n.data?.label : n[col];
      if (a === b) continue;
      ids.push(n.id);
      values.push(col === 'color' ? parseColor(n.color ?? '#4C9AFF') : col === 'size' ? (n.size ?? 1) : (n.data?.label ?? n.id));
    }
    return ids.length ? [{ type: 'setAttrs' as const, target: 'node' as const, column: col, ids, values }] : [];
  };
  const edgeAttr = (col: 'color' | 'width') => {
    const ids: string[] = [], values: number[] = [];
    for (const e of edges) {
      const o = pe.get(e.id);
      if (!o || o === e || o[col] === e[col] || e[col] === undefined || store.edgeSlotOf(e.id) < 0) continue;
      ids.push(e.id);
      values.push(col === 'color' ? parseColor(e.color!) : e.width!);
    }
    return ids.length ? [{ type: 'setAttrs' as const, target: 'edge' as const, column: col, ids, values }] : [];
  };
  const addE = edges.filter((e) => !pe.has(e.id) && store.edgeSlotOf(e.id) < 0);
  const remE = [...pe.keys()].filter((id) => !nextE.has(id) && store.edgeSlotOf(id) >= 0);
  const cmds: Command[] = [];
  if (remE.length || remN.length) cmds.push({ type: 'remove', nodeIds: remN, edgeIds: remE });
  if (addN.length)
    cmds.push({
      type: 'addNodes',
      ids: addN.map((n) => n.id),
      position: Float32Array.from(addN.flatMap((n) => pos3(n))),
      color: Uint32Array.from(addN.map((n) => parseColor(n.color ?? '#4C9AFF'))),
      size: Float32Array.from(addN.map((n) => n.size ?? 1)),
      attrs: { label: addN.map((n) => n.data?.label ?? n.id) },
    });
  if (moved.length) cmds.push({ type: 'move', ids: moved.map((n) => n.id), positions: Float32Array.from(moved.flatMap((n) => pos3(n))) });
  if (addE.length)
    cmds.push({
      type: 'addEdges',
      ids: addE.map((e) => e.id),
      source: addE.map((e) => e.source),
      target: addE.map((e) => e.target),
      directed: addE.some((e) => e.directed),
      ...(addE.some((e) => e.color !== undefined) && {
        color: Uint32Array.from(addE.map((e) => (e.color !== undefined ? parseColor(e.color) : DEFAULT_EDGE_COLOR))),
      }),
      ...(addE.some((e) => e.width !== undefined) && { width: Float32Array.from(addE.map((e) => e.width ?? 1)) }),
    });
  cmds.push(...nodeAttr('color'), ...nodeAttr('size'), ...nodeAttr('label'), ...edgeAttr('color'), ...edgeAttr('width'));
  return cmds;
}

/**
 * Controlled mode: diffs `nodes`/`edges` props into an internal store (by id and by reference),
 * and maps user edits on the canvas back to onNodesChange / onEdgesChange / onConnect.
 */
export function useControlledStore(p: ControlledProps): GraphStore | undefined {
  const controlled = p.nodes !== undefined;
  const [store] = useState(() => (controlled ? createGraphStore({ dims: 3 }) : undefined));
  const prev = useRef<{ nodes: Map<string, FlowNode>; edges: Map<string, FlowEdge> }>({ nodes: new Map(), edges: new Map() });
  const cb = useRef(p);
  cb.current = p;
  const applying = useRef(false);

  if (controlled && p.nodes!.length > 10_000 && typeof console !== 'undefined') {
    console.warn('[topo-graph] controlled mode with > 10k nodes copies arrays on every edit; use createGraphStore + useGraphChanges instead.');
  }

  // props -> store diff
  useEffect(() => {
    if (!store || !p.nodes) return;
    const nodes = p.nodes, edges = p.edges ?? [];
    const pn = prev.current.nodes, pe = prev.current.edges;
    const nextN = new Map(nodes.map((n) => [n.id, n]));
    const nextE = new Map(edges.map((e) => [e.id, e]));
    applying.current = true;
    try {
      const cmds = controlledCommands(store, pn, pe, nodes, edges);
      if (cmds.length) {
        store.apply(cmds);
        // prop-driven changes are not user edits: keep them out of undo history
        if (pn.size === 0) store.history.clear();
      }
    } finally {
      applying.current = false;
    }
    prev.current = { nodes: nextN, edges: nextE };
  }, [store, p.nodes, p.edges]);

  // store -> change callbacks (user edits)
  useEffect(() => {
    if (!store) return;
    return store.onChange((batch) => {
      if (applying.current) return;
      const nc: NodeChange[] = [], ec: EdgeChange[] = [];
      const P = store.nodes.position;
      for (const op of batch.ops) {
        if (op.type === 'addNodes')
          for (const id of op.ids) {
            const s = store.slotOf(id);
            nc.push({ type: 'add', item: { id: String(id), position: { x: P[s * 4], y: P[s * 4 + 1], z: P[s * 4 + 2] } } });
          }
        else if (op.type === 'move')
          for (const id of op.ids) {
            const s = store.slotOf(id);
            nc.push({ type: 'position', id: String(id), position: { x: P[s * 4], y: P[s * 4 + 1], z: P[s * 4 + 2] } });
          }
        else if (op.type === 'remove') {
          for (const id of op.nodeIds) nc.push({ type: 'remove', id: String(id) });
          for (const id of op.edgeIds) ec.push({ type: 'remove', id: String(id) });
        } else if (op.type === 'addEdges')
          for (const id of op.ids) {
            const e = store.edgeSlotOf(id);
            const source = String(store.idOf(store.edges.src[e])), target = String(store.idOf(store.edges.dst[e]));
            if (cb.current.onConnect) cb.current.onConnect({ source, target });
            else ec.push({ type: 'add', item: { id: String(id), source, target } });
          }
      }
      // keep prev maps in sync so the parent's echo doesn't re-apply
      for (const c of nc) {
        if (c.type === 'add') prev.current.nodes.set(c.item.id, c.item);
        if (c.type === 'remove') prev.current.nodes.delete(c.id);
      }
      for (const c of ec) {
        if (c.type === 'add') prev.current.edges.set(c.item.id, c.item);
        if (c.type === 'remove') prev.current.edges.delete(c.id);
      }
      if (nc.length) cb.current.onNodesChange?.(nc);
      if (ec.length) cb.current.onEdgesChange?.(ec);
    });
  }, [store]);

  return store;
}

export type { NodeId, EdgeId };
