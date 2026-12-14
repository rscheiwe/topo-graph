import { Camera } from './camera/camera';
import type { Vec3 } from './camera/math';
import type { FrameInput, RenderBackend } from './render/backend';
import { applyStyle, defaultSettings, type RenderSettings } from './render/settings';
import {
  EdgeFlag,
  NodeFlag,
  PICK_EDGE_BIT,
  PICK_NONE,
  type BackendKind,
  type CameraState,
  type EdgeId,
  type EdgeStyle,
  type EditingOptions,
  type GraphEvent,
  type GraphStore,
  type HighlightOptions,
  type LabelOptions,
  type LayoutEngine,
  type LayoutOptions,
  type NodeId,
  type NodeStyle,
  type QualityPreset,
  type RenderMode,
} from './types';
import { Emitter } from './util/emitter';
import { EditController } from './edit/controller';
import { QualityGovernor } from './quality/governor';
import { LabelLayer } from './labels/layer';
import { shortestPathsTo } from './highlight/paths';

export interface GraphViewOptions {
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
  camera?: Partial<CameraState> & { controller?: 'orbit' | 'trackball' | 'panzoom' };
  /** Factory for the layout engine (from @topo-graph/core/layout). Kept injectable so the layout code tree-shakes away. */
  createLayout?: (store: GraphStore, opts: LayoutOptions, gpu?: { backend: RenderBackend }) => LayoutEngine;
  /** Called when WebGPU is lost and we fall back to WebGL2. */
  onFallback?: (reason: string) => void;
  onError?: (err: Error) => void;
  pixelRatio?: number;
  /** Render every frame even when nothing changed (benchmarks). */
  continuous?: boolean;
}

export interface GraphViewEvents extends Record<string, unknown> {
  nodeClick: GraphEvent;
  nodeDoubleClick: GraphEvent;
  nodeContextMenu: GraphEvent;
  edgeClick: GraphEvent;
  edgeContextMenu: GraphEvent;
  backgroundClick: GraphEvent;
  backgroundContextMenu: GraphEvent;
  hover: GraphEvent;
  selectionChange: { nodes: NodeId[]; edges: EdgeId[] };
  camera: CameraState;
  frame: { dt: number; frameMs: number };
  ready: { backend: BackendKind };
  fallback: { reason: string };
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * The engine: owns camera, backend, frame loop, selection/highlight, input and editing.
 * The store stays the source of truth; the view only reads it (and writes through store.apply()).
 */
export class GraphView {
  readonly events = new Emitter<GraphViewEvents>();
  readonly camera = new Camera();
  backend!: RenderBackend;
  layout: LayoutEngine | null = null;
  settings: RenderSettings = defaultSettings();
  readonly edit: EditController;
  readonly governor = new QualityGovernor();
  labels: LabelLayer | null = null;
  /** 2D canvas over the GPU canvas: labels, lasso, edit preview. */
  overlay: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; dpr: number } | null = null;

  /** Selected slots (nodes / edges). */
  readonly selectedNodes = new Set<number>();
  readonly selectedEdges = new Set<number>();
  hovered: { kind: 'node' | 'edge' | 'none'; slot: number } = { kind: 'none', slot: -1 };

  /** Renderer-owned per-slot birth time (sec) for pop-in animation. */
  private birth = new Float32Array(0);
  private raf = 0;
  private running = false;
  private lastT = 0;
  private dirtyFrame = true;
  private sceneBox: { min: Vec3; max: Vec3; radius: number } = { min: [-1, -1, -1], max: [1, 1, 1], radius: 1 };
  private sceneBoxVersion = -1;
  private sceneBoxTime = 0;
  private unsub: (() => void)[] = [];
  private highlightSlots: Uint32Array | null = null;
  private pathSlots: { nodes: number[]; edges: number[] } | null = null;
  private newSlots: { slot: number; edge: boolean; t: number }[] = [];
  private hoverPickPending = false;
  private lastPointer: { x: number; y: number } | null = null;
  private overrides: Map<number, [number, number, number]> | null = null;
  private preview: FrameInput['preview'] = null;
  private resizeObs: ResizeObserver | null = null;
  private startTime = now();
  private disposed = false;
  private positionReadbackT = 0;

  private constructor(
    readonly canvas: HTMLCanvasElement,
    readonly store: GraphStore,
    public opts: GraphViewOptions,
  ) {
    this.edit = new EditController(this);
  }

