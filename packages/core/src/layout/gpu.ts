import type { WebGPUBackend } from '../gpu/webgpu/backend';
import { GrowableBuffer } from '../gpu/webgpu/buffers';
import { NodeFlag, type ForceParams, type GraphStore, type LayoutEngine, type LayoutOptions } from '../types';
import { buildTopology, type Topology } from './bvh';
import { Incremental } from './incremental';
import { mortonSort } from './morton';
import { DIST_MIN2, resolveParams } from './params';
import { LAYOUT_WGSL } from './wgsl';
import { multilevelInit } from './multilevel';

const MAX_LEVELS = 20;

/**
 * GPU Barnes-Hut force layout (WebGPU compute), recorded into the renderer's frame encoder via
 * backend.computeHook, writing node positions in place. Time-sliced: iterations per frame adapt to
 * keep layout GPU time within the budget. The CPU store is refreshed by periodic readback.
 */
export class ForceGPU implements LayoutEngine {
  params: ForceParams;
  readonly inc: Incremental;
  private alpha: number;
  private active = false;
  private device: GPUDevice;
  private vel: GrowableBuffer;
  private heatBuf: GrowableBuffer;
  private orderBuf: GrowableBuffer;
  private cellBuf: GrowableBuffer;
  private csrOff: GrowableBuffer;
  private csrNbr: GrowableBuffer;
  private infoBuf: GrowableBuffer;
  private topo: Topology = { info: new Uint32Array(4), count: 1, depthOffset: [0, 1], depthCount: [1], depths: 1 };
  private uniform: GPUBuffer;
  private levelUniforms: GPUBuffer[] = [];
  private pl!: { level: GPUComputePipeline; forces: GPUComputePipeline; integrate: GPUComputePipeline };
  private ready = false;
  private bg: { main: Map<GPUComputePipeline, GPUBindGroup>; level: GPUBindGroup[] } | null = null;
  private bgKey = '';
  private orderLen = 0;
  private orderSlots = new Set<number>();
  private orderHW = 0;
  private csrVersion = -1;
  private lastReadback = 0;
  private readbackBusy = false;
  private lastOrderRefresh = 0;
  private itersPerFrame = 1;
  private pending = 0;
  private frameSkip = 0;
  private frameCounter = 0;
  private storeVersionAtRead = -1;
  iterations = 0;

