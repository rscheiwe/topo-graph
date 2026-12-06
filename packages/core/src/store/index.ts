import {
  EdgeFlag,
  NodeFlag,
  type ChangeBatch,
  type ChangeOp,
  type Command,
  type DirtyRange,
  type DirtySet,
  type EdgeColumnName,
  type EdgeColumns,
  type EdgeId,
  type GraphStore,
  type GraphStoreInit,
  type History,
  type IdList,
  type NodeColumnName,
  type NodeColumns,
  type NodeId,
} from '../types';
import { DeltaAdjacency } from './adjacency';
import { IdIndex } from './ids';

/*
 * Dynamic graph store (spec "Tech spec: dynamic data store and memory", T03-T05).
 *
 * - Struct-of-arrays columns indexed by uint32 slots; capacity doubles; dead slots go to free lists.
 * - User ids <-> slots via IdIndex (identity fast path: 0..n-1 numeric ids and auto edge ids are free).
 * - Every mutation is a command; history stores row images (before/after) of only the touched slots,
 *   so apply / undo / redo cost O(touched), with step and byte caps.
 * - Adjacency is a base CSR + delta log (DeltaAdjacency).
 */

/** Flag bits restored by undo/redo; interaction bits (selected, hovered, new, ...) are left as they are. */
const NODE_PERSIST = NodeFlag.DEAD | NodeFlag.PINNED | NodeFlag.HIDDEN;
const EDGE_PERSIST = EdgeFlag.DEAD | EdgeFlag.DIRECTED | EdgeFlag.HIDDEN;
const NO_SLOT = -1;

type Ids = readonly (NodeId | EdgeId)[] | Uint32Array | Int32Array | Float64Array;
const len = (a: Ids | undefined) => (a ? a.length : 0);

/* --------------------------------------------------------------- row images */

interface NodeRows {
  kind: 'n';
  slots: Uint32Array;
  ids: (NodeId | undefined)[];
  position: Float32Array; // 4 per row
  color: Uint32Array;
  size: Float32Array;
  flags: Uint32Array;
  mass: Float32Array;
  attrs: Map<string, unknown[]>;
}

interface EdgeRows {
  kind: 'e';
  slots: Uint32Array;
  ids: (EdgeId | undefined)[];
  src: Uint32Array;
  dst: Uint32Array;
  color: Uint32Array;
  width: Float32Array;
  curvature: Float32Array;
  flags: Uint32Array;
  attrs: Map<string, unknown[]>;
}

type Rows = NodeRows | EdgeRows;

const rowBytes = (r: Rows) => r.slots.length * (r.kind === 'n' ? 56 : 40) + 64;

interface Step {
  /** pairs in application order */
  before: Rows[];
  after: Rows[];
  bytes: number;
}

/* -------------------------------------------------------------------- store */

class Store implements GraphStore {
  readonly dims: 2 | 3;
  nodes: NodeColumns;
  edges: EdgeColumns;
  nodeCapacity: number;
  edgeCapacity: number;
  nodeHighWater = 0;
  edgeHighWater = 0;
  nodeCount = 0;
  edgeCount = 0;
  version = 0;
  readonly adjacency: DeltaAdjacency;
  readonly history: Hist;

  private nodeIds: IdIndex;
  private edgeIds: IdIndex;
  private freeNodes: number[] = [];
  private freeEdges: number[] = [];
  private nextAutoEdgeId = 0;
  private nodeAttrs = new Map<string, unknown[] | ArrayLike<unknown>>();
  private edgeAttrs = new Map<string, unknown[] | ArrayLike<unknown>>();
  private listeners = new Set<(b: ChangeBatch) => void>();
  private dirty: DirtySet = emptyDirty();
  private defaults: { nodeColor: number; nodeSize: number; edgeColor: number; edgeWidth: number };
  /** set while a command batch is recording */
  private rec: { before: Rows[]; after: (() => Rows)[] } | null = null;

  constructor(init: GraphStoreInit) {
    this.dims = init.dims ?? 3;
    this.defaults = { nodeColor: 0xffffcc66, nodeSize: 1, edgeColor: 0xffaa8866, edgeWidth: 1, ...init.defaults };
    const n0 = len(init.nodes?.ids);
    const e0 = init.edges?.source.length ?? 0;
    this.nodeCapacity = Math.max(16, init.capacity?.nodes ?? 0, Math.ceil(n0 * 1.25));
    this.edgeCapacity = Math.max(16, init.capacity?.edges ?? 0, Math.ceil(e0 * 1.25));
    this.nodes = makeNodeColumns(this.nodeCapacity);
    this.edges = makeEdgeColumns(this.edgeCapacity);
    this.nodeIds = new IdIndex(this.nodeCapacity, (s) => !(this.nodes.flags[s] & NodeFlag.DEAD), () => this.nodeHighWater);
    this.edgeIds = new IdIndex(this.edgeCapacity, (s) => !(this.edges.flags[s] & EdgeFlag.DEAD), () => this.edgeHighWater);
    this.adjacency = new DeltaAdjacency(this);
    this.history = new Hist(this, init.history?.maxSteps ?? 200, init.history?.maxBytes ?? 256 * 1024 * 1024);
    if (init.nodes) this.bulkNodes(init.nodes);
    if (init.edges) this.bulkEdges(init.edges);
  }

  /* ----------------------------------------------------------- bulk init */