  static async create(canvas: HTMLCanvasElement, store: GraphStore, opts: GraphViewOptions = {}): Promise<GraphView> {
    // Serialize inits per canvas (React StrictMode mounts twice): a canvas context can only be
    // configured by one device at a time.
    const prev = initChain.get(canvas) ?? Promise.resolve();
    const v = new GraphView(canvas, store, opts);
    const p = prev.catch(() => {}).then(() => v.init());
    initChain.set(canvas, p.then(() => {}, () => {}));
    await p;
    return v;
  }

  private async init() {
    const o = this.opts;
    this.backend = await createBackend(this.canvas, o.backend ?? 'auto');
    this.backend.onDeviceLost = (reason) => this.handleDeviceLost(reason);
    this.createOverlay();
    this.camera.controller = o.camera?.controller ?? (o.mode === '2d' ? 'panzoom' : 'orbit');
    this.camera.state.mode = o.mode ?? (this.store.dims === 2 ? '2d' : '3d');
    if (o.camera) this.camera.restore(o.camera);
    this.setOptions(o);
    this.resize();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObs = new ResizeObserver(() => this.resize());
      this.resizeObs.observe(this.canvas);
    }
    this.unsub.push(this.store.onChange((b) => this.onStoreChange(b)));
    this.unsub.push(this.camera.subscribe(() => (this.dirtyFrame = true)));
    if (o.labels !== false) this.labels = new LabelLayer(this, o.labels ?? {});
    this.ensureBirth();
    // initial data is not "new": only interactive/API adds pop in
    this.store.clearNodeFlag(NodeFlag.NEW);
    this.store.clearEdgeFlag(EdgeFlag.NEW);
    this.updateSceneBox(true);
    if (!o.camera?.target) this.fitAll(0);
    this.edit.attach(this.canvas);
    if (o.layout && o.layout.type !== 'none') this.setLayout(o.layout);
    this.events.emit('ready', { backend: this.backend.kind });
    this.start();
  }

  /* ------------------------------------------------------------- options */

  setOptions(o: Partial<GraphViewOptions>) {
    this.opts = { ...this.opts, ...o };
    const s = applyStyle(defaultSettings(), {
      nodeStyle: this.opts.nodeStyle,
      edgeStyle: this.opts.edgeStyle,
      highlight: this.opts.highlight,
      quality: this.opts.quality,
      mode: this.camera.state.mode,
    });
    if (this.opts.background) s.background = cssToRgb(this.opts.background);
    if (this.opts.accent) s.accent = cssToRgb(this.opts.accent);
    if (this.opts.highlight?.pathColor) s.pathColor = cssToRgb(this.opts.highlight.pathColor);
    s.highlightActive = this.settings.highlightActive;
    this.settings = s;
    this.governor.enabled = (this.opts.quality ?? 'auto') === 'auto';
    if (o.mode && o.mode !== this.camera.mode) this.setMode(o.mode);
    if (o.labels !== undefined && this.labels) this.labels.setOptions(o.labels || { maxVisible: 0 });
    this.edit.setOptions(this.opts.editing === false ? { enabled: false } : this.opts.editing ?? {});
    this.dirtyFrame = true;
  }

  setLayout(opts: LayoutOptions) {
    this.layout?.dispose();
    this.layout = null;
    this.opts.layout = opts;
    if (opts.type === 'none' || !this.opts.createLayout) return;
    const dims = opts.dims ?? (this.camera.mode === '2d' ? 2 : 3);
    this.layout = this.opts.createLayout(this.store, { ...opts, dims }, { backend: this.backend });
    this.layout.start();
    this.dirtyFrame = true;
  }

  /**
   * Animated 2D <-> 3D switch (T25). The 3D camera at yaw=0, pitch=0 looks down -Z exactly like the
   * 2D ortho camera, so we tween to that pose, then swap projections (or the reverse).
   */
  setMode(mode: RenderMode, duration = 650) {
    if (mode === this.camera.mode) return;
    const finish = () => {
      this.camera.controller = mode === '2d' ? 'panzoom' : this.camera.controller === 'panzoom' ? 'orbit' : this.camera.controller;
      this.settings = { ...this.settings, mode };
      this.layout?.setParams({ dims: mode === '2d' ? 2 : 3 });
      this.dirtyFrame = true;
    };
    if (duration <= 0) {
      this.camera.setMode(mode);
      finish();
      return;
    }
    if (mode === '2d') {
      this.camera.animateTo({ yaw: 0, pitch: 0 }, duration);
      this.modeSwitch = { at: performance.now() + duration, fn: () => { this.camera.setMode('2d'); finish(); } };
    } else {
      this.camera.setMode('3d');
      this.camera.state.yaw = 0;
      this.camera.state.pitch = 0;
      finish();
      this.camera.animateTo({ yaw: 0.6, pitch: 0.35 }, duration);
    }
    this.dirtyFrame = true;
  }
  private modeSwitch: { at: number; fn: () => void } | null = null;
  private posAnim: { from: Float32Array; to: Float32Array; t0: number; dur: number; n: number } | null = null;

  /**
   * Animate node positions to `target` (stride 4, slot order, length >= 4*nodeHighWater) with easing.
   * Used for relayout results (layered plugin, precomputed swaps). Visual + store update; the final
   * positions are written without an undo step unless `undoable`.
   */
  animatePositions(target: Float32Array, duration = 600, undoable = false) {
    const n = this.store.nodeHighWater;
    const from = this.store.nodes.position.slice(0, n * 4);
    if (undoable) {
      const ids: NodeId[] = [];
      const pos = new Float32Array(n * 3);
      let k = 0;
      for (let i = 0; i < n; i++) {
        if (this.store.nodes.flags[i] & NodeFlag.DEAD) continue;
        ids.push(this.store.idOf(i)!);
        pos[k * 3] = target[i * 4];
        pos[k * 3 + 1] = target[i * 4 + 1];
        pos[k * 3 + 2] = target[i * 4 + 2];
        k++;
      }
      this.store.apply({ type: 'move', ids, positions: pos.subarray(0, k * 3) });
      // restore start positions visually; the animation walks to the committed target
      this.store.nodes.position.set(from);
    }
    this.posAnim = { from, to: target.slice(0, n * 4), t0: performance.now(), dur: duration, n };
    this.dirtyFrame = true;
  }

  private stepPosAnim(t: number) {
    const a = this.posAnim;
    if (!a) return false;
    const k = Math.min(1, (t - a.t0) / a.dur);
    const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    const P = this.store.nodes.position;
    const len = Math.min(a.n * 4, P.length);
    for (let i = 0; i < len; i++) P[i] = a.from[i] + (a.to[i] - a.from[i]) * e;
    this.store.markDirty('node', 'position', 0, a.n);
    if (k >= 1) this.posAnim = null;
    return true;
  }

  /* ---------------------------------------------------------------- loop */

  start() {
    if (this.running) return;
    this.running = true;
    this.lastT = now();
    const tick = () => {
      if (!this.running) return;
      this.frame();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  invalidate() {
    this.dirtyFrame = true;
  }

  private frame() {
    const t0 = now();
    const dt = t0 - this.lastT;
    this.lastT = t0;
    const camMoving = this.camera.update(t0);
    if (this.modeSwitch && t0 >= this.modeSwitch.at) {
      const f = this.modeSwitch.fn;
      this.modeSwitch = null;
      f();
    }
    const posAnimating = this.stepPosAnim(t0);

    // layout (time-sliced)
    let layoutHot = false;
    if (this.layout && this.layout.running) {
      const budget = this.governor.layoutBudgetMs;
      this.layout.step(budget);
      layoutHot = this.layout.hot;
      if (t0 - this.positionReadbackT > 2000) this.positionReadbackT = t0;
    }

    // expire NEW flags
    this.expireNew(t0);

    const dirty = this.store.takeDirty();
    const changed =
      dirty.nodesGrown || dirty.edgesGrown || dirty.topologyChanged || Object.keys(dirty.nodes).length > 0 || Object.keys(dirty.edges).length > 0;
    if (dirty.nodesGrown) this.ensureBirth();
    if (changed) this.backend.sync(this.store, dirty, this.birth);
    if (changed && dirty.nodes.position) this.updateSceneBox(false);

    const animating = this.newSlots.length > 0 || posAnimating || !!this.modeSwitch;
    if (!(this.opts.continuous || this.dirtyFrame || camMoving || changed || layoutHot || animating || this.edit.active || this.labels?.animating)) {
      this.events.emit('frame', { dt, frameMs: 0 });
      return;
    }
    this.dirtyFrame = false;
    const m = this.camera.matrices(this.sceneBox.radius + vecLen(this.sceneBox.min, this.sceneBox.max));
    const input: FrameInput = {
      matrices: m,
      settings: this.effectiveSettings(),
      timeSec: (t0 - this.startTime) / 1000,
      sceneRadius: this.sceneBox.radius,
      preview: this.preview,
      overrides: this.overrides,
    };
    this.backend.render(input);
    if (this.overlay) {
      const o = this.overlay;
      o.ctx.setTransform(o.dpr, 0, 0, o.dpr, 0, 0);
      o.ctx.clearRect(0, 0, o.canvas.width, o.canvas.height);
    }
    this.labels?.render(m, input.settings);
    this.edit.drawOverlay();
    const frameMs = now() - t0;
    this.governor.sample(this.backend.stats.gpuMs ?? frameMs, dt);
    this.events.emit('frame', { dt, frameMs });
  }

  /** Governor-adjusted settings; bloom only runs when something is emphasized. */
  private effectiveSettings(): RenderSettings {
    const s = this.governor.apply(this.settings);
    const emphasis = this.selectedNodes.size > 0 || this.hovered.kind !== 'none' || this.newSlots.length > 0 || this.edit.active;
    return emphasis ? s : { ...s, bloom: 0 };
  }

  private ensureBirth() {
    const cap = this.store.nodeCapacity;
    if (this.birth.length >= cap) return;
    const b = new Float32Array(cap).fill(-1e9);
    b.set(this.birth);
    this.birth = b;
  }

  private onStoreChange(batch: import('./types').ChangeBatch) {
    const t = (now() - this.startTime) / 1000;
    this.ensureBirth();
    for (const op of batch.ops) {
      if (op.type === 'addNodes' && batch.source === 'apply') {
        for (const id of op.ids) {
          const s = this.store.slotOf(id);
          if (s < 0) continue;
          this.birth[s] = t;
          this.newSlots.push({ slot: s, edge: false, t: now() });
        }
        // make sure birth gets uploaded with flags
        if (op.ids.length) this.store.markDirty('node', 'flags', this.store.slotOf(op.ids[0]), this.store.slotOf(op.ids[op.ids.length - 1]) + 1);
      } else if (op.type === 'addEdges' && batch.source === 'apply') {
        for (const id of op.ids) {
          const s = this.store.edgeSlotOf(id);
          if (s >= 0) this.newSlots.push({ slot: s, edge: true, t: now() });
        }
      } else if (op.type === 'remove') {
        for (const id of op.nodeIds) {
          const s = this.store.slotOf(id);
          if (s >= 0) this.selectedNodes.delete(s);
        }
      }
    }
    // dead slots may still be in selection: prune
    for (const s of this.selectedNodes) if (this.store.nodes.flags[s] & NodeFlag.DEAD) this.selectedNodes.delete(s);
    for (const s of this.selectedEdges) if (this.store.edges.flags[s] & EdgeFlag.DEAD) this.selectedEdges.delete(s);
    if (this.highlightSlots) this.refreshHighlight();
    // local rebalance around touched nodes (T29 lives in the layout engine)
    if (this.layout && batch.source === 'apply') {
      const touched: number[] = [];
      for (const op of batch.ops) {
        if (op.type === 'addNodes') for (const id of op.ids) touched.push(this.store.slotOf(id));
        if (op.type === 'addEdges')
          for (const id of op.ids) {
            const e = this.store.edgeSlotOf(id);
            if (e >= 0) touched.push(this.store.edges.src[e], this.store.edges.dst[e]);
          }
      }
      const live = touched.filter((s) => s >= 0);
      if (live.length) this.layout.heat(live, 1, this.opts.layout?.incremental?.hops ?? 2);
    }
    this.dirtyFrame = true;
  }

  private expireNew(t: number) {
    if (!this.newSlots.length) return;
    const dur = this.settings.newDuration * 4000;
    const keep: typeof this.newSlots = [];
    const nodes: number[] = [], edges: number[] = [];
    for (const n of this.newSlots) {
      if (t - n.t < dur) keep.push(n);
      else (n.edge ? edges : nodes).push(n.slot);
    }
    this.newSlots = keep;
    if (nodes.length) this.store.setNodeFlag(nodes, NodeFlag.NEW, false);
    if (edges.length) this.store.setEdgeFlag(edges, EdgeFlag.NEW, false);
  }

  /* --------------------------------------------------------------- sizing */

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const w = Math.max(1, r.width || this.canvas.clientWidth || 300), h = Math.max(1, r.height || this.canvas.clientHeight || 150);
    const dpr = this.opts.pixelRatio ?? (typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 1);
    this.camera.setViewport(w, h);
    this.backend.resize(w, h, dpr);
    this.labels?.resize(w, h, dpr);
    if (this.overlay) {
      const o = this.overlay;
      o.dpr = dpr;
      o.canvas.width = Math.round(w * dpr);
      o.canvas.height = Math.round(h * dpr);
      o.canvas.style.width = `${w}px`;
      o.canvas.style.height = `${h}px`;
      o.canvas.style.left = `${this.canvas.offsetLeft}px`;
      o.canvas.style.top = `${this.canvas.offsetTop}px`;
    }
    this.dirtyFrame = true;
  }

  private createOverlay() {
    const parent = this.canvas.parentElement;
    if (!parent || typeof document === 'undefined') return;
    const c = document.createElement('canvas');
    c.className = 'topo-graph-overlay';
    c.style.position = 'absolute';
    c.style.pointerEvents = 'none';
    c.style.left = `${this.canvas.offsetLeft}px`;
    c.style.top = `${this.canvas.offsetTop}px`;
    if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative';
    this.canvas.after(c);
    const ctx = c.getContext('2d');
    if (ctx) this.overlay = { canvas: c, ctx, dpr: 1 };
  }

  /** Bounding box from a strided sample of positions (cheap at 1M). */
  updateSceneBox(force: boolean) {
    const t = now();
    if (!force && this.sceneBoxVersion === this.store.version && t - this.sceneBoxTime < 500) return;
    this.sceneBoxVersion = this.store.version;
    this.sceneBoxTime = t;
    const P = this.store.nodes.position, F = this.store.nodes.flags, n = this.store.nodeHighWater;
    const step = Math.max(1, Math.floor(n / 50000));
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    let any = false;
    for (let i = 0; i < n; i += step) {
      if (F[i] & NodeFlag.DEAD) continue;
      any = true;
      for (let k = 0; k < 3; k++) {
        const v = P[i * 4 + k];
        if (v < min[k]) min[k] = v;
        if (v > max[k]) max[k] = v;
      }
    }
    if (!any) {
      this.sceneBox = { min: [-10, -10, -10], max: [10, 10, 10], radius: 17 };
      return;
    }
    const radius = Math.max(1e-3, vecLen(min, max) / 2);
    this.sceneBox = { min, max, radius };
    // AO radius scales with typical node size relative to scene
    this.settings.aoRadius = Math.max(this.avgNodeSize() * 1.2, radius * 0.002);
  }

  private avgNodeSize() {
    const S = this.store.nodes.size, n = this.store.nodeHighWater;
    if (!n) return 1;
    const step = Math.max(1, Math.floor(n / 2000));
    let s = 0, c = 0;
    for (let i = 0; i < n; i += step) {
      s += S[i];
      c++;
    }
    return (s / c) * this.settings.sizeScale;
  }

  get bounds() {
    return this.sceneBox;
  }

  /* --------------------------------------------------------------- camera */

  fitAll(duration = 600) {
    this.updateSceneBox(true);
    const { min, max } = this.sceneBox;
    this.camera.fit(min, max, { duration });
  }

  fit(ids: NodeId[], duration = 600) {
    const P = this.store.nodes.position;
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    let any = false;
    for (const id of ids) {
      const s = this.store.slotOf(id);
      if (s < 0) continue;
      any = true;
      const r = this.store.nodes.size[s] * this.settings.sizeScale;
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], P[s * 4 + k] - r);
        max[k] = Math.max(max[k], P[s * 4 + k] + r);
      }
    }
    if (any) this.camera.fit(min, max, { duration, padding: ids.length === 1 ? 6 : 1.3 });
  }

  /* -------------------------------------------------------------- picking */

  async pickAt(x: number, y: number, touch = false): Promise<GraphEvent> {
    const raw = await this.backend.pick(x, y, touch ? 4 : 0);
    return this.hitFromRaw(raw, x, y);
  }

  hitFromRaw(raw: number, x: number, y: number): GraphEvent {
    const world = this.camera.screenToWorldOnFocalPlane(x, y) as [number, number, number];
    if (raw === PICK_NONE) return { kind: 'none', world, screen: [x, y] };
    if (raw & PICK_EDGE_BIT) {
      const slot = raw & ~PICK_EDGE_BIT;
      if (slot >= this.store.edgeHighWater || this.store.edges.flags[slot] & EdgeFlag.DEAD) return { kind: 'none', world, screen: [x, y] };
      return { kind: 'edge', slot, id: this.store.edgeIdOf(slot), world, screen: [x, y] };
    }
    if (raw >= this.store.nodeHighWater || this.store.nodes.flags[raw] & NodeFlag.DEAD) return { kind: 'none', world, screen: [x, y] };
    return { kind: 'node', slot: raw, id: this.store.idOf(raw), world, screen: [x, y] };
  }

  /** Hover tracking: at most one pick in flight (1–2 frames latency, spec P7). */
  pointerMoved(x: number, y: number, touch = false) {
    this.lastPointer = { x, y };
    if (this.hoverPickPending) return;
    this.hoverPickPending = true;
    this.backend
      .pick(x, y, touch ? 4 : 0)
      .then((raw) => {
        this.hoverPickPending = false;
        const p = this.lastPointer ?? { x, y };
        const hit = this.hitFromRaw(raw, p.x, p.y);
        this.setHovered(hit);
        if (this.lastPointer && (this.lastPointer.x !== x || this.lastPointer.y !== y)) {
          // pointer moved while we were reading: chase it
          this.pointerMoved(this.lastPointer.x, this.lastPointer.y, touch);
        }
      })
      .catch(() => (this.hoverPickPending = false));
  }

  pointerLeft() {
    this.lastPointer = null;
    this.setHovered({ kind: 'none', world: [0, 0, 0], screen: [0, 0] });
  }

  setHovered(hit: GraphEvent) {
    const prev = this.hovered;
    const slot = hit.slot ?? -1;
    if (prev.kind === hit.kind && prev.slot === slot) return;
    if (prev.kind === 'node' && prev.slot >= 0 && prev.slot < this.store.nodeHighWater) this.store.setNodeFlag([prev.slot], NodeFlag.HOVERED, false);
    if (prev.kind === 'edge' && prev.slot >= 0 && prev.slot < this.store.edgeHighWater) this.store.setEdgeFlag([prev.slot], EdgeFlag.HOVERED, false);
    this.hovered = { kind: hit.kind, slot };
    if (hit.kind === 'node') this.store.setNodeFlag([slot], NodeFlag.HOVERED, true);
    if (hit.kind === 'edge') this.store.setEdgeFlag([slot], EdgeFlag.HOVERED, true);
    this.canvas.style.cursor = hit.kind === 'none' ? '' : 'pointer';
    this.refreshHighlight();
    this.events.emit('hover', hit);
  }

  /* ------------------------------------------------------------ selection */

  select(nodeSlots: Iterable<number>, edgeSlots: Iterable<number> = [], mode: 'replace' | 'add' | 'toggle' = 'replace') {
    const store = this.store;
    if (mode === 'replace') {
      if (this.selectedNodes.size) store.setNodeFlag([...this.selectedNodes], NodeFlag.SELECTED, false);
      if (this.selectedEdges.size) store.setEdgeFlag([...this.selectedEdges], EdgeFlag.SELECTED, false);
      this.selectedNodes.clear();
      this.selectedEdges.clear();
    }
    const addN: number[] = [], remN: number[] = [], addE: number[] = [], remE: number[] = [];
    for (const s of nodeSlots) {
      if (mode === 'toggle' && this.selectedNodes.has(s)) {
        this.selectedNodes.delete(s);
        remN.push(s);
      } else {
        this.selectedNodes.add(s);
        addN.push(s);
      }
    }
    for (const s of edgeSlots) {
      if (mode === 'toggle' && this.selectedEdges.has(s)) {
        this.selectedEdges.delete(s);
        remE.push(s);
      } else {
        this.selectedEdges.add(s);
        addE.push(s);
      }
    }
    if (addN.length) store.setNodeFlag(addN, NodeFlag.SELECTED, true);
    if (remN.length) store.setNodeFlag(remN, NodeFlag.SELECTED, false);
    if (addE.length) store.setEdgeFlag(addE, EdgeFlag.SELECTED, true);
    if (remE.length) store.setEdgeFlag(remE, EdgeFlag.SELECTED, false);
    this.refreshHighlight();
    this.events.emit('selectionChange', this.selection());
    this.dirtyFrame = true;
  }

  selectIds(nodeIds: NodeId[], edgeIds: EdgeId[] = [], mode: 'replace' | 'add' | 'toggle' = 'replace') {
    this.select(
      nodeIds.map((id) => this.store.slotOf(id)).filter((s) => s >= 0),
      edgeIds.map((id) => this.store.edgeSlotOf(id)).filter((s) => s >= 0),
      mode,
    );
  }

  selection(): { nodes: NodeId[]; edges: EdgeId[] } {
    return {
      nodes: [...this.selectedNodes].map((s) => this.store.idOf(s)!).filter((x) => x !== undefined),
      edges: [...this.selectedEdges].map((s) => this.store.edgeIdOf(s)!).filter((x) => x !== undefined),
    };
  }

  async lassoSelect(polyCss: [number, number][], mode: 'replace' | 'add' = 'replace') {
    const poly = new Float32Array(polyCss.length * 2);
    polyCss.forEach((p, i) => {
      poly[i * 2] = p[0];
      poly[i * 2 + 1] = p[1];
    });
    const slots = await this.backend.lasso(poly, this.camera.matrices(this.sceneBox.radius * 2));
    this.select(slots, [], mode);
    return slots;
  }

  /* -------------------------------------------------- neighbor highlight */

  /** k-hop highlight from hovered/selected nodes (spec F13, P8). */
  refreshHighlight() {
    const h = this.opts.highlight ?? { onHover: 'neighbors', onSelect: 'neighbors', hops: 1 };
    const seeds: number[] = [];
    if ((h.onSelect ?? 'neighbors') === 'neighbors') seeds.push(...this.selectedNodes);
    if ((h.onHover ?? 'neighbors') === 'neighbors' && this.hovered.kind === 'node' && !this.edit.dragging) seeds.push(this.hovered.slot);
    if (this.hovered.kind === 'edge' && (h.onHover ?? 'neighbors') !== 'none' && h.hoverEdge !== 'soft') {
      const e = this.hovered.slot;
      seeds.push(this.store.edges.src[e], this.store.edges.dst[e]);
    }
    this.refreshPaths(h);
    const prev = this.highlightSlots;
    if (prev && prev.length) this.store.setNodeFlag(prev, NodeFlag.HIGHLIGHT, false);
    if (!seeds.length) {
      this.highlightSlots = null;
      this.settings.highlightActive = false;
      this.dirtyFrame = true;
      return;
    }
    const slots = this.store.adjacency.kHop(seeds, h.hops ?? 1);
    this.store.setNodeFlag(slots, NodeFlag.HIGHLIGHT, true);
    this.highlightSlots = slots;
    this.settings.highlightActive = (h.dimOthers ?? 0.15) < 1;
    this.dirtyFrame = true;
  }

  /** Hover paths (highlight.paths): shortest paths from the hovered node to the selection. */
  private refreshPaths(h: HighlightOptions) {
    const prev = this.pathSlots;
    if (prev) {
      this.store.setNodeFlag(prev.nodes, NodeFlag.PATH, false);
      this.store.setEdgeFlag(prev.edges, EdgeFlag.PATH, false);
      this.pathSlots = null;
    }
    const from = this.hovered.slot;
    if (!h.paths || this.hovered.kind !== 'node' || this.edit.dragging || !this.selectedNodes.size || this.selectedNodes.has(from)) return;
    const r = shortestPathsTo(
      { nodeHighWater: this.store.nodeHighWater, forEachNeighbor: (s, fn) => this.store.adjacency.forEachNeighbor(s, fn) },
      from, this.selectedNodes, h.pathMaxHops ?? 6);
    if (!r.nodes.length) return;
    this.store.setNodeFlag(r.nodes, NodeFlag.PATH, true);
    this.store.setEdgeFlag(r.edges, EdgeFlag.PATH, true);
    this.pathSlots = r;
  }

  /* ------------------------------------------------- gesture visual state */

  setOverrides(ov: Map<number, [number, number, number]> | null) {
    this.overrides = ov;
    this.dirtyFrame = true;
  }
  setPreview(p: FrameInput['preview']) {
    this.preview = p;
    this.dirtyFrame = true;
  }

  /* -------------------------------------------------------------- export */

  async screenshot(scale = 1): Promise<Blob | null> {
    if (!this.backend.screenshot) return null;
    const m = this.camera.matrices(this.sceneBox.radius * 2);
    const img = await this.backend.screenshot(scale, {
      matrices: m,
      settings: this.governor.apply(this.settings),
      timeSec: (now() - this.startTime) / 1000,
      sceneRadius: this.sceneBox.radius,
    });
    const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(img.width, img.height) : null;
    if (!c) return null;
    const ctx = c.getContext('2d')!;
    ctx.putImageData(new ImageData(img.data as Uint8ClampedArray<ArrayBuffer>, img.width, img.height), 0, 0);
    if (this.labels) this.labels.drawInto(ctx as unknown as CanvasRenderingContext2D, img.width / this.camera.width);
    return c.convertToBlob({ type: 'image/png' });
  }

  /* ---------------------------------------------------- robustness */

  private async handleDeviceLost(reason: string) {
    if (this.disposed) return;
    console.warn('[topo-graph] device lost:', reason);
    this.stop();
    const layoutOpts = this.opts.layout;
    this.layout?.dispose();
    this.layout = null;
    try {
      // try WebGPU again first, then WebGL2 in place
      let b: RenderBackend;
      try {
        b = await createBackend(this.canvas, this.backend.kind === 'webgpu' ? 'webgpu' : 'webgl2');
      } catch {
        b = await createBackend(replaceCanvas(this), 'webgl2');
        this.opts.onFallback?.(reason);
        this.events.emit('fallback', { reason });
      }
      this.backend = b;
      b.onDeviceLost = (r) => this.handleDeviceLost(r);
      this.resize();
      // full re-upload from the CPU store
      b.sync(this.store, { nodes: {}, edges: {}, nodesGrown: true, edgesGrown: true, topologyChanged: true }, this.birth);
      if (layoutOpts && layoutOpts.type !== 'none') this.setLayout(layoutOpts);
      this.start();
    } catch (e) {
      this.opts.onError?.(e as Error);
    }
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.edit.detach();
    this.resizeObs?.disconnect();
    for (const u of this.unsub) u();
    this.layout?.dispose();
    this.labels?.dispose();
    this.overlay?.canvas.remove();
    this.backend?.dispose();
    this.events.clear();
  }
}