  constructor(
    private store: GraphStore,
    private backend: WebGPUBackend,
    private opts: LayoutOptions,
  ) {
    this.params = resolveParams(opts);
    this.alpha = this.params.alpha;
    this.inc = new Incremental(store, opts.incremental, () => this.params);
    const d = (this.device = backend.device);
    this.vel = new GrowableBuffer(d, 'layout.vel', 16, Math.max(1, store.nodeCapacity));
    this.heatBuf = new GrowableBuffer(d, 'layout.heat', 4, Math.max(1, store.nodeCapacity));
    this.orderBuf = new GrowableBuffer(d, 'layout.order', 4, Math.max(1, store.nodeCapacity));
    this.cellBuf = new GrowableBuffer(d, 'layout.cells', 48, Math.max(8, Math.ceil(store.nodeCapacity / 3)));
    this.csrOff = new GrowableBuffer(d, 'layout.csrOff', 4, store.nodeCapacity + 1);
    this.csrNbr = new GrowableBuffer(d, 'layout.csrNbr', 4, Math.max(1, store.edgeCapacity * 2));
    this.infoBuf = new GrowableBuffer(d, 'layout.info', 16, Math.max(8, Math.ceil(store.nodeCapacity / 3)));
    this.uniform = d.createBuffer({ label: 'layout.params', size: 224, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    for (let l = 0; l < MAX_LEVELS; l++) {
      const b = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(b, 0, new Uint32Array([l, 0, 0, 0]));
      this.levelUniforms.push(b);
    }
    this.createPipelines();
    backend.computeHook = (enc) => this.encode(enc);
  }

  private async createPipelines() {
    const d = this.device;
    const module = d.createShaderModule({ code: LAYOUT_WGSL, label: 'layout' });
    module.getCompilationInfo?.().then((info) => {
      for (const m of info.messages) if (m.type === 'error') console.error(`[topo-graph] layout WGSL ${m.lineNum}:${m.linePos} ${m.message}`);
    });
    const mk = (entryPoint: string) => d.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } });
    const [level, forces, integrate] = await Promise.all([mk('buildDepth'), mk('forces'), mk('integrate')]);
    this.pl = { level, forces, integrate };
    this.ready = true;
  }

  get running() {
    return this.active;
  }
  get hot() {
    return this.active && (this.alpha > this.params.alphaMin || this.inc.maxHeat > 0.001);
  }
  get currentAlpha() {
    return this.alpha;
  }

  /** true while multilevel initialization runs (CPU, chunked) */
  initializing = false;
  private mlDone = false;
  private mlSignal = { cancelled: false };

  start() {
    if (this.opts.multilevel && !this.mlDone && this.store.nodeCount > 5000) {
      this.mlDone = true;
      this.initializing = true;
      multilevelInit(this.store, this.params, { signal: this.mlSignal }).then((ok) => {
        this.initializing = false;
        if (this.mlSignal.cancelled) return;
        if (ok) {
          this.alpha = 0.35;
          this.lastOrderRefresh = 0;
          this.resetVel = true;
        }
        this.active = true;
      });
      return;
    }
    this.active = true;
  }
  private resetVel = false;
  stop() {
    this.active = false;
    this.readback(true);
  }

  heat(slots: ArrayLike<number>, value: number, hops = 2) {
    this.inc.heat(slots, value, hops);
    this.pendingHeat.push(...Array.from(slots));
    this.active = true;
  }
  private pendingHeat: number[] = [];

  relayout(scope: 'all' | ArrayLike<number>) {
    if (scope === 'all') {
      this.alpha = Math.max(this.params.alpha, 1);
      if (this.opts.multilevel) {
        this.mlDone = false;
        this.start();
      } else this.active = true;
    } else this.heat(scope, 1, 1);
  }

  setParams(p: Partial<ForceParams>) {
    this.params = { ...this.params, ...p };
    if (p.alpha !== undefined) this.alpha = p.alpha;
  }

  /** Called by the view once per frame on the CPU: decide how many iterations to encode. */
  step(budgetMs: number): number {
    if (!this.active || !this.ready || !this.hot) {
      this.pending = 0;
      return 0;
    }
    const ms = this.backend.stats.passMs.layout;
    if (ms !== undefined && ms > 0) {
      const per = ms / Math.max(1, this.lastEncoded);
      if (per * (this.itersPerFrame + 1) < budgetMs * 0.8 && this.itersPerFrame < 12) this.itersPerFrame++;
      else if (ms > budgetMs && this.itersPerFrame > 1) this.itersPerFrame--;
      // a single iteration is over budget: run every k-th frame to keep rendering smooth
      this.frameSkip = per > budgetMs * 2 ? Math.min(4, Math.floor(per / budgetMs) - 1) : 0;
    }
    this.frameCounter++;
    this.pending = this.frameSkip && this.frameCounter % (this.frameSkip + 1) !== 0 ? 0 : this.itersPerFrame;
    this.maybeReadback();
    return this.pending;
  }
  private lastEncoded = 1;

  /* ---------------------------------------------------------------- sync */

  private syncBuffers() {
    const s = this.store, d = this.device;
    const n = s.nodeHighWater;
    let grew = false;
    grew = this.vel.ensure(s.nodeCapacity) || grew;
    grew = this.heatBuf.ensure(s.nodeCapacity) || grew;
    grew = this.orderBuf.ensure(s.nodeCapacity) || grew;
    grew = this.csrOff.ensure(s.nodeCapacity + 1) || grew;
    // order + octree topology: full Morton refresh periodically (from the CPU mirror), or append new slots
    const now = performance.now();
    const F = s.nodes.flags;
    const refreshMs = n > 200_000 ? 2000 : 400;
    if (this.orderLen === 0 || now - this.lastOrderRefresh > refreshMs || n < this.orderHW) {
      const sorted = mortonSort(s.nodes.position, n, this.params.dims, (i) => !(F[i] & NodeFlag.DEAD));
      this.orderBuf.ensure(sorted.order.length);
      if (sorted.order.length) d.queue.writeBuffer(this.orderBuf.buffer, 0, sorted.order);
      this.orderLen = sorted.order.length;
      this.topo = buildTopology(sorted.codes, sorted.order.length, this.params.dims);
      grew = this.infoBuf.ensure(this.topo.count) || grew;
      grew = this.cellBuf.ensure(this.topo.count) || grew;
      d.queue.writeBuffer(this.infoBuf.buffer, 0, this.topo.info as Uint32Array<ArrayBuffer>);
      this.orderHW = n;
      this.lastOrderRefresh = now;
    } else if (n > this.orderHW) {
      const extra: number[] = [];
      for (let i = this.orderHW; i < n; i++) if (!(F[i] & NodeFlag.DEAD)) extra.push(i);
      // appended bodies feel forces right away; they join the tree at the next refresh (soon)
      if (extra.length) {
        grew = this.orderBuf.ensure(this.orderLen + extra.length) || grew;
        d.queue.writeBuffer(this.orderBuf.buffer, this.orderLen * 4, new Uint32Array(extra));
        this.orderLen += extra.length;
        this.lastOrderRefresh = Math.min(this.lastOrderRefresh, now - refreshMs + 100);
      }
      this.orderHW = n;
    }

    if (this.resetVel) {
      d.queue.writeBuffer(this.vel.buffer, 0, new Float32Array(Math.min(this.vel.capacity, s.nodeCapacity) * 4));
      this.resetVel = false;
    }

    // CSR
    if (this.csrVersion !== s.adjacency.version) {
      const c = s.adjacency.csr();
      this.csrOff.ensure(c.offsets.length);
      grew = this.csrNbr.ensure(Math.max(1, c.neighbors.length)) || grew;
      const off = new Uint32Array(Math.max(n + 1, c.offsets.length));
      off.set(c.offsets);
      for (let i = c.offsets.length; i < off.length; i++) off[i] = c.offsets[c.offsets.length - 1] ?? 0;
      d.queue.writeBuffer(this.csrOff.buffer, 0, off);
      if (c.neighbors.length) d.queue.writeBuffer(this.csrNbr.buffer, 0, c.neighbors as Uint32Array<ArrayBuffer>);
      this.csrVersion = s.adjacency.version;
    }

    // heat uploads (touched slots only, so GPU-side cooling elsewhere is preserved)
    if (this.pendingHeat.length) {
      const H = this.inc.heatValues;
      const touched = new Set<number>();
      for (const x of this.pendingHeat) touched.add(x);
      // include neighbours heated by the spread
      const r = this.inc.takeDirty();
      if (r && r.end - r.start < 200_000) for (let i = r.start; i < r.end; i++) if (H[i] > 0) touched.add(i);
      for (const x of touched) if (x >= 0 && x < H.length) d.queue.writeBuffer(this.heatBuf.buffer, x * 4, H, x, 1);
      this.pendingHeat = [];
    }

    // uniforms
    const p = this.params;
    const u = new ArrayBuffer(224);
    const U = new Uint32Array(u), Fv = new Float32Array(u);
    U[0] = this.orderLen;
    U[1] = n;
    const T = this.topo;
    U[2] = T.depths;
    U[3] = p.dims;
    Fv[4] = this.alpha;
    Fv[5] = p.charge;
    Fv[6] = p.theta * p.theta;
    Fv[7] = DIST_MIN2;
    Fv[8] = p.linkDistance;
    Fv[9] = p.linkStrength;
    Fv[10] = p.gravity;
    Fv[11] = p.velocityDecay;
    Fv[12] = p.collide;
    Fv[13] = p.linkDistance * 2;
    Fv[14] = 1 - p.alphaDecay;
    Fv[15] = 1;
    for (let l = 0; l < Math.min(MAX_LEVELS, T.depths); l++) {
      U[16 + l] = T.depthOffset[l];
      U[36 + l] = T.depthCount[l];
    }
    d.queue.writeBuffer(this.uniform, 0, u);
    return grew;
  }

  private bindGroups() {
    const g = this.backend.gpuBuffers;
    const key = [g.generation, this.vel.generation, this.heatBuf.generation, this.orderBuf.generation, this.cellBuf.generation, this.csrOff.generation, this.csrNbr.generation, this.infoBuf.generation].join(',');
    if (this.bg && key === this.bgKey) return this.bg;
    const d = this.device;
    const all: Record<number, GPUBuffer> = {
      0: this.uniform,
      1: g.pos,
      2: g.nattr,
      3: this.vel.buffer,
      4: this.heatBuf.buffer,
      5: this.orderBuf.buffer,
      6: this.cellBuf.buffer,
      7: this.csrOff.buffer,
      8: this.csrNbr.buffer,
      9: this.infoBuf.buffer,
    };
    const used: Record<string, number[]> = { level: [0, 1, 2, 5, 6, 9], forces: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], integrate: [0, 1, 2, 3, 4] };
    const main = new Map<GPUComputePipeline, GPUBindGroup>();
    for (const [name, pl] of Object.entries(this.pl)) {
      main.set(
        pl,
        d.createBindGroup({ layout: pl.getBindGroupLayout(0), entries: used[name].map((b) => ({ binding: b, resource: { buffer: all[b] } })) }),
      );
    }
    const level = this.levelUniforms.map((b) => d.createBindGroup({ layout: this.pl.level.getBindGroupLayout(1), entries: [{ binding: 0, resource: { buffer: b } }] }));
    this.bg = { main, level };
    this.bgKey = key;
    return this.bg;
  }

  /* --------------------------------------------------------------- encode */

  private encode(enc: GPUCommandEncoder) {
    if (!this.ready || this.pending <= 0 || !this.active) return;
    this.syncBuffers();
    const bg = this.bindGroups();
    const T = this.topo;
    const groups = (n: number) => {
      const g = Math.ceil(n / 64);
      return [Math.min(g, 65535), Math.ceil(g / 65535)] as const;
    };
    const pass = enc.beginComputePass({ label: 'layout', ...this.backend.layoutTimestampWrites() });
    const iters = this.pending;
    for (let it = 0; it < iters; it++) {
      pass.setPipeline(this.pl.level);
      pass.setBindGroup(0, bg.main.get(this.pl.level)!);
      for (let l = Math.min(MAX_LEVELS, T.depths) - 1; l >= 0; l--) {
        pass.setBindGroup(1, bg.level[l]);
        pass.dispatchWorkgroups(...groups(T.depthCount[l]));
      }
      pass.setPipeline(this.pl.forces);
      pass.setBindGroup(0, bg.main.get(this.pl.forces)!);
      pass.dispatchWorkgroups(...groups(this.orderLen));
      pass.setPipeline(this.pl.integrate);
      pass.setBindGroup(0, bg.main.get(this.pl.integrate)!);
      pass.dispatchWorkgroups(...groups(this.store.nodeHighWater));
      // CPU bookkeeping of cooling (alpha + heat estimate)
      const p = this.params;
      this.alpha += (p.alphaTarget - this.alpha) * p.alphaDecay;
      if (this.alpha < p.alphaMin && p.alphaTarget < p.alphaMin) this.alpha = 0;
      this.inc.cool(p.alphaDecay, false);
      this.iterations++;
    }
    pass.end();
    this.lastEncoded = iters;
    this.pending = 0;
    // note: alpha is uploaded once per frame; all iterations in a frame share it
  }

  /* ------------------------------------------------------------ readback */

  private maybeReadback() {
    const interval = this.store.nodeHighWater > 200_000 ? 2000 : 500;
    if (performance.now() - this.lastReadback > interval) this.readback(false);
  }

  /** Mirror GPU positions into the CPU store (no dirty marks: GPU is already up to date). */
  readback(force: boolean) {
    if (this.readbackBusy && !force) return;
    this.readbackBusy = true;
    this.lastReadback = performance.now();
    this.storeVersionAtRead = this.store.version;
    this.backend
      .readPositions()
      .then((p) => {
        this.readbackBusy = false;
        if (!p) return;
        // drop the readback if the store was edited meanwhile (edited slots would be clobbered)
        if (this.store.version !== this.storeVersionAtRead) return;
        const P = this.store.nodes.position, F = this.store.nodes.flags;
        const n = Math.min(p.length / 4, this.store.nodeHighWater);
        for (let i = 0; i < n; i++) {
          if (F[i] & (NodeFlag.DRAGGING | NodeFlag.DEAD)) continue;
          P[i * 4] = p[i * 4];
          P[i * 4 + 1] = p[i * 4 + 1];
          P[i * 4 + 2] = p[i * 4 + 2];
        }
      })
      .catch(() => (this.readbackBusy = false));
  }

  dispose() {
    this.active = false;
    this.mlSignal.cancelled = true;
    if (this.backend.computeHook) this.backend.computeHook = undefined;
    this.inc.dispose();
    for (const b of [this.vel, this.heatBuf, this.orderBuf, this.cellBuf, this.csrOff, this.csrNbr, this.infoBuf]) b.destroy();
    this.uniform.destroy();
    for (const b of this.levelUniforms) b.destroy();
  }
}
