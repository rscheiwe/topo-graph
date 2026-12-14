/**
 * Shared contracts between store / layout / edit and gpu / render / react.
 *
 * Conventions:
 *  - "slot" = internal uint32 index into SoA columns. Slots never leak through public events.
 *  - "id"   = user ID (string | number). Events, commands and the public API use IDs.
 *  - Node positions are stored as vec4<f32> per slot (x, y, z, w). w is reserved (0).
 *  - Colors are packed RGBA8 in a Uint32 (little endian: r | g<<8 | b<<16 | a<<24), sRGB.
 */

export type NodeId = string | number;
export type EdgeId = string | number;
export type Dims = 2 | 3;

/* ------------------------------------------------------------------ flags */

/** Node flag bits (low 16 bits). Bits 24..31 hold heat in [0,255] (see HEAT_*). */
export const NodeFlag = {
  SELECTED: 1 << 0,
  HIDDEN: 1 << 1,
  PINNED: 1 << 2,
  HIGHLIGHT: 1 << 3,
  DEAD: 1 << 4,
  HOVERED: 1 << 5,
  NEW: 1 << 6,
  DIMMED: 1 << 7,
  DRAGGING: 1 << 8,
  SNAP_TARGET: 1 << 9,
  /** On a hover path to the selection (highlight.paths). */
  PATH: 1 << 10,
} as const;

export const EdgeFlag = {
  SELECTED: 1 << 0,
  HIDDEN: 1 << 1,
  DIRECTED: 1 << 2,
  HIGHLIGHT: 1 << 3,
  DEAD: 1 << 4,
  HOVERED: 1 << 5,
  NEW: 1 << 6,
  DIMMED: 1 << 7,
  /** On a hover path to the selection (highlight.paths). */
  PATH: 1 << 8,
} as const;

export const HEAT_SHIFT = 24;
export const HEAT_MASK = 0xff << HEAT_SHIFT;

/** Bit set on IDs written to the pick target for edges. Node ids are raw slots. */
export const PICK_EDGE_BIT = 0x80000000;
/** Value in the pick target meaning "nothing". */
export const PICK_NONE = 0xffffffff;

/* ---------------------------------------------------------------- columns */

export interface NodeColumns {
  /** 4 floats per slot. */
  position: Float32Array;
  /** packed RGBA8 */
  color: Uint32Array;
  /** world-space radius */
  size: Float32Array;
  /** NodeFlag bits + heat */
  flags: Uint32Array;
  /** layout mass (default 1) */
  mass: Float32Array;
}

export interface EdgeColumns {
  src: Uint32Array;
  dst: Uint32Array;
  /** packed RGBA8 */
  color: Uint32Array;
  /** screen-space width in px */
  width: Float32Array;
  /** curvature in [-1, 1]; 0 = straight */
  curvature: Float32Array;
  /** EdgeFlag bits */
  flags: Uint32Array;
}

export type NodeColumnName = keyof NodeColumns;
export type EdgeColumnName = keyof EdgeColumns;

export interface DirtyRange {
  /** inclusive slot */
  start: number;
  /** exclusive slot */
  end: number;
}

/** Returned by GraphStore.takeDirty(); ranges are in slots, coalesced. */
export interface DirtySet {
  nodes: Partial<Record<NodeColumnName, DirtyRange[]>>;
  edges: Partial<Record<EdgeColumnName, DirtyRange[]>>;
  /** Columns were reallocated (capacity growth or compaction): re-create GPU buffers and upload fully. */
  nodesGrown: boolean;
  edgesGrown: boolean;
  /** Edges added/removed (adjacency changed). */
  topologyChanged: boolean;
}

/* --------------------------------------------------------------- adjacency */

export interface CSR {
  /** length nodeHighWater + 1 */
  offsets: Uint32Array;
  /** neighbor node slots */
  neighbors: Uint32Array;
  /** edge slot for each neighbor entry */
  edges: Uint32Array;
}