  private bulkNodes(n: NonNullable<GraphStoreInit['nodes']>) {
    const ids = n.ids;
    const m = ids.length;
    const N = this.nodes;
    let identity = true;
    for (let i = 0; i < m; i++) {
      if (ids[i] !== i) {
        identity = false;
        break;
      }
    }
    this.nodeHighWater = m;
    if (!identity) {
      for (let i = 0; i < m; i++) {
        const id = ids[i] as NodeId;
        if (this.nodeIds.has(id)) throw new Error(`topo-graph: duplicate node id ${String(id)}`);
        this.nodeIds.set(id, i);
      }
    }
    if (n.position) {
      const P = n.position;
      for (let i = 0; i < m; i++) {
        N.position[i * 4] = P[i * 3];
        N.position[i * 4 + 1] = P[i * 3 + 1];
        N.position[i * 4 + 2] = this.dims === 3 ? P[i * 3 + 2] : 0;
      }
    } else {
      this.scatter(0, m);
    }
    const color = toU32Colors(n.color);
    if (color) N.color.set(color.subarray(0, m));
    else N.color.fill(this.defaults.nodeColor, 0, m);
    if (n.size) N.size.set(n.size.subarray(0, m));
    else N.size.fill(this.defaults.nodeSize, 0, m);
    N.mass.fill(1, 0, m);
    N.flags.fill(0, 0, m);
    for (const [k, v] of Object.entries(n.attrs ?? {})) this.nodeAttrs.set(k, v);
    this.nodeCount = m;
    this.markDirty('node', 'position', 0, m);
    this.markDirty('node', 'color', 0, m);
    this.markDirty('node', 'size', 0, m);
    this.markDirty('node', 'flags', 0, m);
  }

  private bulkEdges(e: NonNullable<GraphStoreInit['edges']>) {
    const m = e.source.length;
    const src = new Uint32Array(m), dst = new Uint32Array(m);
    let k = 0;
    const keep = new Uint32Array(m); // input index of each kept edge
    for (let i = 0; i < m; i++) {
      const a = e.bySlot ? Number(e.source[i]) : this.slotOf(e.source[i] as NodeId);
      const b = e.bySlot ? Number(e.target[i]) : this.slotOf(e.target[i] as NodeId);
      if (a < 0 || b < 0 || a >= this.nodeHighWater || b >= this.nodeHighWater) continue;
      src[k] = a;
      dst[k] = b;
      keep[k] = i;
      k++;
    }
    // source-slot order (stable counting sort, O(N + E)) for GPU memory locality
    let order: Uint32Array;
    if (e.preserveOrder) {
      order = new Uint32Array(k);
      for (let i = 0; i < k; i++) order[i] = i;
    } else {
      const count = new Uint32Array(this.nodeHighWater + 1);
      for (let i = 0; i < k; i++) count[src[i] + 1]++;
      for (let i = 0; i < this.nodeHighWater; i++) count[i + 1] += count[i];
      order = new Uint32Array(k);
      for (let i = 0; i < k; i++) order[count[src[i]]++] = i;
    }
    const E = this.edges;
    const color = toU32Colors(e.color);
    const dirFlag = e.directed ? EdgeFlag.DIRECTED : 0;
    for (let j = 0; j < k; j++) {
      const i = order[j];
      const inIdx = keep[i];
      E.src[j] = src[i];
      E.dst[j] = dst[i];
      E.color[j] = color ? color[inIdx] : this.defaults.edgeColor;
      E.width[j] = e.width ? e.width[inIdx] : this.defaults.edgeWidth;
      E.curvature[j] = e.curvature ? e.curvature[inIdx] : 0;
      E.flags[j] = dirFlag;
    }
    this.edgeHighWater = k;
    if (e.ids) {
      for (let j = 0; j < k; j++) {
        const id = e.ids[keep[order[j]]] as EdgeId;
        if (this.edgeIds.has(id)) throw new Error(`topo-graph: duplicate edge id ${String(id)}`);
        this.edgeIds.set(id, j);
      }
      this.nextAutoEdgeId = k;
    } else {
      this.nextAutoEdgeId = k; // auto ids == slots (identity, no storage)
    }
    this.edgeCount = k;
    this.adjacency.invalidate();
    for (const c of ['src', 'dst', 'color', 'width', 'curvature', 'flags'] as EdgeColumnName[]) this.markDirty('edge', c, 0, k);
    this.dirty.topologyChanged = true;
  }

  private scatter(from: number, to: number) {
    const R = Math.cbrt(Math.max(1, to)) * 10;
    for (let i = from; i < to; i++) {
      this.nodes.position[i * 4] = (Math.random() - 0.5) * R;
      this.nodes.position[i * 4 + 1] = (Math.random() - 0.5) * R;
      this.nodes.position[i * 4 + 2] = this.dims === 3 ? (Math.random() - 0.5) * R : 0;
    }
  }

  /* -------------------------------------------------------------- capacity */

  private growNodes(need: number) {
    if (need <= this.nodeCapacity) return;
    const cap = Math.max(need, this.nodeCapacity * 2);
    const o = this.nodes, x = makeNodeColumns(cap);
    x.position.set(o.position);
    x.color.set(o.color);
    x.size.set(o.size);
    x.flags.set(o.flags);
    x.mass.set(o.mass);
    this.nodes = x;
    this.nodeCapacity = cap;
    this.nodeIds.grow(cap);
    this.dirty.nodesGrown = true;
  }

  private growEdges(need: number) {
    if (need <= this.edgeCapacity) return;
    const cap = Math.max(need, this.edgeCapacity * 2);
    const o = this.edges, x = makeEdgeColumns(cap);
    x.src.set(o.src);
    x.dst.set(o.dst);
    x.color.set(o.color);
    x.width.set(o.width);
    x.curvature.set(o.curvature);
    x.flags.set(o.flags);
    this.edges = x;
    this.edgeCapacity = cap;
    this.edgeIds.grow(cap);
    this.dirty.edgesGrown = true;
  }