/* ------------------------------------------------------------------ utils */

const initChain = new WeakMap<HTMLCanvasElement, Promise<void>>();

export async function createBackend(canvas: HTMLCanvasElement | OffscreenCanvas, want: 'auto' | BackendKind): Promise<RenderBackend> {
  const errors: string[] = [];
  if (want === 'auto' || want === 'webgpu') {
    try {
      const { WebGPUBackend } = await import('./gpu/webgpu/backend');
      return await WebGPUBackend.create({ canvas });
    } catch (e) {
      errors.push(`WebGPU: ${(e as Error).message}`);
      if (want === 'webgpu') throw e;
    }
  }
  try {
    const { WebGL2Backend } = await import('./gpu/webgl2/backend');
    return WebGL2Backend.create({ canvas });
  } catch (e) {
    errors.push(`WebGL2: ${(e as Error).message}`);
  }
  throw new Error(`topo-graph: WebGPU or WebGL2 required (${errors.join('; ')})`);
}

function replaceCanvas(view: GraphView): HTMLCanvasElement {
  // A canvas that had a webgpu context can't get a webgl2 context: swap in a fresh element.
  const old = view.canvas;
  const c = old.cloneNode(false) as HTMLCanvasElement;
  old.replaceWith(c);
  (view as unknown as { canvas: HTMLCanvasElement }).canvas = c;
  view.edit.detach();
  view.edit.attach(c);
  return c;
}

function vecLen(a: Vec3, b: Vec3) {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}

export function cssToRgb(css: string): [number, number, number] {
  let s = css.trim();
  if (s.startsWith('#')) {
    s = s.slice(1);
    if (s.length === 3) s = s.split('').map((c) => c + c).join('');
    const v = parseInt(s.slice(0, 6), 16);
    return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
  }
  const m = s.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const p = m[1].split(',').map((x) => parseFloat(x) / 255);
    return [p[0], p[1], p[2]];
  }
  return [0.05, 0.06, 0.08];
}