export interface Adjacency {
  /** Increments on every topology change. */
  readonly version: number;
  degree(slot: number): number;
  /** Walks CSR + delta log, skipping tombstoned edges and dead nodes. Undirected. */
  forEachNeighbor(slot: number, fn: (neighborSlot: number, edgeSlot: number) => void): void;
  /** All live nodes within k hops of the seeds (seeds included). */
  kHop(seeds: ArrayLike<number>, k: number): Uint32Array;
  /** Base CSR without delta log (may be stale; check deltaSize()). */
  baseCSR(): CSR;
  /** Merged, up-to-date CSR (rebuilds if delta log non-empty). */
  csr(): CSR;
  deltaSize(): number;
}

/* ---------------------------------------------------------------- commands */

export type IdList = readonly NodeId[] | Uint32Array | Int32Array | Float64Array;

export interface AddNodesCommand {
  type: 'addNodes';
  ids: IdList;
  /** stride 3 (x, y, z). z ignored in 2D. Missing => placed near neighbors / center. */
  position?: Float32Array;
  color?: Uint32Array;
  size?: Float32Array;
  attrs?: Record<string, ArrayLike<unknown>>;
}

export interface AddEdgesCommand {
  type: 'addEdges';
  /** Optional user ids; auto-assigned numeric ids otherwise. */
  ids?: readonly EdgeId[] | Uint32Array;
  source: IdList;
  target: IdList;
  color?: Uint32Array;
  width?: Float32Array;
  curvature?: Float32Array;
  directed?: boolean;
}

export interface RemoveCommand {
  type: 'remove';
  nodeIds?: IdList;
  edgeIds?: readonly EdgeId[] | Uint32Array;
}

export interface SetAttrsCommand {
  type: 'setAttrs';
  target: 'node' | 'edge';
  /** A built-in column name (color, size, width, ...) or a user attribute column. */
  column: string;
  ids: IdList | readonly EdgeId[];
  values: ArrayLike<unknown>;
}

export interface MoveCommand {
  type: 'move';
  ids: IdList;
  /** stride 3 */
  positions: Float32Array;
}

export interface PinCommand {
  type: 'pin';
  ids: IdList;
  pinned: boolean;
}

export type Command =
  | AddNodesCommand
  | AddEdgesCommand
  | RemoveCommand
  | SetAttrsCommand
  | MoveCommand
  | PinCommand;

/** Change event op, user-ID based (what useGraphChanges receives). */
export type ChangeOp =
  | { type: 'addNodes'; ids: NodeId[]; /** ids added without an explicit position (layout places them near neighbours) */ unplaced?: NodeId[] }
  | { type: 'addEdges'; ids: EdgeId[] }
  | { type: 'remove'; nodeIds: NodeId[]; edgeIds: EdgeId[] }
  | { type: 'setAttrs'; target: 'node' | 'edge'; column: string; ids: (NodeId | EdgeId)[] }
  | { type: 'move'; ids: NodeId[] }
  | { type: 'pin'; ids: NodeId[]; pinned: boolean };

export interface ChangeBatch {
  ops: ChangeOp[];
  /** 'apply' for new edits, 'undo' / 'redo' for history replays. */
  source: 'apply' | 'undo' | 'redo';
  /** Monotonic store version after this batch. */
  version: number;
}

export interface History {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  undo(): boolean;
  redo(): boolean;
  clear(): void;
  /** Group all commands applied inside fn into one undo step. */
  transaction<T>(fn: () => T): T;
  /** Fires when canUndo/canRedo may have changed. */
  subscribe(fn: () => void): () => void;
}

/* ------------------------------------------------------------------- store */