  private takeNodeSlot(): number {
    while (this.freeNodes.length) {
      const s = this.freeNodes.pop()!;
      if (this.nodes.flags[s] & NodeFlag.DEAD) return s; // entries can be stale after undo revived the slot
    }
    this.growNodes(this.nodeHighWater + 1);
    return this.nodeHighWater++;
  }

  private takeEdgeSlot(): number {
    while (this.freeEdges.length) {
      const s = this.freeEdges.pop()!;
      if (this.edges.flags[s] & EdgeFlag.DEAD) return s;
    }
    this.growEdges(this.edgeHighWater + 1);
    return this.edgeHighWater++;
  }

  /* --------------------------------------------------------------- lookups */

  slotOf(id: NodeId) {
    return this.nodeIds.get(id);
  }
  idOf(slot: number) {
    if (slot < 0 || slot >= this.nodeHighWater || this.nodes.flags[slot] & NodeFlag.DEAD) return undefined;
    return this.nodeIds.idOf(slot);
  }
  edgeSlotOf(id: EdgeId) {
    return this.edgeIds.get(id);
  }
  edgeIdOf(slot: number) {
    if (slot < 0 || slot >= this.edgeHighWater || this.edges.flags[slot] & EdgeFlag.DEAD) return undefined;
    return this.edgeIds.idOf(slot);
  }
  attr(target: 'node' | 'edge', name: string) {
    return (target === 'node' ? this.nodeAttrs : this.edgeAttrs).get(name);
  }

  /* --------------------------------------------------------------- dirty */

  markDirty(target: 'node' | 'edge', column: NodeColumnName | EdgeColumnName, start: number, end: number) {
    if (end <= start) return;
    const x = (target === 'node' ? this.dirty.nodes : this.dirty.edges) as Record<string, DirtyRange[] | undefined>;
    const r = x[column]?.[0];
    x[column] = [r ? { start: Math.min(r.start, start), end: Math.max(r.end, end) } : { start, end }];
  }

  takeDirty(): DirtySet {
    const d = this.dirty;
    this.dirty = emptyDirty();
    return d;
  }

