import * as react from 'react';
import { ReactNode, CSSProperties } from 'react';

/**
 * Shared contracts between store / layout / edit and gpu / render / react.
 *
 * Conventions:
 *  - "slot" = internal uint32 index into SoA columns. Slots never leak through public events.
 *  - "id"   = user ID (string | number). Events, commands and the public API use IDs.
 *  - Node positions are stored as vec4<f32> per slot (x, y, z, w). w is reserved (0).
 *  - Colors are packed RGBA8 in a Uint32 (little endian: r | g<<8 | b<<16 | a<<24), sRGB.
 */
type NodeId = string | number;
type EdgeId = string | number;
type Dims = 2 | 3;
/** Node flag bits (low 16 bits). Bits 24..31 hold heat in [0,255] (see HEAT_*). */
declare const NodeFlag: {
    readonly SELECTED: number;
    readonly HIDDEN: number;
    readonly PINNED: number;
    readonly HIGHLIGHT: number;
    readonly DEAD: number;
    readonly HOVERED: number;
    readonly NEW: number;
    readonly DIMMED: number;
    readonly DRAGGING: number;
    readonly SNAP_TARGET: number;
    /** On a hover path to the selection (highlight.paths). */
    readonly PATH: number;
};
declare const EdgeFlag: {
    readonly SELECTED: number;
    readonly HIDDEN: number;
    readonly DIRECTED: number;
    readonly HIGHLIGHT: number;
    readonly DEAD: number;
    readonly HOVERED: number;
    readonly NEW: number;
    readonly DIMMED: number;
    /** On a hover path to the selection (highlight.paths). */
    readonly PATH: number;
};
declare const HEAT_SHIFT = 24;
declare const HEAT_MASK: number;
/** Bit set on IDs written to the pick target for edges. Node ids are raw slots. */
declare const PICK_EDGE_BIT = 2147483648;
/** Value in the pick target meaning "nothing". */
declare const PICK_NONE = 4294967295;
interface NodeColumns {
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
interface EdgeColumns {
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
type NodeColumnName = keyof NodeColumns;
type EdgeColumnName = keyof EdgeColumns;
interface DirtyRange {
    /** inclusive slot */
    start: number;
    /** exclusive slot */
    end: number;
}
/** Returned by GraphStore.takeDirty(); ranges are in slots, coalesced. */
interface DirtySet {
    nodes: Partial<Record<NodeColumnName, DirtyRange[]>>;
    edges: Partial<Record<EdgeColumnName, DirtyRange[]>>;
    /** Columns were reallocated (capacity growth or compaction): re-create GPU buffers and upload fully. */
    nodesGrown: boolean;
    edgesGrown: boolean;
    /** Edges added/removed (adjacency changed). */
    topologyChanged: boolean;
}
interface CSR {
    /** length nodeHighWater + 1 */
    offsets: Uint32Array;
    /** neighbor node slots */
    neighbors: Uint32Array;
    /** edge slot for each neighbor entry */
    edges: Uint32Array;
}
interface Adjacency {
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
type IdList = readonly NodeId[] | Uint32Array | Int32Array | Float64Array;
interface AddNodesCommand {
    type: 'addNodes';
    ids: IdList;
    /** stride 3 (x, y, z). z ignored in 2D. Missing => placed near neighbors / center. */
    position?: Float32Array;
    color?: Uint32Array;
    size?: Float32Array;
    attrs?: Record<string, ArrayLike<unknown>>;
}
interface AddEdgesCommand {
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
interface RemoveCommand {
    type: 'remove';
    nodeIds?: IdList;
    edgeIds?: readonly EdgeId[] | Uint32Array;
}
interface SetAttrsCommand {
    type: 'setAttrs';
    target: 'node' | 'edge';
    /** A built-in column name (color, size, width, ...) or a user attribute column. */
    column: string;
    ids: IdList | readonly EdgeId[];
    values: ArrayLike<unknown>;
}
interface MoveCommand {
    type: 'move';
    ids: IdList;
    /** stride 3 */
    positions: Float32Array;
}
interface PinCommand {
    type: 'pin';
    ids: IdList;
    pinned: boolean;
}
type Command = AddNodesCommand | AddEdgesCommand | RemoveCommand | SetAttrsCommand | MoveCommand | PinCommand;
/** Change event op, user-ID based (what useGraphChanges receives). */
type ChangeOp = {
    type: 'addNodes';
    ids: NodeId[]; /** ids added without an explicit position (layout places them near neighbours) */
    unplaced?: NodeId[];
} | {
    type: 'addEdges';
    ids: EdgeId[];
} | {
    type: 'remove';
    nodeIds: NodeId[];
    edgeIds: EdgeId[];
} | {
    type: 'setAttrs';
    target: 'node' | 'edge';
    column: string;
    ids: (NodeId | EdgeId)[];
} | {
    type: 'move';
    ids: NodeId[];
} | {
    type: 'pin';
    ids: NodeId[];
    pinned: boolean;
};
interface ChangeBatch {
    ops: ChangeOp[];
    /** 'apply' for new edits, 'undo' / 'redo' for history replays. */
    source: 'apply' | 'undo' | 'redo';
    /** Monotonic store version after this batch. */
    version: number;
}
interface History {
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
interface GraphStoreInit {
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
    capacity?: {
        nodes?: number;
        edges?: number;
    };
    dims?: Dims;
    history?: {
        maxSteps?: number;
        maxBytes?: number;
    };
    defaults?: {
        nodeColor?: number;
        nodeSize?: number;
        edgeColor?: number;
        edgeWidth?: number;
    };
}
interface GraphStore {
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
    slotOf(id: NodeId): number;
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
interface ForceParams {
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
interface LayoutOptions extends Partial<ForceParams> {
    type: 'force' | 'none';
    multilevel?: boolean;
    incremental?: {
        hops?: number;
        alpha?: number;
    };
    /** 'auto' = gpu if available, else worker cpu */
    backend?: 'auto' | 'gpu' | 'cpu';
}
interface LayoutEngine {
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
type RenderMode = '2d' | '3d';
type QualityPreset = 'low' | 'medium' | 'high' | 'ultra' | 'auto';
type BackendKind = 'webgpu' | 'webgl2';
interface NodeStyle {
    shading?: 'studio' | 'matcap' | 'flat' | 'pbr';
    ao?: boolean;
    outline?: {
        width?: number;
        color?: number;
    } | false;
    rim?: number;
    sizeScale?: number;
    /** min screen radius in px */
    minPx?: number;
}
interface EdgeStyle {
    curve?: number;
    arrows?: 'auto' | 'always' | 'never';
    opacity?: number;
    widthPx?: number;
    gradient?: boolean;
}
interface HighlightOptions {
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
interface LabelOptions {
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
interface EditingOptions {
    enabled?: boolean;
    addNodeOn?: 'dblclick-empty' | 'click-empty' | 'none';
    connectOn?: 'drag-from-node' | 'none';
    connectModifier?: 'alt' | 'shift' | 'meta' | 'ctrl' | 'none';
    connectToNew?: boolean;
    deleteKeys?: string[];
    isValidConnection?: (src: NodeId, dst: NodeId) => boolean;
    onBeforeDelete?: (sel: {
        nodes: NodeId[];
        edges: EdgeId[];
    }) => boolean | Promise<boolean>;
    createNode?: (at: [number, number, number]) => {
        id: NodeId;
        position?: [number, number, number];
        color?: number;
        size?: number;
    };
    keepPinOnRelease?: boolean;
}
interface PointerHit {
    kind: 'node' | 'edge' | 'none';
    id?: NodeId | EdgeId;
    slot?: number;
    /** world-space point on the camera-facing plane through the orbit target */
    world: [number, number, number];
    screen: [number, number];
}
interface GraphEvent extends PointerHit {
    originalEvent?: {
        button: number;
        shiftKey: boolean;
        altKey: boolean;
        ctrlKey: boolean;
        metaKey: boolean;
    };
}
interface CameraState {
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

interface GeneratedGraph {
    nodes: Float32Array;
    edges: Uint32Array;
    init: GraphStoreInit;
}
/** O(n + E) BA generation using the repeated-endpoint sampling list. */
declare function barabasiAlbert(nodeCount: number, m?: number, seed?: number): GeneratedGraph;
declare function grid3d(width: number, height?: number, depth?: number): GeneratedGraph;
/** RGG generation with uniform-grid hashing; expected O(n + E). */
declare function randomGeometric(nodeCount: number, radius?: number, seed?: number): GeneratedGraph;
/** R-MAT/Graph500 generator. */
declare function rmat(scale: number, edgeCount: number, seed?: number, a?: number, b?: number, c?: number): GeneratedGraph;
declare const rgg: typeof randomGeometric;

/** What the adjacency needs to read from the store (columns may be reallocated: read through getters). */
interface AdjacencySource {
    readonly nodeHighWater: number;
    readonly edgeHighWater: number;
    readonly edgeCount: number;
    readonly nodes: {
        flags: Uint32Array;
    };
    readonly edges: {
        src: Uint32Array;
        dst: Uint32Array;
        flags: Uint32Array;
    };
}
/**
 * Undirected adjacency = base CSR + delta log (spec "Adjacency under edits").
 *
 * - The base CSR (offsets / neighbors / edge slots, both directions) is built in O(N + E).
 * - Added edges go to per-node delta lists. Removed edges need no tombstones: every entry is
 *   validated against the live edge columns (edge not DEAD and its endpoints still match), which
 *   also makes reused edge slots safe.
 * - When the delta exceeds `rebuildFraction` of the edge count the CSR is rebuilt lazily on the next
 *   query.
 *
 * The store calls: edgesAdded(slots), edgesRemoved(count), nodesChanged(), invalidate().
 */
declare class DeltaAdjacency implements Adjacency {
    private s;
    version: number;
    rebuildFraction: number;
    private base;
    private baseValid;
    private delta;
    /** edge slots (re)added since the base build: base entries for them are stale */
    private deltaEdges;
    private deltaAdds;
    private deltaRemoves;
    rebuilds: number;
    constructor(s: AdjacencySource);
    edgesAdded(slots: ArrayLike<number>): void;
    edgesRemoved(count: number): void;
    /** Node flags changed (deaths/revivals): entries are validated on read, just bump the version. */
    nodesChanged(): void;
    /** Slots were remapped (compaction, bulk restore): rebuild from scratch on next query. */
    invalidate(): void;
    private push;
    private ensure;
    private build;
    /** Is (slot -> nb via edge e) still a live adjacency? */
    private valid;
    forEachNeighbor(slot: number, fn: (neighborSlot: number, edgeSlot: number) => void): void;
    degree(slot: number): number;
    kHop(seeds: ArrayLike<number>, k: number): Uint32Array;
    baseCSR(): CSR;
    csr(): CSR;
    deltaSize(): number;
}

declare function createGraphStore(init?: GraphStoreInit): GraphStore;

/** Minimal column-major mat4 / vec3 helpers (WebGPU clip-space z in [0,1]). */
type Mat4 = Float32Array;
type Vec3 = [number, number, number];
declare const mat4: {
    create(): Mat4;
    multiply(out: Mat4, a: Mat4, b: Mat4): Mat4;
    /** Right-handed perspective, depth range [0,1] (WebGPU). Reversed-Z is not used. */
    perspective(out: Mat4, fovY: number, aspect: number, near: number, far: number): Mat4;
    /** Right-handed ortho, depth [0,1]. */
    ortho(out: Mat4, l: number, r: number, b: number, t: number, near: number, far: number): Mat4;
    lookAt(out: Mat4, eye: Vec3, target: Vec3, up: Vec3): Mat4;
    invert(out: Mat4, m: Mat4): Mat4 | null;
    transformPoint(m: Mat4, p: Vec3): [number, number, number, number];
};
declare const vec3: {
    sub: (a: Vec3, b: Vec3) => Vec3;
    add: (a: Vec3, b: Vec3) => Vec3;
    scale: (a: Vec3, s: number) => Vec3;
    dot: (a: Vec3, b: Vec3) => number;
    cross: (a: Vec3, b: Vec3) => Vec3;
    len: (a: Vec3) => number;
    norm: (a: Vec3) => Vec3;
    lerp: (a: Vec3, b: Vec3, t: number) => Vec3;
};

interface CameraMatrices {
    view: Mat4;
    proj: Mat4;
    viewProj: Mat4;
    invViewProj: Mat4;
    eye: Vec3;
    ortho: boolean;
    near: number;
    far: number;
}
/**
 * Orbit (3D) / pan-zoom (2D) camera with inertia and tweened transitions.
 * 2D mode uses an orthographic projection looking down -Z; `zoom` = pixels per world unit.
 * 3D mode orbits `target` at `distance` with yaw/pitch. Trackball = orbit without pitch clamp.
 */
declare class Camera {
    state: CameraState;
    width: number;
    height: number;
    controller: 'orbit' | 'trackball' | 'panzoom';
    /** inertia velocities */
    private vYaw;
    private vPitch;
    private vPan;
    private tween;
    private listeners;
    damping: number;
    setViewport(w: number, h: number): void;
    get mode(): RenderMode;
    setMode(mode: RenderMode): void;
    subscribe(fn: () => void): () => boolean;
    private emit;
    serialize(): CameraState;
    restore(s: Partial<CameraState>): void;
    rotate(dxPx: number, dyPx: number): void;
    private applyRotate;
    pan(dxPx: number, dyPx: number): void;
    private applyPan;
    /** Zoom toward a screen point (px from top-left). factor > 1 zooms in. */
    zoomAt(factor: number, sx?: number, sy?: number): void;
    /** Called every frame. Returns true while the camera is moving. */
    update(now: number): boolean;
    dragging: boolean;
    stopInertia(): void;
    /** Fit an axis-aligned box (or sphere). */
    fit(min: Vec3, max: Vec3, opts?: {
        duration?: number;
        padding?: number;
    }): void;
    animateTo(to: Partial<CameraState>, duration?: number): void;
    basis(): {
        fwd: Vec3;
        right: Vec3;
        up: Vec3;
    };
    eye(): Vec3;
    worldPerPixel(): number;
    matrices(sceneRadius?: number): CameraMatrices;
    screenToWorld2D(sx: number, sy: number): Vec3;
    /** Point under the cursor on the camera-facing plane through `through` (default: orbit target). */
    screenToWorldOnFocalPlane(sx: number, sy: number, through?: Vec3): Vec3;
    /** Project a world point to screen px. Returns [x, y, depth01, w]. */
    project(p: Vec3, m?: CameraMatrices): [number, number, number, number];
}

/** Fully-resolved render settings (what the backend reads each frame). */
interface RenderSettings {
    mode: RenderMode;
    background: [number, number, number];
    accent: [number, number, number];
    sizeScale: number;
    minPx: number;
    shading: 'studio' | 'flat' | 'matcap' | 'pbr';
    rim: number;
    ao: boolean;
    aoStrength: number;
    aoRadius: number;
    outline: boolean;
    outlineWidth: number;
    outlineStrength: number;
    fog: boolean;
    fogStrength: number;
    bloom: number;
    exposure: number;
    tonemap: 'aces' | 'agx' | 'none';
    edgeOpacity: number;
    edgeWidthScale: number;
    edgeCurve: number;
    arrows: boolean;
    edgeGradient: boolean;
    dimAlpha: number;
    highlightActive: boolean;
    /** highlight.hoverEdge === 'soft'. */
    hoverEdgeSoft: boolean;
    hoverEdgeStrength: number;
    pathColor: [number, number, number];
    renderScale: number;
    newDuration: number;
    /** density-splat sub-3px edges when the graph has > 1.5M edges (T39) */
    edgeSplat: boolean;
}
declare const QUALITY_PRESETS: Record<Exclude<QualityPreset, 'auto'>, Partial<RenderSettings>>;
declare function defaultSettings(): RenderSettings;
declare function applyStyle(s: RenderSettings, o: {
    nodeStyle?: NodeStyle;
    edgeStyle?: EdgeStyle;
    highlight?: HighlightOptions;
    quality?: QualityPreset;
    mode?: RenderMode;
}): RenderSettings;
/** Pack an sRGB color (0..1 floats or 0..255 ints) into RGBA8 little-endian u32. */
declare function packColor(r: number, g: number, b: number, a?: number): number;
declare function parseColor(css: string | number): number;
/** Perceptually-uniform-ish categorical palette (Okabe-Ito + extras), RGBA8 packed. */
declare const PALETTE: number[];

interface FrameInput {
    matrices: CameraMatrices;
    settings: RenderSettings;
    timeSec: number;
    /** world-space scene radius (fog, depth range) */
    sceneRadius: number;
    /** edit preview line: source slot -> world point (or snap slot) */
    preview?: {
        srcSlot: number;
        to: [number, number, number];
        snapSlot: number;
    } | null;
    /** visual-only position overrides during gestures (F22) */
    overrides?: Map<number, [number, number, number]> | null;
}
interface FrameStats {
    visibleNodes: number;
    visibleEdges: number;
    gpuMs: number | null;
    passMs: Record<string, number>;
}
interface LabelQuad {
    /** screen px of the quad's top-left */
    x: number;
    y: number;
    w: number;
    h: number;
    /** atlas rect in px */
    u: number;
    v: number;
    alpha: number;
}
interface RenderBackend {
    readonly kind: BackendKind;
    readonly stats: FrameStats;
    resize(cssW: number, cssH: number, dpr: number): void;
    /** Apply store changes (dirty ranges / growth). Called once per frame before render. */
    sync(store: GraphStore, dirty: DirtySet, birth: Float32Array): void;
    render(f: FrameInput): void;
    /** Read the pick target around (x,y) css px. Resolves raw pick value (slot | PICK_EDGE_BIT, or PICK_NONE). */
    pick(x: number, y: number, radiusPx?: number): Promise<number>;
    /** Select live nodes whose projected center is inside the screen-space polygon (css px). */
    lasso(poly: Float32Array, matrices: CameraMatrices): Promise<Uint32Array>;
    /** Read node positions back from the GPU (layout results). Null if CPU store is authoritative. */
    readPositions?(): Promise<Float32Array | null>;
    /** Label atlas upload + quads for this frame. */
    setLabels?(atlas: ImageBitmap | OffscreenCanvas | HTMLCanvasElement | null, atlasVersion: number, quads: LabelQuad[]): void;
    /** Render one frame at `scale`× and return PNG-able pixels. */
    screenshot?(scale: number, f: FrameInput): Promise<ImageData | {
        width: number;
        height: number;
        data: Uint8ClampedArray;
    }>;
    onDeviceLost?: (reason: string) => void;
    dispose(): void;
}

declare class Emitter<E extends Record<string, unknown>> {
    private map;
    on<K extends keyof E>(type: K, fn: (e: E[K]) => void): () => void;
    emit<K extends keyof E>(type: K, e: E[K]): void;
    clear(): void;
}

/**
 * One state machine for every pointer/keyboard gesture (spec core/edit, T28).
 * Each editing gesture ends in exactly one store.apply() batch => one undo step.
 */
declare class EditController {
    private view;
    private opts;
    private state;
    private el;
    private armedKeys;
    private off;
    private pointers;
    private pinchDist;
    constructor(view: GraphView);
    get active(): boolean;
    get dragging(): boolean;
    setOptions(o: EditingOptions): void;
    attach(el: HTMLCanvasElement): void;
    detach(): void;
    private xy;
    private modifierHeld;
    private down;
    private move;
    private begin;
    private startDrag;
    private dragTo;
    private up;
    private cancel;
    private click;
    private commitDrag;
    private restoreDrag;
    private clearConnect;
    private commitConnect;
    private makeNode;
    addNodeAt(x: number, y: number): NodeId;
    private dblclick;
    private contextmenu;
    private wheel;
    private key;
    deleteSelection(): Promise<void>;
    drawOverlay(): void;
}

/**
 * quality="auto" governor (spec T17): a PI controller on frame time steps knobs in order
 * (SSAO -> bloom -> outlines -> labels -> render scale 0.75x) and reverses them with headroom.
 */
declare class QualityGovernor {
    enabled: boolean;
    targetMs: number;
    /** 0 = full quality, higher = more degraded */
    level: number;
    readonly maxLevel = 5;
    private ema;
    private integral;
    private lastChange;
    private samples;
    layoutBudgetMs: number;
    sample(frameMs: number, dtMs: number): void;
    get frameMs(): number;
    apply(s: RenderSettings): RenderSettings;
    /** labels budget multiplier */
    get labelScale(): 1 | 0.5;
}

/**
 * Browser-rasterized labels (spec F6 / T26-T27) drawn on a 2D overlay canvas:
 * full Unicode shaping and page fonts. Candidates = top-K by priority + important nodes.
 * Greedy priority placement on a uniform grid (Mapbox-style), reruns at most every 100 ms
 * or when the camera stops; labels fade in/out over 150 ms.
 */
declare class LabelLayer {
    private view;
    private opts;
    private placed;
    private order;
    private orderVersion;
    private lastCollide;
    private lastCamKey;
    private widthCache;
    private lastT;
    animating: boolean;
    private w;
    private h;
    private dpr;
    constructor(view: GraphView, o: LabelOptions);
    setOptions(o: LabelOptions): void;
    resize(w: number, h: number, dpr: number): void;
    private text;
    private orderTime;
    /**
     * Priority candidates (descending), rebuilt lazily: at most every 2 s after store changes, in O(n)
     * (sample a threshold for the top K, sort only the survivors) so edits at 1M never cause a long task.
     */
    private ensureOrder;
    private measure;
    render(m: CameraMatrices, _s: RenderSettings): void;
    private collide;
    /** For screenshots: draw current labels into another 2D context at a scale. */
    drawInto(ctx: CanvasRenderingContext2D, scale: number): void;
    dispose(): void;
}

interface GraphViewOptions {
    mode?: RenderMode;
    quality?: QualityPreset;
    backend?: 'auto' | BackendKind;
    nodeStyle?: NodeStyle;
    edgeStyle?: EdgeStyle;
    highlight?: HighlightOptions;
    labels?: LabelOptions | false;
    editing?: EditingOptions | false;
    layout?: LayoutOptions;
    background?: string;
    accent?: string;
    camera?: Partial<CameraState> & {
        controller?: 'orbit' | 'trackball' | 'panzoom';
    };
    /** Factory for the layout engine (from @topo-graph/core/layout). Kept injectable so the layout code tree-shakes away. */
    createLayout?: (store: GraphStore, opts: LayoutOptions, gpu?: {
        backend: RenderBackend;
    }) => LayoutEngine;
    /** Called when WebGPU is lost and we fall back to WebGL2. */
    onFallback?: (reason: string) => void;
    onError?: (err: Error) => void;
    pixelRatio?: number;
    /** Render every frame even when nothing changed (benchmarks). */
    continuous?: boolean;
}
interface GraphViewEvents extends Record<string, unknown> {
    nodeClick: GraphEvent;
    nodeDoubleClick: GraphEvent;
    nodeContextMenu: GraphEvent;
    edgeClick: GraphEvent;
    edgeContextMenu: GraphEvent;
    backgroundClick: GraphEvent;
    backgroundContextMenu: GraphEvent;
    hover: GraphEvent;
    selectionChange: {
        nodes: NodeId[];
        edges: EdgeId[];
    };
    camera: CameraState;
    frame: {
        dt: number;
        frameMs: number;
    };
    ready: {
        backend: BackendKind;
    };
    fallback: {
        reason: string;
    };
}
/**
 * The engine: owns camera, backend, frame loop, selection/highlight, input and editing.
 * The store stays the source of truth; the view only reads it (and writes through store.apply()).
 */
declare class GraphView {
    readonly canvas: HTMLCanvasElement;
    readonly store: GraphStore;
    opts: GraphViewOptions;
    readonly events: Emitter<GraphViewEvents>;
    readonly camera: Camera;
    backend: RenderBackend;
    layout: LayoutEngine | null;
    settings: RenderSettings;
    readonly edit: EditController;
    readonly governor: QualityGovernor;
    labels: LabelLayer | null;
    /** 2D canvas over the GPU canvas: labels, lasso, edit preview. */
    overlay: {
        canvas: HTMLCanvasElement;
        ctx: CanvasRenderingContext2D;
        dpr: number;
    } | null;
    /** Selected slots (nodes / edges). */
    readonly selectedNodes: Set<number>;
    readonly selectedEdges: Set<number>;
    hovered: {
        kind: 'node' | 'edge' | 'none';
        slot: number;
    };
    /** Renderer-owned per-slot birth time (sec) for pop-in animation. */
    private birth;
    private raf;
    private running;
    private lastT;
    private dirtyFrame;
    private sceneBox;
    private sceneBoxVersion;
    private sceneBoxTime;
    private unsub;
    private highlightSlots;
    private pathSlots;
    private newSlots;
    private hoverPickPending;
    private lastPointer;
    private overrides;
    private preview;
    private resizeObs;
    private startTime;
    private disposed;
    private positionReadbackT;
    private constructor();
    static create(canvas: HTMLCanvasElement, store: GraphStore, opts?: GraphViewOptions): Promise<GraphView>;
    private init;
    setOptions(o: Partial<GraphViewOptions>): void;
    setLayout(opts: LayoutOptions): void;
    /**
     * Animated 2D <-> 3D switch (T25). The 3D camera at yaw=0, pitch=0 looks down -Z exactly like the
     * 2D ortho camera, so we tween to that pose, then swap projections (or the reverse).
     */
    setMode(mode: RenderMode, duration?: number): void;
    private modeSwitch;
    private posAnim;
    /**
     * Animate node positions to `target` (stride 4, slot order, length >= 4*nodeHighWater) with easing.
     * Used for relayout results (layered plugin, precomputed swaps). Visual + store update; the final
     * positions are written without an undo step unless `undoable`.
     */
    animatePositions(target: Float32Array, duration?: number, undoable?: boolean): void;
    private stepPosAnim;
    start(): void;
    stop(): void;
    invalidate(): void;
    private frame;
    /** Governor-adjusted settings; bloom only runs when something is emphasized. */
    private effectiveSettings;
    private ensureBirth;
    private onStoreChange;
    private expireNew;
    resize(): void;
    private createOverlay;
    /** Bounding box from a strided sample of positions (cheap at 1M). */
    updateSceneBox(force: boolean): void;
    private avgNodeSize;
    get bounds(): {
        min: Vec3;
        max: Vec3;
        radius: number;
    };
    fitAll(duration?: number): void;
    fit(ids: NodeId[], duration?: number): void;
    pickAt(x: number, y: number, touch?: boolean): Promise<GraphEvent>;
    hitFromRaw(raw: number, x: number, y: number): GraphEvent;
    /** Hover tracking: at most one pick in flight (1–2 frames latency, spec P7). */
    pointerMoved(x: number, y: number, touch?: boolean): void;
    pointerLeft(): void;
    setHovered(hit: GraphEvent): void;
    select(nodeSlots: Iterable<number>, edgeSlots?: Iterable<number>, mode?: 'replace' | 'add' | 'toggle'): void;
    selectIds(nodeIds: NodeId[], edgeIds?: EdgeId[], mode?: 'replace' | 'add' | 'toggle'): void;
    selection(): {
        nodes: NodeId[];
        edges: EdgeId[];
    };
    lassoSelect(polyCss: [number, number][], mode?: 'replace' | 'add'): Promise<Uint32Array<ArrayBufferLike>>;
    /** k-hop highlight from hovered/selected nodes (spec F13, P8). */
    refreshHighlight(): void;
    /** Hover paths (highlight.paths): shortest paths from the hovered node to the selection. */
    private refreshPaths;
    setOverrides(ov: Map<number, [number, number, number]> | null): void;
    setPreview(p: FrameInput['preview']): void;
    screenshot(scale?: number): Promise<Blob | null>;
    private handleDeviceLost;
    dispose(): void;
}
declare function createBackend(canvas: HTMLCanvasElement | OffscreenCanvas, want: 'auto' | BackendKind): Promise<RenderBackend>;

interface GraphApi {
    readonly store: GraphStore | null;
    readonly view: GraphView | null;
    addNodes(a: {
        ids: IdList;
        position?: Float32Array | number[];
        color?: Uint32Array | number[];
        size?: Float32Array | number[];
        attrs?: Record<string, ArrayLike<unknown>>;
    }): void;
    addEdges(a: {
        source: IdList;
        target: IdList;
        ids?: EdgeId[];
        color?: Uint32Array | number[];
        width?: Float32Array | number[];
        directed?: boolean;
    }): void;
    remove(a: {
        nodeIds?: IdList;
        edgeIds?: EdgeId[];
    }): void;
    connect(src: NodeId, dst: NodeId): void;
    setAttrs(column: string, ids: IdList, values: ArrayLike<unknown>, target?: 'node' | 'edge'): void;
    move(ids: IdList, positions: Float32Array | number[]): void;
    pin(ids: IdList, pinned?: boolean): void;
    relayout(opts?: {
        scope: 'all' | NodeId[];
    }): void;
    undo(): boolean;
    redo(): boolean;
    transaction<T>(fn: () => T): T;
    /** mask[slot-order of ids] => visible; pass null to clear. Nodes not listed keep their state. */
    setFilter(filter: ((id: NodeId, slot: number) => boolean) | {
        ids: NodeId[];
        visible: boolean;
    } | null): void;
    select(nodeIds: NodeId[], edgeIds?: EdgeId[], mode?: 'replace' | 'add' | 'toggle'): void;
    selection(): {
        nodes: NodeId[];
        edges: EdgeId[];
    };
    focus(id: NodeId): void;
    setMode(mode: RenderMode): void;
    camera: {
        fit(ids?: NodeId[], duration?: number): void;
        get(): CameraState | null;
        set(s: Partial<CameraState>, duration?: number): void;
    };
    screenshot(opts?: {
        scale?: number;
    }): Promise<Blob | null>;
    /** SVG of the selected subgraph (2D/3D projected), capped at 10k elements. */
    exportSVG(opts?: {
        selectionOnly?: boolean;
        maxElements?: number;
    }): string;
    /** Internal: bind to a view (done by GraphCanvas / mount). */
    _bind(view: GraphView | null): void;
}
/** Imperative API. Every mutation goes through store.apply() (batched, undoable, evented). */
declare function createGraphApi(view?: GraphView | null): GraphApi;

interface MountResult {
    view: GraphView;
    api: GraphApi;
    canvas: HTMLCanvasElement;
    dispose(): void;
}
/**
 * Framework-agnostic entry: create a canvas inside `element` and start rendering `store`.
 * Vue / Svelte / web-component wrappers (M7) are thin layers over this.
 */
declare function mount(element: HTMLElement, store: GraphStore, options?: GraphViewOptions): Promise<MountResult>;

/**
 * Apache Arrow ingest (spec F2). Duck-typed against apache-arrow's Table (getChild(name).toArray(),
 * numRows) so `apache-arrow` stays an optional peer dependency. Numeric columns are used zero-copy
 * when their type already matches (Float32 positions, Uint32 ids / endpoints).
 */
interface ArrowLikeTable {
    numRows: number;
    getChild(name: string): {
        toArray(): ArrayLike<unknown>;
    } | null;
}
interface ArrowMapping {
    id?: string;
    source?: string;
    target?: string;
    x?: string;
    y?: string;
    z?: string;
    color?: string;
    size?: string;
    label?: string;
    /** extra node attribute columns to carry over */
    attrs?: string[];
}
/**
 * Build a store from Arrow tables. Pass a nodes table and an edges table, or a single edges table
 * (node ids are then inferred from the endpoints).
 */
declare function graphStoreFromArrow(tables: {
    nodes?: ArrowLikeTable;
    edges?: ArrowLikeTable;
} | ArrowLikeTable, m?: ArrowMapping, extra?: Omit<GraphStoreInit, 'nodes' | 'edges'>): GraphStore;

/**
 * SVG export of the selected subgraph (or the visible graph) in screen space (spec F16).
 * Capped at `maxElements` (default 10k nodes + edges); throws above it.
 */
declare function exportSVG(view: GraphView, opts?: {
    selectionOnly?: boolean;
    maxElements?: number;
    labels?: boolean;
}): string;

/**
 * `<graph-canvas>` custom element over mount() (spec T41). Framework-free usage:
 *
 *   import { defineGraphCanvasElement } from '@topo-graph/core';
 *   defineGraphCanvasElement();
 *   const el = document.querySelector('graph-canvas');
 *   el.options = { mode: '3d' };
 *   el.store = createGraphStore({...});
 *
 * Attributes: mode ("2d" | "3d"), quality. Events: "ready" (detail: MountResult), plus every
 * GraphView event re-dispatched as a DOM CustomEvent ("nodeClick", "selectionChange", ...).
 */
declare function defineGraphCanvasElement(tag?: string): void;

/** React Flow-shaped objects for small graphs (< ~10k nodes). */
interface FlowNode<D = unknown> {
    id: string;
    position: {
        x: number;
        y: number;
        z?: number;
    };
    data?: D & {
        label?: string;
    };
    color?: string;
    size?: number;
    selected?: boolean;
}
interface FlowEdge {
    id: string;
    source: string;
    target: string;
    color?: string;
    width?: number;
    directed?: boolean;
}
type NodeChange = {
    type: 'add';
    item: FlowNode;
} | {
    type: 'remove';
    id: string;
} | {
    type: 'position';
    id: string;
    position: {
        x: number;
        y: number;
        z?: number;
    };
} | {
    type: 'select';
    id: string;
    selected: boolean;
};
type EdgeChange = {
    type: 'add';
    item: FlowEdge;
} | {
    type: 'remove';
    id: string;
};
interface Connection {
    source: string;
    target: string;
}
interface ControlledProps {
    nodes?: FlowNode[];
    edges?: FlowEdge[];
    onNodesChange?: (changes: NodeChange[]) => void;
    onEdgesChange?: (changes: EdgeChange[]) => void;
    onConnect?: (c: Connection) => void;
}
declare function applyNodeChanges(changes: NodeChange[], nodes: FlowNode[]): FlowNode[];
declare function applyEdgeChanges(changes: EdgeChange[], edges: FlowEdge[]): FlowEdge[];
declare function addEdge(c: Connection | FlowEdge, edges: FlowEdge[]): FlowEdge[];

interface OverlayNode {
    id: NodeId;
    slot: number;
    /** projected radius in css px */
    radiusPx: number;
}
interface OverlayOptions {
    /** max simultaneous React overlays (default 200) */
    max?: number;
    /** min projected radius (px) before a node gets an overlay (default 18) */
    minRadiusPx?: number;
    render: (node: OverlayNode) => ReactNode;
}
/**
 * HTML overlay (spec F19 / T31): real React components for a bounded set of nodes
 * (selected, pinned, then nearest the camera above a min screen size).
 * Membership is recomputed at most every 150 ms; positions update every frame via CSS transforms
 * without React re-renders. Below the min size the impostor shows instead (LOD handoff).
 */
declare function OverlayLayer({ view, options }: {
    view: GraphView;
    options: OverlayOptions;
}): react.JSX.Element;

interface GraphCanvasProps extends ControlledProps {
    store?: GraphStore;
    mode?: RenderMode;
    quality?: QualityPreset;
    backend?: 'auto' | BackendKind;
    layout?: LayoutOptions;
    nodeStyle?: NodeStyle;
    edgeStyle?: EdgeStyle;
    labels?: LabelOptions | false;
    highlight?: HighlightOptions;
    editing?: EditingOptions | false;
    overlay?: OverlayOptions;
    background?: string;
    accent?: string;
    /** Accepted for API compatibility; rendering runs on the main thread with a time-sliced scheduler when worker rendering is unavailable. */
    renderInWorker?: boolean;
    apiRef?: GraphApi | {
        current: GraphApi | null;
    };
    className?: string;
    style?: CSSProperties;
    children?: ReactNode;
    onNodeClick?: (e: GraphEvent) => void;
    onNodeDoubleClick?: (e: GraphEvent) => void;
    onNodeContextMenu?: (e: GraphEvent) => void;
    onEdgeClick?: (e: GraphEvent) => void;
    onEdgeContextMenu?: (e: GraphEvent) => void;
    onBackgroundClick?: (e: GraphEvent) => void;
    onHover?: (e: GraphEvent) => void;
    onSelectionChange?: (sel: {
        nodes: NodeId[];
        edges: EdgeId[];
    }) => void;
    onReady?: (api: GraphApi) => void;
    onError?: (e: Error) => void;
    onFallback?: (reason: string) => void;
}
/**
 * <GraphCanvas>: creates the renderer once (StrictMode-safe idempotent init/dispose) and syncs props
 * by identity. Heavy arrays never pass through React state; the store is the source of truth.
 */
declare function GraphCanvas(props: GraphCanvasProps): react.JSX.Element;

/** Stable imperative API object; pass it to <GraphCanvas apiRef={api}>. */
declare function useGraphApi(): GraphApi;
/** Subscribe to compact change batches (persistence, sync). Never receives arrays of the whole graph. */
declare function useGraphChanges(store: GraphStore | null | undefined, cb: (batch: ChangeBatch) => void): void;
/** Undo/redo availability (and actions) for toolbars. */
declare function useHistory(store: GraphStore | null | undefined): {
    canUndo: boolean;
    canRedo: boolean;
    undo: () => boolean | undefined;
    redo: () => boolean | undefined;
};
declare function useSelection(api: GraphApi): {
    nodes: NodeId[];
    edges: EdgeId[];
};
declare function useHovered(api: GraphApi): GraphEvent | null;
/** Camera state, throttled to animation frames. */
declare function useCamera(api: GraphApi): CameraState | null;

export { type AddEdgesCommand, type AddNodesCommand, type Adjacency, type ArrowLikeTable, type ArrowMapping, type BackendKind, type CSR, Camera, type CameraMatrices, type CameraState, type ChangeBatch, type ChangeOp, type Command, type Connection, DeltaAdjacency, type Dims, type DirtyRange, type DirtySet, type EdgeChange, type EdgeColumnName, type EdgeColumns, EdgeFlag, type EdgeId, type EdgeStyle, type EditingOptions, type FlowEdge, type FlowNode, type ForceParams, type FrameInput, type FrameStats, type GeneratedGraph, type GraphApi, GraphCanvas, type GraphCanvasProps, type GraphEvent, type GraphStore, type GraphStoreInit, GraphView, type GraphViewEvents, type GraphViewOptions, HEAT_MASK, HEAT_SHIFT, type HighlightOptions, type History, type IdList, type LabelOptions, type LayoutEngine, type LayoutOptions, type Mat4, type MountResult, type MoveCommand, type NodeChange, type NodeColumnName, type NodeColumns, NodeFlag, type NodeId, type NodeStyle, OverlayLayer, type OverlayNode, type OverlayOptions, PALETTE, PICK_EDGE_BIT, PICK_NONE, type PinCommand, type PointerHit, QUALITY_PRESETS, QualityGovernor, type QualityPreset, type RemoveCommand, type RenderBackend, type RenderMode, type RenderSettings, type SetAttrsCommand, type Vec3, addEdge, applyEdgeChanges, applyNodeChanges, applyStyle, barabasiAlbert, createBackend, createGraphApi, createGraphStore, defaultSettings, defineGraphCanvasElement, exportSVG, graphStoreFromArrow, grid3d, mat4, mount, packColor, parseColor, randomGeometric, rgg, rmat, useCamera, useGraphApi, useGraphChanges, useHistory, useHovered, useSelection, vec3 };