export interface GraphStoreInit {
  nodes?: {
    ids: IdList;
    /** stride 3 */
    position?: Float32Array;
    color?: Uint32Array | Uint8Array;
    size?: Float32Array;
    attrs?: Record<string, ArrayLike<unknown>>;
  };
  edges?: {
    /** Interpreted as user node ids (numbers) unless `bySlot` is true. */
    source: IdList;
    target: IdList;
    ids?: readonly EdgeId[] | Uint32Array;
    color?: Uint32Array | Uint8Array;
    width?: Float32Array;
    curvature?: Float32Array;
    directed?: boolean;
    /** Fast path: source/target are already node indices into nodes.ids. */
    bySlot?: boolean;
    /** Keep caller edge order during bulk initialization; default is stable source-slot order. */
    preserveOrder?: boolean;
  };
  capacity?: { nodes?: number; edges?: number };
  dims?: Dims;
  history?: { maxSteps?: number; maxBytes?: number };
  defaults?: { nodeColor?: number; nodeSize?: number; edgeColor?: number; edgeWidth?: number };
}

export interface GraphStore {
  readonly dims: Dims;
  /** Columns may be reallocated on growth: always read through these getters, never cache across frames. */
  readonly nodes: NodeColumns;
  readonly edges: EdgeColumns;
  readonly nodeCapacity: number;
  readonly edgeCapacity: number;
  /** 1 + highest slot ever used (dead slots below it are flagged DEAD). */
  readonly nodeHighWater: number;
  readonly edgeHighWater: number;
  /** Live counts. */
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly version: number;
  readonly adjacency: Adjacency;
  readonly history: History;

  slotOf(id: NodeId): number; // -1 if missing
  idOf(slot: number): NodeId | undefined;
  edgeSlotOf(id: EdgeId): number;
  edgeIdOf(slot: number): EdgeId | undefined;
  /** User attribute column (e.g. 'label'); index by slot. */
  attr(target: 'node' | 'edge', name: string): ArrayLike<unknown> | undefined;

  /** The single mutation path. Recorded in history (unless inside history replay) and emitted as a ChangeBatch. */
  apply(cmds: Command | Command[]): void;

  /** Non-undoable, non-event writes used by layout/render (positions during simulation, hover/highlight flags). */
  markDirty(target: 'node', column: NodeColumnName, start: number, end: number): void;
  markDirty(target: 'edge', column: EdgeColumnName, start: number, end: number): void;
  setNodeFlag(slots: ArrayLike<number>, flag: number, on: boolean): void;
  setEdgeFlag(slots: ArrayLike<number>, flag: number, on: boolean): void;
  clearNodeFlag(flag: number): void;
  clearEdgeFlag(flag: number): void;

  takeDirty(): DirtySet;
  onChange(fn: (batch: ChangeBatch) => void): () => void;
  estimateGpuBytes(): number;
  /** Compact dead slots if > threshold. Returns true if remapped (dirty.nodesGrown/edgesGrown set). */
  compact(threshold?: number): boolean;
}

/* ------------------------------------------------------------------ layout */

export interface ForceParams {
  dims: Dims;
  /** d3-force semantics */
  alpha: number;
  alphaMin: number;
  alphaDecay: number;
  alphaTarget: number;
  velocityDecay: number;
  /** Barnes-Hut opening angle */
  theta: number;
  /** many-body strength (negative = repulsion) */
  charge: number;
  linkDistance: number;
  linkStrength: number;
  centerStrength: number;
  gravity: number;
  collide: number;
}

export interface LayoutOptions extends Partial<ForceParams> {
  type: 'force' | 'none';
  multilevel?: boolean;
  incremental?: { hops?: number; alpha?: number };
  /** 'auto' = gpu if available, else worker cpu */
  backend?: 'auto' | 'gpu' | 'cpu';
}

export interface LayoutEngine {
  readonly running: boolean;
  /** true while any node is hot or global alpha > alphaMin. */
  readonly hot: boolean;
  /** Run iterations for at most budgetMs. Returns iterations done. */
  step(budgetMs: number): number;
  start(): void;
  stop(): void;
  /** Set heat on slots and spread over `hops` with decay 0.5/hop. */
  heat(slots: ArrayLike<number>, value: number, hops?: number): void;
  relayout(scope: 'all' | ArrayLike<number>): void;
  setParams(p: Partial<ForceParams>): void;
  dispose(): void;
}