  setNodeFlag(slots: ArrayLike<number>, flag: number, on: boolean) {
    const F = this.nodes.flags;
    let lo = Infinity, hi = -1;
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (s < 0 || s >= this.nodeHighWater) continue;
      F[s] = on ? F[s] | flag : F[s] & ~flag;
      if (s < lo) lo = s;
      if (s > hi) hi = s;
    }
    if (hi >= lo) this.markDirty('node', 'flags', lo, hi + 1);
  }

  setEdgeFlag(slots: ArrayLike<number>, flag: number, on: boolean) {
    const F = this.edges.flags;
    let lo = Infinity, hi = -1;
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (s < 0 || s >= this.edgeHighWater) continue;
      F[s] = on ? F[s] | flag : F[s] & ~flag;
      if (s < lo) lo = s;
      if (s > hi) hi = s;
    }
    if (hi >= lo) this.markDirty('edge', 'flags', lo, hi + 1);
  }

  clearNodeFlag(flag: number) {
    const F = this.nodes.flags, n = this.nodeHighWater;
    let lo = Infinity, hi = -1;
    for (let i = 0; i < n; i++) {
      if (F[i] & flag) {
        F[i] &= ~flag;
        if (i < lo) lo = i;
        hi = i;
      }
    }
    if (hi >= lo) this.markDirty('node', 'flags', lo, hi + 1);
  }

  clearEdgeFlag(flag: number) {
    const F = this.edges.flags, n = this.edgeHighWater;
    let lo = Infinity, hi = -1;
    for (let i = 0; i < n; i++) {
      if (F[i] & flag) {
        F[i] &= ~flag;
        if (i < lo) lo = i;
        hi = i;
      }
    }
    if (hi >= lo) this.markDirty('edge', 'flags', lo, hi + 1);
  }

  onChange(fn: (b: ChangeBatch) => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit(ops: ChangeOp[], source: ChangeBatch['source']) {
    this.version++;
    const b: ChangeBatch = { ops, source, version: this.version };
    for (const fn of [...this.listeners]) fn(b);
  }

  estimateGpuBytes() {
    // GPU layout: pos vec4f + packed attrs vec4u per node; endpoints vec2u + attrs vec4u per edge; + visible lists
    return this.nodeCapacity * (16 + 16 + 16 + 8) + this.edgeCapacity * (8 + 16 + 4);
  }

  /* ------------------------------------------------------------- row images */

  captureNodes(slots: ArrayLike<number>): NodeRows {
    const k = slots.length, N = this.nodes;
    const r: NodeRows = {
      kind: 'n',
      slots: Uint32Array.from(slots),
      ids: new Array(k),
      position: new Float32Array(k * 4),
      color: new Uint32Array(k),
      size: new Float32Array(k),
      flags: new Uint32Array(k),
      mass: new Float32Array(k),
      attrs: new Map(),
    };
    for (let i = 0; i < k; i++) {
      const s = slots[i];
      const inRange = s < this.nodeHighWater;
      r.ids[i] = inRange && !(N.flags[s] & NodeFlag.DEAD) ? this.nodeIds.idOf(s) : undefined;
      r.position.set(N.position.subarray(s * 4, s * 4 + 4), i * 4);
      r.color[i] = N.color[s];
      r.size[i] = N.size[s];
      r.flags[i] = inRange ? N.flags[s] : NodeFlag.DEAD;
      r.mass[i] = N.mass[s];
    }
    for (const [name, col] of this.nodeAttrs) {
      const vals = new Array(k);
      for (let i = 0; i < k; i++) vals[i] = (col as ArrayLike<unknown>)[slots[i]];
      r.attrs.set(name, vals);
    }
    return r;
  }

  captureEdges(slots: ArrayLike<number>): EdgeRows {
    const k = slots.length, E = this.edges;
    const r: EdgeRows = {
      kind: 'e',
      slots: Uint32Array.from(slots),
      ids: new Array(k),
      src: new Uint32Array(k),
      dst: new Uint32Array(k),
      color: new Uint32Array(k),
      width: new Float32Array(k),
      curvature: new Float32Array(k),
      flags: new Uint32Array(k),
      attrs: new Map(),
    };
    for (let i = 0; i < k; i++) {
      const s = slots[i];
      const inRange = s < this.edgeHighWater;
      r.ids[i] = inRange && !(E.flags[s] & EdgeFlag.DEAD) ? this.edgeIds.idOf(s) : undefined;
      r.src[i] = E.src[s];
      r.dst[i] = E.dst[s];
      r.color[i] = E.color[s];
      r.width[i] = E.width[s];
      r.curvature[i] = E.curvature[s];
      r.flags[i] = inRange ? E.flags[s] : EdgeFlag.DEAD;
    }
    for (const [name, col] of this.edgeAttrs) {
      const vals = new Array(k);
      for (let i = 0; i < k; i++) vals[i] = (col as ArrayLike<unknown>)[slots[i]];
      r.attrs.set(name, vals);
    }
    return r;
  }

  /** Write a row image back (undo / redo). Returns change ops describing the transition. */
  restoreRows(r: Rows, ops: ChangeOp[]) {
    if (r.kind === 'n') this.restoreNodes(r, ops);
    else this.restoreEdges(r, ops);
  }

  private restoreNodes(r: NodeRows, ops: ChangeOp[]) {
    const N = this.nodes;
    const added: NodeId[] = [], removed: NodeId[] = [], moved: NodeId[] = [];
    let lo = Infinity, hi = -1;
    for (let i = 0; i < r.slots.length; i++) {
      const s = r.slots[i];
      if (s >= this.nodeHighWater) {
        this.growNodes(s + 1);
        this.nodeHighWater = s + 1;
      }
      const wasAlive = !(N.flags[s] & NodeFlag.DEAD) && s < this.nodeHighWater;
      const willAlive = !(r.flags[i] & NodeFlag.DEAD);
      const oldId = wasAlive ? this.nodeIds.idOf(s) : undefined;
      const px = N.position[s * 4], py = N.position[s * 4 + 1], pz = N.position[s * 4 + 2];
      N.position.set(r.position.subarray(i * 4, i * 4 + 4), s * 4);
      N.color[s] = r.color[i];
      N.size[s] = r.size[i];
      N.mass[s] = r.mass[i];
      N.flags[s] = (N.flags[s] & ~NODE_PERSIST) | (r.flags[i] & NODE_PERSIST);
      if (wasAlive && !willAlive) {
        this.nodeIds.clearSlot(s);
        this.freeNodes.push(s);
        this.nodeCount--;
        removed.push(oldId!);
      } else if (!wasAlive && willAlive) {
        this.nodeIds.set(r.ids[i]!, s);
        this.nodeCount++;
        added.push(r.ids[i]!);
      } else if (willAlive) {
        if (oldId !== r.ids[i]) this.nodeIds.set(r.ids[i]!, s);
        if (px !== N.position[s * 4] || py !== N.position[s * 4 + 1] || pz !== N.position[s * 4 + 2]) moved.push(r.ids[i]!);
      }
      for (const [name, vals] of r.attrs) this.attrColumn('node', name)[s] = vals[i];
      if (s < lo) lo = s;
      if (s > hi) hi = s;
    }
    if (hi >= lo) for (const c of ['position', 'color', 'size', 'flags'] as NodeColumnName[]) this.markDirty('node', c, lo, hi + 1);
    if (removed.length) ops.push({ type: 'remove', nodeIds: removed, edgeIds: [] });
    if (added.length) ops.push({ type: 'addNodes', ids: added });
    if (moved.length) ops.push({ type: 'move', ids: moved });
    if (removed.length || added.length) this.adjacency.nodesChanged();
  }

  private restoreEdges(r: EdgeRows, ops: ChangeOp[]) {
    const E = this.edges;
    const added: EdgeId[] = [], removed: EdgeId[] = [], addedSlots: number[] = [];
    let lo = Infinity, hi = -1;
    for (let i = 0; i < r.slots.length; i++) {
      const s = r.slots[i];
      if (s >= this.edgeHighWater) {
        this.growEdges(s + 1);
        this.edgeHighWater = s + 1;
      }
      const wasAlive = !(E.flags[s] & EdgeFlag.DEAD);
      const willAlive = !(r.flags[i] & EdgeFlag.DEAD);
      const oldId = wasAlive ? this.edgeIds.idOf(s) : undefined;
      E.src[s] = r.src[i];
      E.dst[s] = r.dst[i];
      E.color[s] = r.color[i];
      E.width[s] = r.width[i];
      E.curvature[s] = r.curvature[i];
      E.flags[s] = (E.flags[s] & ~EDGE_PERSIST) | (r.flags[i] & EDGE_PERSIST);
      if (wasAlive && !willAlive) {
        this.edgeIds.clearSlot(s);
        this.freeEdges.push(s);
        this.edgeCount--;
        removed.push(oldId!);
      } else if (!wasAlive && willAlive) {
        this.edgeIds.set(r.ids[i]!, s);
        this.edgeCount++;
        added.push(r.ids[i]!);
        addedSlots.push(s);
      }
      for (const [name, vals] of r.attrs) this.attrColumn('edge', name)[s] = vals[i];
      if (s < lo) lo = s;
      if (s > hi) hi = s;
    }
    if (hi >= lo) for (const c of ['src', 'dst', 'color', 'width', 'curvature', 'flags'] as EdgeColumnName[]) this.markDirty('edge', c, lo, hi + 1);
    if (removed.length) {
      this.adjacency.edgesRemoved(removed.length);
      ops.push({ type: 'remove', nodeIds: [], edgeIds: removed });
    }
    if (addedSlots.length) {
      this.adjacency.edgesAdded(addedSlots);
      ops.push({ type: 'addEdges', ids: added });
    }
    if (removed.length || added.length) this.dirty.topologyChanged = true;
  }

  private attrColumn(target: 'node' | 'edge', name: string): unknown[] {
    const map = target === 'node' ? this.nodeAttrs : this.edgeAttrs;
    let col = map.get(name);
    if (!col) {
      col = [];
      map.set(name, col);
    } else if (!Array.isArray(col)) {
      // typed / foreign column from bulk init: convert once to a writable array
      col = Array.from(col);
      map.set(name, col);
    }
    return col as unknown[];
  }

  /* ------------------------------------------------------------ commands */

  apply(cmds: Command | Command[]) {
    const list = Array.isArray(cmds) ? cmds : [cmds];
    const ops: ChangeOp[] = [];
    const rec = { before: [] as Rows[], after: [] as (() => Rows)[] };
    this.rec = rec;
    try {
      for (const c of list) {
        const op = this.exec(c);
        if (op) ops.push(op);
      }
    } finally {
      this.rec = null;
    }
    if (!ops.length) return;
    const after = rec.after.map((f) => f());
    this.history.record({ before: rec.before, after, bytes: [...rec.before, ...after].reduce((s, r) => s + rowBytes(r), 0) });
    this.emit(ops, 'apply');
  }

  /** Record before-images now and after-images at the end of the batch. */
  private touchNodes(slots: number[]) {
    if (!this.rec || !slots.length) return;
    const snap = Uint32Array.from(slots);
    this.rec.before.push(this.captureNodes(snap));
    this.rec.after.push(() => this.captureNodes(snap));
  }
  private touchEdges(slots: number[]) {
    if (!this.rec || !slots.length) return;
    const snap = Uint32Array.from(slots);
    this.rec.before.push(this.captureEdges(snap));
    this.rec.after.push(() => this.captureEdges(snap));
  }

  private exec(c: Command): ChangeOp | null {
    switch (c.type) {
      case 'addNodes':
        return this.addNodes(c);
      case 'addEdges':
        return this.addEdges(c);
      case 'remove':
        return this.remove(c);
      case 'setAttrs':
        return this.setAttrs(c);
      case 'move':
        return this.move(c);
      case 'pin':
        return this.pin(c);
    }
  }

  private addNodes(c: Extract<Command, { type: 'addNodes' }>): ChangeOp | null {
    const ids = c.ids;
    const slots: number[] = [], out: NodeId[] = [], unplaced: NodeId[] = [], idx: number[] = [];
    const seen = new Set<NodeId>();
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i] as NodeId;
      if (seen.has(id) || this.nodeIds.has(id)) continue;
      seen.add(id);
      slots.push(this.reserveNodeSlot());
      out.push(id);
      idx.push(i);
    }
    if (!slots.length) return null;
    this.touchNodes(slots);
    const N = this.nodes;
    for (let k = 0; k < slots.length; k++) {
      const s = slots[k], i = idx[k], id = out[k];
      N.flags[s] = NodeFlag.NEW;
      this.nodeIds.set(id, s);
      N.color[s] = c.color ? c.color[i] : this.defaults.nodeColor;
      N.size[s] = c.size ? c.size[i] : this.defaults.nodeSize;
      N.mass[s] = 1;
      if (c.position) {
        N.position[s * 4] = c.position[i * 3];
        N.position[s * 4 + 1] = c.position[i * 3 + 1];
        N.position[s * 4 + 2] = this.dims === 3 ? c.position[i * 3 + 2] : 0;
      } else {
        const j = 1 + Math.random();
        N.position[s * 4] = (Math.random() - 0.5) * j;
        N.position[s * 4 + 1] = (Math.random() - 0.5) * j;
        N.position[s * 4 + 2] = this.dims === 3 ? (Math.random() - 0.5) * j : 0;
        unplaced.push(id);
      }
      N.position[s * 4 + 3] = 0;
      for (const name of this.nodeAttrs.keys()) this.attrColumn('node', name)[s] = undefined;
      for (const [name, vals] of Object.entries(c.attrs ?? {})) this.attrColumn('node', name)[s] = vals[i];
      this.nodeCount++;
    }
    this.markSlots('node', slots, ['position', 'color', 'size', 'flags']);
    this.adjacency.nodesChanged();
    return { type: 'addNodes', ids: out, ...(unplaced.length ? { unplaced } : {}) };
  }

  /** Pick a slot for a new node without committing it (it is DEAD until written). */
  private reserveNodeSlot(): number {
    const s = this.takeNodeSlot();
    // keep the slot marked DEAD until the caller writes it so before-images capture "absent"
    this.nodes.flags[s] = NodeFlag.DEAD;
    return s;
  }

  private reserveEdgeSlot(): number {
    const s = this.takeEdgeSlot();
    this.edges.flags[s] = EdgeFlag.DEAD;
    return s;
  }

  private addEdges(c: Extract<Command, { type: 'addEdges' }>): ChangeOp | null {
    const n = Math.min(c.source.length, c.target.length);
    const slots: number[] = [], out: EdgeId[] = [], ends: number[] = [], idx: number[] = [];
    const seenIds = new Set<EdgeId>();
    for (let i = 0; i < n; i++) {
      const a = this.slotOf(c.source[i] as NodeId), b = this.slotOf(c.target[i] as NodeId);
      if (a < 0 || b < 0) continue;
      const given = c.ids?.[i];
      if (given !== undefined && (seenIds.has(given) || this.edgeIds.has(given))) continue;
      if (given !== undefined) seenIds.add(given);
      const s = this.reserveEdgeSlot();
      slots.push(s);
      ends.push(a, b);
      idx.push(i);
      out.push(given as EdgeId);
    }
    if (!slots.length) return null;
    this.touchEdges(slots);
    const E = this.edges;
    for (let k = 0; k < slots.length; k++) {
      const s = slots[k], i = idx[k];
      let id = out[k];
      if (id === undefined) {
        // auto id: identity when the slot is fresh and unused as an id, else a new unique number
        id = s === this.nextAutoEdgeId && !this.edgeIds.has(s) ? s : this.nextFreeAutoId();
        if (id === s) this.nextAutoEdgeId = Math.max(this.nextAutoEdgeId, s + 1);
        out[k] = id;
      }
      E.src[s] = ends[k * 2];
      E.dst[s] = ends[k * 2 + 1];
      E.color[s] = c.color ? c.color[i] : this.defaults.edgeColor;
      E.width[s] = c.width ? c.width[i] : this.defaults.edgeWidth;
      E.curvature[s] = c.curvature ? c.curvature[i] : 0;
      E.flags[s] = (c.directed ? EdgeFlag.DIRECTED : 0) | EdgeFlag.NEW;
      this.edgeIds.set(id, s);
      for (const name of this.edgeAttrs.keys()) this.attrColumn('edge', name)[s] = undefined;
      this.edgeCount++;
    }
    this.markSlots('edge', slots, ['src', 'dst', 'color', 'width', 'curvature', 'flags']);
    this.adjacency.edgesAdded(slots);
    this.dirty.topologyChanged = true;
    return { type: 'addEdges', ids: out };
  }

  private nextFreeAutoId(): number {
    let id = Math.max(this.nextAutoEdgeId, this.edgeHighWater);
    while (this.edgeIds.has(id)) id++;
    this.nextAutoEdgeId = id + 1;
    return id;
  }

  private remove(c: Extract<Command, { type: 'remove' }>): ChangeOp | null {
    const nodeSlots: number[] = [];
    const nodeSet = new Set<number>();
    for (const id of Array.from(c.nodeIds ?? []) as NodeId[]) {
      const s = this.slotOf(id);
      if (s >= 0 && !nodeSet.has(s)) {
        nodeSet.add(s);
        nodeSlots.push(s);
      }
    }
    // incident edges (via adjacency, O(degree)) + explicit edges
    const edgeSet = new Set<number>();
    for (const s of nodeSlots) this.adjacency.forEachNeighbor(s, (_n, e) => edgeSet.add(e));
    for (const id of Array.from(c.edgeIds ?? []) as EdgeId[]) {
      const e = this.edgeSlotOf(id);
      if (e >= 0) edgeSet.add(e);
    }
    const edgeSlots = [...edgeSet];
    if (!nodeSlots.length && !edgeSlots.length) return null;
    this.touchEdges(edgeSlots);
    this.touchNodes(nodeSlots);
    const nodeIds: NodeId[] = [], edgeIds: EdgeId[] = [];
    for (const e of edgeSlots) {
      edgeIds.push(this.edgeIds.idOf(e)!);
      this.edges.flags[e] |= EdgeFlag.DEAD;
      this.edgeIds.clearSlot(e);
      this.freeEdges.push(e);
      this.edgeCount--;
    }
    for (const s of nodeSlots) {
      nodeIds.push(this.nodeIds.idOf(s)!);
      this.nodes.flags[s] |= NodeFlag.DEAD;
      this.nodeIds.clearSlot(s);
      this.freeNodes.push(s);
      this.nodeCount--;
    }
    this.markSlots('edge', edgeSlots, ['flags']);
    this.markSlots('node', nodeSlots, ['flags']);
    if (edgeSlots.length) this.adjacency.edgesRemoved(edgeSlots.length);
    if (nodeSlots.length) this.adjacency.nodesChanged();
    this.dirty.topologyChanged = true;
    return { type: 'remove', nodeIds, edgeIds };
  }

  private setAttrs(c: Extract<Command, { type: 'setAttrs' }>): ChangeOp | null {
    const node = c.target === 'node';
    const slots: number[] = [], ids: (NodeId | EdgeId)[] = [], vi: number[] = [];
    for (let i = 0; i < c.ids.length; i++) {
      const id = c.ids[i] as NodeId;
      const s = node ? this.slotOf(id) : this.edgeSlotOf(id);
      if (s < 0) continue;
      slots.push(s);
      ids.push(id);
      vi.push(i);
    }
    if (!slots.length) return null;
    const builtin = node ? ['color', 'size', 'mass'].includes(c.column) : ['color', 'width', 'curvature'].includes(c.column);
    if (!builtin) this.attrColumn(c.target, c.column); // make sure the column exists before the before-image
    if (node) this.touchNodes(slots);
    else this.touchEdges(slots);
    if (builtin) {
      const col = (node ? this.nodes : this.edges)[c.column as keyof (NodeColumns | EdgeColumns)] as Uint32Array | Float32Array;
      for (let k = 0; k < slots.length; k++) col[slots[k]] = Number(c.values[vi[k]]);
      this.markSlots(c.target, slots, [c.column as NodeColumnName & EdgeColumnName]);
    } else {
      const col = this.attrColumn(c.target, c.column);
      for (let k = 0; k < slots.length; k++) col[slots[k]] = c.values[vi[k]];
    }
    return { type: 'setAttrs', target: c.target, column: c.column, ids };
  }

  private move(c: Extract<Command, { type: 'move' }>): ChangeOp | null {
    const slots: number[] = [], ids: NodeId[] = [], vi: number[] = [];
    for (let i = 0; i < c.ids.length; i++) {
      const s = this.slotOf(c.ids[i] as NodeId);
      if (s < 0) continue;
      slots.push(s);
      ids.push(c.ids[i] as NodeId);
      vi.push(i);
    }
    if (!slots.length) return null;
    this.touchNodes(slots);
    const P = this.nodes.position;
    for (let k = 0; k < slots.length; k++) {
      const s = slots[k], i = vi[k];
      P[s * 4] = c.positions[i * 3];
      P[s * 4 + 1] = c.positions[i * 3 + 1];
      P[s * 4 + 2] = this.dims === 3 ? c.positions[i * 3 + 2] : 0;
    }
    this.markSlots('node', slots, ['position']);
    return { type: 'move', ids };
  }

  private pin(c: Extract<Command, { type: 'pin' }>): ChangeOp | null {
    const slots: number[] = [], ids: NodeId[] = [];
    for (let i = 0; i < c.ids.length; i++) {
      const s = this.slotOf(c.ids[i] as NodeId);
      if (s < 0) continue;
      slots.push(s);
      ids.push(c.ids[i] as NodeId);
    }
    if (!slots.length) return null;
    this.touchNodes(slots);
    const F = this.nodes.flags;
    for (const s of slots) F[s] = c.pinned ? F[s] | NodeFlag.PINNED : F[s] & ~NodeFlag.PINNED;
    this.markSlots('node', slots, ['flags']);
    return { type: 'pin', ids, pinned: c.pinned };
  }

  private markSlots(target: 'node' | 'edge', slots: number[], cols: string[]) {
    if (!slots.length) return;
    let lo = Infinity, hi = -1;
    for (const s of slots) {
      if (s < lo) lo = s;
      if (s > hi) hi = s;
    }
    for (const c of cols) this.markDirty(target as 'node', c as NodeColumnName, lo, hi + 1);
  }

  /** Apply a recorded step in one direction and emit the resulting change batch. */
  replay(rows: Rows[], source: 'undo' | 'redo') {
    const ops: ChangeOp[] = [];
    // undo: reverse order of before-images; redo: forward order of after-images
    const list = source === 'undo' ? [...rows].reverse() : rows;
    for (const r of list) this.restoreRows(r, ops);
    this.emit(mergeOps(ops), source);
  }

  /* ------------------------------------------------------------ compaction */

  /**
   * Drop dead slots when they exceed `threshold` of capacity in use. Live nodes keep their order;
   * live edges are re-emitted in source order (GPU locality). User ids stay valid; history is cleared
   * because it refers to slots.
   */
  compact(threshold = 0.25): boolean {
    const deadN = this.nodeHighWater - this.nodeCount, deadE = this.edgeHighWater - this.edgeCount;
    if (deadN <= this.nodeHighWater * threshold && deadE <= this.edgeHighWater * threshold) return false;
    const N = this.nodes, E = this.edges;
    const remap = new Int32Array(this.nodeHighWater).fill(NO_SLOT);
    const nn = makeNodeColumns(this.nodeCapacity);
    const nodeIds = new IdIndex(this.nodeCapacity, (s) => !(this.nodes.flags[s] & NodeFlag.DEAD), () => this.nodeHighWater);
    const nAttrs = new Map<string, unknown[]>();
    for (const k of this.nodeAttrs.keys()) nAttrs.set(k, []);
    let k = 0;
    const pendingIds: [NodeId, number][] = [];
    for (let s = 0; s < this.nodeHighWater; s++) {
      if (N.flags[s] & NodeFlag.DEAD) continue;
      remap[s] = k;
      nn.position.set(N.position.subarray(s * 4, s * 4 + 4), k * 4);
      nn.color[k] = N.color[s];
      nn.size[k] = N.size[s];
      nn.flags[k] = N.flags[s];
      nn.mass[k] = N.mass[s];
      pendingIds.push([this.nodeIds.idOf(s)!, k]);
      for (const [name, col] of this.nodeAttrs) nAttrs.get(name)![k] = (col as ArrayLike<unknown>)[s];
      k++;
    }
    // edges in source order
    const live: number[] = [];
    for (let e = 0; e < this.edgeHighWater; e++) if (!(E.flags[e] & EdgeFlag.DEAD) && remap[E.src[e]] >= 0 && remap[E.dst[e]] >= 0) live.push(e);
    live.sort((a, b) => remap[E.src[a]] - remap[E.src[b]] || a - b);
    const ne = makeEdgeColumns(this.edgeCapacity);
    const eAttrs = new Map<string, unknown[]>();
    for (const name of this.edgeAttrs.keys()) eAttrs.set(name, []);
    const pendingEdgeIds: [EdgeId, number][] = [];
    live.forEach((e, j) => {
      ne.src[j] = remap[E.src[e]];
      ne.dst[j] = remap[E.dst[e]];
      ne.color[j] = E.color[e];
      ne.width[j] = E.width[e];
      ne.curvature[j] = E.curvature[e];
      ne.flags[j] = E.flags[e];
      pendingEdgeIds.push([this.edgeIds.idOf(e)!, j]);
      for (const [name, col] of this.edgeAttrs) eAttrs.get(name)![j] = (col as ArrayLike<unknown>)[e];
    });
    this.nodes = nn;
    this.edges = ne;
    this.nodeHighWater = this.nodeCount = k;
    this.edgeHighWater = this.edgeCount = live.length;
    this.nodeIds = nodeIds;
    for (const [id, s] of pendingIds) this.nodeIds.set(id, s);
    this.edgeIds = new IdIndex(this.edgeCapacity, (s) => !(this.edges.flags[s] & EdgeFlag.DEAD), () => this.edgeHighWater);
    for (const [id, s] of pendingEdgeIds) this.edgeIds.set(id, s);
    this.nodeAttrs = nAttrs;
    this.edgeAttrs = eAttrs;
    this.freeNodes = [];
    this.freeEdges = [];
    this.adjacency.invalidate();
    this.history.clear();
    this.dirty.nodesGrown = this.dirty.edgesGrown = this.dirty.topologyChanged = true;
    this.version++;
    return true;
  }
}

