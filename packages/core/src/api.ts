import { NodeFlag, type CameraState, type EdgeId, type GraphStore, type IdList, type NodeId, type RenderMode } from './types';
import type { GraphView } from './view';
import { exportSVG } from './export/svg';

export interface GraphApi {
  readonly store: GraphStore | null;
  readonly view: GraphView | null;
  addNodes(a: { ids: IdList; position?: Float32Array | number[]; color?: Uint32Array | number[]; size?: Float32Array | number[]; attrs?: Record<string, ArrayLike<unknown>> }): void;
  addEdges(a: { source: IdList; target: IdList; ids?: EdgeId[]; color?: Uint32Array | number[]; width?: Float32Array | number[]; directed?: boolean }): void;
  remove(a: { nodeIds?: IdList; edgeIds?: EdgeId[] }): void;
  connect(src: NodeId, dst: NodeId): void;
  setAttrs(column: string, ids: IdList, values: ArrayLike<unknown>, target?: 'node' | 'edge'): void;
  move(ids: IdList, positions: Float32Array | number[]): void;
  pin(ids: IdList, pinned?: boolean): void;
  relayout(opts?: { scope: 'all' | NodeId[] }): void;
  undo(): boolean;
  redo(): boolean;
  transaction<T>(fn: () => T): T;
  /** mask[slot-order of ids] => visible; pass null to clear. Nodes not listed keep their state. */
  setFilter(filter: ((id: NodeId, slot: number) => boolean) | { ids: NodeId[]; visible: boolean } | null): void;
  select(nodeIds: NodeId[], edgeIds?: EdgeId[], mode?: 'replace' | 'add' | 'toggle'): void;
  selection(): { nodes: NodeId[]; edges: EdgeId[] };
  focus(id: NodeId): void;
  setMode(mode: RenderMode): void;
  camera: {
    fit(ids?: NodeId[], duration?: number): void;
    get(): CameraState | null;
    set(s: Partial<CameraState>, duration?: number): void;
  };
  screenshot(opts?: { scale?: number }): Promise<Blob | null>;
  /** SVG of the selected subgraph (2D/3D projected), capped at 10k elements. */
  exportSVG(opts?: { selectionOnly?: boolean; maxElements?: number }): string;
  /** Internal: bind to a view (done by GraphCanvas / mount). */
  _bind(view: GraphView | null): void;
}

const f32 = (a?: Float32Array | number[]) => (a === undefined ? undefined : a instanceof Float32Array ? a : Float32Array.from(a));
const u32 = (a?: Uint32Array | number[]) => (a === undefined ? undefined : a instanceof Uint32Array ? a : Uint32Array.from(a, (x) => x >>> 0));

/** Imperative API. Every mutation goes through store.apply() (batched, undoable, evented). */
export function createGraphApi(view?: GraphView | null): GraphApi {
  let v: GraphView | null = view ?? null;
  const need = () => {
    if (!v) throw new Error('topo-graph: api is not bound to a mounted graph yet');
    return v;
  };
  const api: GraphApi = {
    get store() {
      return v?.store ?? null;
    },
    get view() {
      return v;
    },
    _bind(x) {
      v = x;
    },
    addNodes(a) {
      need().store.apply({ type: 'addNodes', ids: a.ids, position: f32(a.position), color: u32(a.color), size: f32(a.size), attrs: a.attrs });
    },
    addEdges(a) {
      need().store.apply({ type: 'addEdges', source: a.source, target: a.target, ids: a.ids, color: u32(a.color), width: f32(a.width), directed: a.directed });
    },
    remove(a) {
      need().store.apply({ type: 'remove', nodeIds: a.nodeIds, edgeIds: a.edgeIds });
    },
    connect(src, dst) {
      need().store.apply({ type: 'addEdges', source: [src], target: [dst] });
    },
    setAttrs(column, ids, values, target = 'node') {
      need().store.apply({ type: 'setAttrs', target, column, ids, values });
    },
    move(ids, positions) {
      need().store.apply({ type: 'move', ids, positions: f32(positions)! });
    },
    pin(ids, pinned = true) {
      need().store.apply({ type: 'pin', ids, pinned });
    },
    relayout(opts = { scope: 'all' }) {
      const view = need();
      if (!view.layout) return;
      if (opts.scope === 'all') view.layout.relayout('all');
      else view.layout.relayout(opts.scope.map((id) => view.store.slotOf(id)).filter((s) => s >= 0));
    },
    undo: () => need().store.history.undo(),
    redo: () => need().store.history.redo(),
    transaction: (fn) => need().store.history.transaction(fn),
    setFilter(filter) {
      const view = need();
      const s = view.store;
      const n = s.nodeHighWater;
      if (filter === null) {
        s.clearNodeFlag(NodeFlag.HIDDEN);
      } else if (typeof filter === 'function') {
        const hide: number[] = [], show: number[] = [];
        for (let i = 0; i < n; i++) {
          if (s.nodes.flags[i] & NodeFlag.DEAD) continue;
          (filter(s.idOf(i)!, i) ? show : hide).push(i);
        }
        s.setNodeFlag(show, NodeFlag.HIDDEN, false);
        s.setNodeFlag(hide, NodeFlag.HIDDEN, true);
      } else {
        const slots = filter.ids.map((id) => s.slotOf(id)).filter((x) => x >= 0);
        s.setNodeFlag(slots, NodeFlag.HIDDEN, !filter.visible);
      }
      view.invalidate();
    },
    select: (n, e = [], mode = 'replace') => need().selectIds(n, e, mode),
    selection: () => need().selection(),
    focus(id) {
      need().fit([id]);
    },
    setMode: (m) => need().setMode(m),
    camera: {
      fit(ids, duration) {
        const view = need();
        if (ids && ids.length) view.fit(ids, duration);
        else view.fitAll(duration);
      },
      get: () => v?.camera.serialize() ?? null,
      set: (s, duration = 0) => need().camera.animateTo(s, duration),
    },
    screenshot: (o) => need().screenshot(o?.scale ?? 1),
    exportSVG: (o) => exportSVG(need(), o),
  };
  return api;
}