/* ------------------------------------------------------------- render side */

export type RenderMode = '2d' | '3d';
export type QualityPreset = 'low' | 'medium' | 'high' | 'ultra' | 'auto';
export type BackendKind = 'webgpu' | 'webgl2';

export interface NodeStyle {
  shading?: 'studio' | 'matcap' | 'flat' | 'pbr';
  ao?: boolean;
  outline?: { width?: number; color?: number } | false;
  rim?: number;
  sizeScale?: number;
  /** min screen radius in px */
  minPx?: number;
}

export interface EdgeStyle {
  curve?: number;
  arrows?: 'auto' | 'always' | 'never';
  opacity?: number;
  widthPx?: number;
  gradient?: boolean;
}

export interface HighlightOptions {
  onHover?: 'none' | 'node' | 'neighbors';
  onSelect?: 'none' | 'neighbors';
  hops?: number;
  dimOthers?: number;
  /**
   * How a hovered edge is drawn. 'accent' (default): in the accent colour at full opacity, and its
   * endpoints' neighbourhoods are highlighted. 'soft': in its own colour, between the dimmed and the
   * highlighted opacity, and nothing else lights up; an edge already highlighted stays as it is.
   */
  hoverEdge?: 'accent' | 'soft';
  /** With hoverEdge 'soft': how far a hovered edge goes from its resting (0) to its highlighted (1) opacity. Default 0.8. */
  hoverEdgeStrength?: number;
  /**
   * With nodes selected, hovering a node that is not selected draws every shortest path from it to
   * each selected node it can reach (within pathMaxHops) in pathColor. Paths may pass through other
   * selected nodes. Default false.
   */
  paths?: boolean;
  /** Colour of hover paths (CSS hex or rgb()). Default a blue, #3b82f6. */
  pathColor?: string;
  /** Longest hover path, in edges. Default 6. */
  pathMaxHops?: number;
}

export interface LabelOptions {
  column?: string;
  maxVisible?: number;
  priority?: 'size' | 'degree' | string;
  font?: string;
  sizePx?: number;
  /** Label text colour (any CSS colour). Default suits a dark background. */
  color?: string;
  /** Outline drawn behind the text so it reads over edges; usually the background colour. */
  halo?: string;
  /** Text colour of important (hovered, selected, highlighted) labels. */
  importantColor?: string;
}

export interface EditingOptions {
  enabled?: boolean;
  addNodeOn?: 'dblclick-empty' | 'click-empty' | 'none';
  connectOn?: 'drag-from-node' | 'none';
  connectModifier?: 'alt' | 'shift' | 'meta' | 'ctrl' | 'none';
  connectToNew?: boolean;
  deleteKeys?: string[];
  isValidConnection?: (src: NodeId, dst: NodeId) => boolean;
  onBeforeDelete?: (sel: { nodes: NodeId[]; edges: EdgeId[] }) => boolean | Promise<boolean>;
  createNode?: (at: [number, number, number]) => { id: NodeId; position?: [number, number, number]; color?: number; size?: number };
  keepPinOnRelease?: boolean;
}

export interface PointerHit {
  kind: 'node' | 'edge' | 'none';
  id?: NodeId | EdgeId;
  slot?: number;
  /** world-space point on the camera-facing plane through the orbit target */
  world: [number, number, number];
  screen: [number, number];
}

export interface GraphEvent extends PointerHit {
  originalEvent?: { button: number; shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean };
}

export interface CameraState {
  mode: RenderMode;
  target: [number, number, number];
  /** 3D: orbit distance; 2D: world units per px at zoom 1 is handled via zoom */
  distance: number;
  yaw: number;
  pitch: number;
  /** 2D zoom (px per world unit) */
  zoom: number;
  fov: number;
}