/* ------------------------------------------------------------------ history */

class Hist implements History {
  private undoStack: Step[] = [];
  private redoStack: Step[] = [];
  private bytes = 0;
  private depth = 0;
  private pending: Step | null = null;
  private subs = new Set<() => void>();

  constructor(
    private s: Store,
    private maxSteps: number,
    private maxBytes: number,
  ) {}

  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }

  record(step: Step) {
    if (this.depth > 0) {
      if (!this.pending) this.pending = { before: [], after: [], bytes: 0 };
      this.pending.before.push(...step.before);
      this.pending.after.push(...step.after);
      this.pending.bytes += step.bytes;
      return;
    }
    this.push(step);
  }

  private push(step: Step) {
    this.undoStack.push(step);
    this.bytes += step.bytes;
    for (const r of this.redoStack) this.bytes -= r.bytes;
    this.redoStack = [];
    while (this.undoStack.length > this.maxSteps || (this.bytes > this.maxBytes && this.undoStack.length > 1)) {
      this.bytes -= this.undoStack.shift()!.bytes;
    }
    this.notify();
  }

  undo() {
    const st = this.undoStack.pop();
    if (!st) return false;
    this.s.replay(st.before, 'undo');
    this.redoStack.push(st);
    this.notify();
    return true;
  }

  redo() {
    const st = this.redoStack.pop();
    if (!st) return false;
    this.s.replay(st.after, 'redo');
    this.undoStack.push(st);
    this.notify();
    return true;
  }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
    this.bytes = 0;
    this.notify();
  }

  transaction<T>(fn: () => T): T {
    this.depth++;
    try {
      return fn();
    } finally {
      if (--this.depth === 0 && this.pending) {
        const p = this.pending;
        this.pending = null;
        this.push(p);
      }
    }
  }

  subscribe(fn: () => void) {
    this.subs.add(fn);
    return () => {
      this.subs.delete(fn);
    };
  }

  private notify() {
    for (const f of [...this.subs]) f();
  }
}

/* -------------------------------------------------------------------- utils */

function makeNodeColumns(n: number): NodeColumns {
  const flags = new Uint32Array(n).fill(NodeFlag.DEAD);
  return { position: new Float32Array(n * 4), color: new Uint32Array(n), size: new Float32Array(n), flags, mass: new Float32Array(n) };
}

function makeEdgeColumns(n: number): EdgeColumns {
  const flags = new Uint32Array(n).fill(EdgeFlag.DEAD);
  return { src: new Uint32Array(n), dst: new Uint32Array(n), color: new Uint32Array(n), width: new Float32Array(n), curvature: new Float32Array(n), flags };
}

function emptyDirty(): DirtySet {
  return { nodes: {}, edges: {}, nodesGrown: false, edgesGrown: false, topologyChanged: false };
}

function toU32Colors(c: Uint32Array | Uint8Array | undefined): Uint32Array | undefined {
  if (!c) return undefined;
  if (c instanceof Uint32Array) return c;
  return new Uint32Array(c.buffer, c.byteOffset, c.byteLength >> 2);
}

/** Merge per-row-image ops into one op per type (stable, compact events). */
function mergeOps(ops: ChangeOp[]): ChangeOp[] {
  const addN: NodeId[] = [], addE: EdgeId[] = [], remN: NodeId[] = [], remE: EdgeId[] = [], moved: NodeId[] = [];
  for (const o of ops) {
    if (o.type === 'addNodes') addN.push(...o.ids);
    else if (o.type === 'addEdges') addE.push(...o.ids);
    else if (o.type === 'remove') {
      remN.push(...o.nodeIds);
      remE.push(...o.edgeIds);
    } else if (o.type === 'move') moved.push(...o.ids);
  }
  const out: ChangeOp[] = [];
  if (remN.length || remE.length) out.push({ type: 'remove', nodeIds: remN, edgeIds: remE });
  if (addN.length) out.push({ type: 'addNodes', ids: addN });
  if (addE.length) out.push({ type: 'addEdges', ids: addE });
  if (moved.length) out.push({ type: 'move', ids: moved });
  return out;
}

export function createGraphStore(init: GraphStoreInit = {}): GraphStore {
  return new Store(init);
}

export type { IdList };
export * from './generators';
export { DeltaAdjacency } from './adjacency';
