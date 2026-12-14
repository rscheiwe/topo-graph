import type { CameraMatrices } from '../../camera/camera';
import type { FrameInput, FrameStats, RenderBackend } from '../../render/backend';
import { srgbToLinear } from '../../render/settings';
import { COMPOSITE, CULL, EDGES, LASSO, NODES, SSAO, UNIFORM_FLOATS } from '../../render/shaders/wgsl';
import { PICK_NONE, type DirtySet, type GraphStore } from '../../types';
import { GrowableBuffer, Packer } from './buffers';

const COLOR_FMT: GPUTextureFormat = 'rgba16float';
const NORMAL_FMT: GPUTextureFormat = 'rgba16float';
const ID_FMT: GPUTextureFormat = 'r32uint';
const DEPTH_FMT: GPUTextureFormat = 'depth32float';
const ACCUM_FMT: GPUTextureFormat = 'rgba16float';
const REVEAL_FMT: GPUTextureFormat = 'r8unorm';
const AO_FMT: GPUTextureFormat = 'r8unorm';
const EDGE_SEGS = 12;

export interface WebGPUInit {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  powerPreference?: GPUPowerPreference;
}

export async function isWebGPUAvailable(): Promise<boolean> {
  try {
    const gpu = (globalThis.navigator as Navigator | undefined)?.gpu;
    if (!gpu) return false;
    const a = await gpu.requestAdapter();
    return !!a;
  } catch {
    return false;
  }
}

/** Buffers other modules (GPU layout) may share. Re-read after every sync(): growth swaps GPUBuffers. */
export interface GpuGraphBuffers {
  device: GPUDevice;
  /** vec4f per node slot (xyz, w unused) */
  pos: GPUBuffer;
  /** vec4u per node: color, bitcast<u32>(size), flags, bitcast<u32>(birth) */
  nattr: GPUBuffer;
  /** vec2u per edge: src, dst slot */
  eends: GPUBuffer;
  /** vec4u per edge: color, bitcast(width), bitcast(curvature), flags */
  eattr: GPUBuffer;
  nodeCapacity: number;
  edgeCapacity: number;
  nodeHighWater: number;
  edgeHighWater: number;
  /** increments whenever any of the above GPUBuffer objects is replaced */
  generation: number;
}

interface Targets {
  w: number;
  h: number;
  color: GPUTexture;
  normal: GPUTexture;
  id: GPUTexture;
  depth: GPUTexture;
  accum: GPUTexture;
  reveal: GPUTexture;
  ao: GPUTexture;
}

export class WebGPUBackend implements RenderBackend {
  readonly kind = 'webgpu' as const;
  stats: FrameStats = { visibleNodes: 0, visibleEdges: 0, gpuMs: null, passMs: {} };
  onDeviceLost?: (reason: string) => void;
  /** Hook for GPU layout: runs inside the frame's command encoder before culling. */
  computeHook?: (enc: GPUCommandEncoder) => void;

  device!: GPUDevice;
  private ctx!: GPUCanvasContext;
  private format!: GPUTextureFormat;
  private canvas: HTMLCanvasElement | OffscreenCanvas;
  private uniform!: GPUBuffer;
  private uniformData = new Float32Array(UNIFORM_FLOATS);
  private uniformU32 = new Uint32Array(this.uniformData.buffer);

  private pos!: GrowableBuffer;
  private nattr!: GrowableBuffer;
  private eends!: GrowableBuffer;
  private eattr!: GrowableBuffer;
  private override!: GrowableBuffer;
  private visNodes!: GrowableBuffer;
  private visSprites!: GrowableBuffer;
  private visEdges!: GrowableBuffer;
  private args!: GPUBuffer;
  private density!: GPUBuffer;
  private splat = false;
  private argsReadback: GPUBuffer[] = [];
  private argsInit = new Uint32Array([4, 0, 0, 0, 4, 0, 0, 0, (EDGE_SEGS + 1) * 2, 0, 0, 0, 3, 0, 0, 0]);
  private packer = new Packer();

  private anyCurved = false;
  private nodeHW = 0;
  private edgeHW = 0;
  private bufGen = 0;
  private bindGen = -1;
  private targets: Targets | null = null;
  private targetGen = 0;
  private bindTargetGen = -1;

  private pl!: {
    cullNodes: GPUComputePipeline;
    cullEdges: GPUComputePipeline;
    finalize: GPUComputePipeline;
    nodes: GPURenderPipeline;
    sprites: GPURenderPipeline;
    edges: GPURenderPipeline;
    edgesStraight: GPURenderPipeline;
    edgesDense: GPURenderPipeline;
    arrows: GPURenderPipeline;
    ssao: GPURenderPipeline;
    composite: GPURenderPipeline;
    lasso: GPUComputePipeline;
  };
  private bg: Record<string, GPUBindGroup[]> = {};
  private pickBuf!: GPUBuffer;
  private pickBusy = false;
  private timestamp: { set: GPUQuerySet; resolve: GPUBuffer; read: GPUBuffer[] } | null = null;
  private overrideActive = false;
  private lastOverrideSlots: number[] = [];
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;
  private renderScale = 1;
  private disposed = false;

  constructor(init: WebGPUInit) {
    this.canvas = init.canvas;
  }

  static async create(init: WebGPUInit): Promise<WebGPUBackend> {
    const b = new WebGPUBackend(init);
    await b.init(init.powerPreference ?? 'high-performance');
    return b;
  }

  private async init(powerPreference: GPUPowerPreference) {
    const gpu = navigator.gpu;
    if (!gpu) throw new Error('WebGPU not available');
    const adapter = await gpu.requestAdapter({ powerPreference });
    if (!adapter) throw new Error('No WebGPU adapter');
    const features: GPUFeatureName[] = [];
    if (adapter.features.has('timestamp-query')) features.push('timestamp-query');
    const L = adapter.limits;
    this.device = await adapter.requestDevice({
      requiredFeatures: features,
      requiredLimits: {
        maxStorageBufferBindingSize: L.maxStorageBufferBindingSize,
        maxBufferSize: L.maxBufferSize,
        maxStorageBuffersPerShaderStage: Math.min(L.maxStorageBuffersPerShaderStage, 10),
        maxComputeWorkgroupsPerDimension: L.maxComputeWorkgroupsPerDimension,
      },
    });
    this.device.lost.then((info) => {
      if (!this.disposed) this.onDeviceLost?.(info.message || String(info.reason));
    });
    this.device.addEventListener?.('uncapturederror', (e: Event) => {
      console.error('[topo-graph] WebGPU error:', (e as GPUUncapturedErrorEvent).error.message);
    });
    this.ctx = (this.canvas as HTMLCanvasElement).getContext('webgpu') as GPUCanvasContext;
    this.format = gpu.getPreferredCanvasFormat();
    this.ctx.configure({ device: this.device, format: this.format, alphaMode: 'opaque', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });

    const d = this.device;
    this.uniform = d.createBuffer({ label: 'uniforms', size: UNIFORM_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.pos = new GrowableBuffer(d, 'pos', 16, 1024);
    this.nattr = new GrowableBuffer(d, 'nattr', 16, 1024);
    this.eends = new GrowableBuffer(d, 'eends', 8, 1024);
    this.eattr = new GrowableBuffer(d, 'eattr', 16, 1024);
    this.override = new GrowableBuffer(d, 'override', 16, 1024);
    this.visNodes = new GrowableBuffer(d, 'visNodes', 4, 1024);
    this.visSprites = new GrowableBuffer(d, 'visSprites', 4, 1024);
    this.visEdges = new GrowableBuffer(d, 'visEdges', 4, 1024);
    this.args = d.createBuffer({ label: 'indirect', size: 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    this.pickBuf = d.createBuffer({ label: 'pick', size: 256 * 9, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    if (d.features.has('timestamp-query')) {
      this.timestamp = {
        set: d.createQuerySet({ type: 'timestamp', count: 12 }),
        resolve: d.createBuffer({ size: 96, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }),
        read: [],
      };
    }
    await this.createPipelines();
  }

  private async createPipelines() {
    const d = this.device;
    const mod = (code: string, label: string) => {
      const m = d.createShaderModule({ code, label });
      m.getCompilationInfo?.().then((info) => {
        for (const msg of info.messages) if (msg.type === 'error') console.error(`[topo-graph] ${label} WGSL ${msg.lineNum}:${msg.linePos} ${msg.message}`);
      });
      return m;
    };
    const cull = mod(CULL, 'cull');
    const nodes = mod(NODES, 'nodes');
    const edges = mod(EDGES, 'edges');
    const ssao = mod(SSAO, 'ssao');
    const comp = mod(COMPOSITE, 'composite');
    const lasso = mod(LASSO, 'lasso');

    const gbufTargets: GPUColorTargetState[] = [
      { format: COLOR_FMT, blend: { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } } },
      { format: NORMAL_FMT },
      { format: ID_FMT },
    ];
    const oitTargets: GPUColorTargetState[] = [
      { format: ACCUM_FMT, blend: { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } } },
      { format: REVEAL_FMT, blend: { color: { srcFactor: 'zero', dstFactor: 'one-minus-src' }, alpha: { srcFactor: 'zero', dstFactor: 'one-minus-src' } } },
      { format: ID_FMT },
    ];
    const oitNoId: GPUColorTargetState[] = [oitTargets[0], oitTargets[1], { format: ID_FMT, writeMask: 0 }];
    const edgeVariant = (segs: number, fringe: number, targets: GPUColorTargetState[]) =>
      d.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: edges, entryPoint: 'vs', constants: { SEGS: segs, FRINGE: fringe } },
        fragment: { module: edges, entryPoint: 'fsOit', targets, constants: { FRINGE: fringe } },
        primitive: { topology: 'triangle-strip' },
        depthStencil: { format: DEPTH_FMT, depthWriteEnabled: false, depthCompare: 'less' },
      });
    const [edgesStraight, edgesDense] = await Promise.all([edgeVariant(1, 1, oitTargets), edgeVariant(1, 0.6, oitNoId)]);
    const [cullNodes, cullEdges, finalize, lassoP, nodesP, spritesP, edgesP, arrowsP, ssaoP, compP] = await Promise.all([
      d.createComputePipelineAsync({ layout: 'auto', compute: { module: cull, entryPoint: 'cullNodes' } }),
      d.createComputePipelineAsync({ layout: 'auto', compute: { module: cull, entryPoint: 'cullEdges' } }),
      d.createComputePipelineAsync({ layout: 'auto', compute: { module: cull, entryPoint: 'finalizeArgs' } }),
      d.createComputePipelineAsync({ layout: 'auto', compute: { module: lasso, entryPoint: 'lasso' } }),
      d.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: nodes, entryPoint: 'vs' },
        fragment: { module: nodes, entryPoint: 'fs', targets: gbufTargets },
        primitive: { topology: 'triangle-strip' },
        depthStencil: { format: DEPTH_FMT, depthWriteEnabled: true, depthCompare: 'less' },
      }),
      d.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: nodes, entryPoint: 'vsSprite' },
        fragment: { module: nodes, entryPoint: 'fsSprite', targets: gbufTargets },
        primitive: { topology: 'triangle-strip' },
        depthStencil: { format: DEPTH_FMT, depthWriteEnabled: true, depthCompare: 'less' },
      }),
      d.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: edges, entryPoint: 'vs', constants: { SEGS: EDGE_SEGS } },
        fragment: { module: edges, entryPoint: 'fsOit', targets: oitTargets },
        primitive: { topology: 'triangle-strip' },
        depthStencil: { format: DEPTH_FMT, depthWriteEnabled: false, depthCompare: 'less' },
      }),
      d.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: edges, entryPoint: 'vsArrow' },
        fragment: { module: edges, entryPoint: 'fsArrow', targets: oitTargets },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: DEPTH_FMT, depthWriteEnabled: false, depthCompare: 'less-equal' },
      }),
      d.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: ssao, entryPoint: 'vsFull' },
        fragment: { module: ssao, entryPoint: 'fsSsao', targets: [{ format: AO_FMT }] },
        primitive: { topology: 'triangle-list' },
      }),
      d.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: comp, entryPoint: 'vsFull' },
        fragment: { module: comp, entryPoint: 'fsComposite', targets: [{ format: this.format }] },
        primitive: { topology: 'triangle-list' },
      }),
    ]);
    this.pl = { cullNodes, cullEdges, finalize, nodes: nodesP, sprites: spritesP, edges: edgesP, edgesStraight, edgesDense, arrows: arrowsP, ssao: ssaoP, composite: compP, lasso: lassoP };
  }

  /* ------------------------------------------------------------- buffers */

  get gpuBuffers(): GpuGraphBuffers {
    return {
      device: this.device,
      pos: this.pos.buffer,
      nattr: this.nattr.buffer,
      eends: this.eends.buffer,
      eattr: this.eattr.buffer,
      nodeCapacity: this.pos.capacity,
      edgeCapacity: this.eends.capacity,
      nodeHighWater: this.nodeHW,
      edgeHighWater: this.edgeHW,
      generation: this.bufGen,
    };
  }

  sync(store: GraphStore, dirty: DirtySet, birth: Float32Array) {
    const nCap = store.nodeCapacity, eCap = store.edgeCapacity;
    const nHW = store.nodeHighWater, eHW = store.edgeHighWater;
    let grew = false;
    grew = this.pos.ensure(nCap) || grew;
    grew = this.nattr.ensure(nCap) || grew;
    grew = this.override.ensure(nCap) || grew;
    grew = this.visNodes.ensure(nCap) || grew;
    grew = this.visSprites.ensure(nCap) || grew;
    grew = this.eends.ensure(eCap) || grew;
    grew = this.eattr.ensure(eCap) || grew;
    grew = this.visEdges.ensure(eCap) || grew;
    if (grew) this.bufGen++;

    const N = store.nodes, E = store.edges;
    const full = (dirty.nodesGrown && this.isRemap(store, 'n')) || this.nodeHW === 0;
    // positions
    if (full) this.pos.write(N.position, 0, nHW);
    else for (const r of dirty.nodes.position ?? []) this.pos.write(N.position, r.start, Math.min(r.end, nHW));
    // packed node attrs
    const nr = full ? [{ start: 0, end: nHW }] : mergeRanges([dirty.nodes.color, dirty.nodes.size, dirty.nodes.flags]);
    if (nHW > this.nodeHW) nr.push({ start: this.nodeHW, end: nHW });
    for (const r of mergeRanges([nr])) {
      const s = r.start, e = Math.min(r.end, nHW);
      if (e <= s) continue;
      const buf = this.packer.view((e - s) * 16);
      const u = new Uint32Array(buf, 0, (e - s) * 4);
      const f = new Float32Array(buf, 0, (e - s) * 4);
      for (let i = s, k = 0; i < e; i++, k += 4) {
        u[k] = N.color[i];
        f[k + 1] = N.size[i];
        u[k + 2] = N.flags[i];
        f[k + 3] = birth[i] ?? -1e9;
      }
      this.device.queue.writeBuffer(this.nattr.buffer, s * 16, buf, 0, (e - s) * 16);
    }
    if (nHW > this.nodeHW && !full) this.pos.write(N.position, this.nodeHW, nHW);

    const efull = (dirty.edgesGrown && this.isRemap(store, 'e')) || this.edgeHW === 0;
    const endsR = efull ? [{ start: 0, end: eHW }] : mergeRanges([dirty.edges.src, dirty.edges.dst]);
    const attrR = efull ? [{ start: 0, end: eHW }] : mergeRanges([dirty.edges.color, dirty.edges.width, dirty.edges.curvature, dirty.edges.flags]);
    if (eHW > this.edgeHW) {
      endsR.push({ start: this.edgeHW, end: eHW });
      attrR.push({ start: this.edgeHW, end: eHW });
    }
    for (const r of mergeRanges([endsR])) {
      const s = r.start, e = Math.min(r.end, eHW);
      if (e <= s) continue;
      const buf = this.packer.view((e - s) * 8);
      const u = new Uint32Array(buf, 0, (e - s) * 2);
      for (let i = s, k = 0; i < e; i++, k += 2) {
        u[k] = E.src[i];
        u[k + 1] = E.dst[i];
      }
      this.device.queue.writeBuffer(this.eends.buffer, s * 8, buf, 0, (e - s) * 8);
    }
    for (const r of mergeRanges([attrR])) {
      const s = r.start, e = Math.min(r.end, eHW);
      if (e <= s) continue;
      const buf = this.packer.view((e - s) * 16);
      const u = new Uint32Array(buf, 0, (e - s) * 4);
      const f = new Float32Array(buf, 0, (e - s) * 4);
      for (let i = s, k = 0; i < e; i++, k += 4) {
        u[k] = E.color[i];
        f[k + 1] = E.width[i];
        f[k + 2] = E.curvature[i];
        if (E.curvature[i] !== 0) this.anyCurved = true;
        u[k + 3] = E.flags[i];
      }
      this.device.queue.writeBuffer(this.eattr.buffer, s * 16, buf, 0, (e - s) * 16);
    }
    this.nodeHW = nHW;
    this.edgeHW = eHW;
  }

  /** Growth by capacity doubling keeps slots; compaction remaps them (high water drops). */
  private lastCap = { n: 0, e: 0 };
  private isRemap(store: GraphStore, which: 'n' | 'e') {
    const hw = which === 'n' ? store.nodeHighWater : store.edgeHighWater;
    const prev = which === 'n' ? this.nodeHW : this.edgeHW;
    return hw < prev;
  }

  /** Upload changed birth times (pop-in animation) for a range of slots. */
  writeBirth(store: GraphStore, birth: Float32Array, slots: ArrayLike<number>) {
    if (!slots.length) return;
    let lo = Infinity, hi = -1;
    for (let i = 0; i < slots.length; i++) {
      lo = Math.min(lo, slots[i]);
      hi = Math.max(hi, slots[i]);
    }
    this.sync(store, { nodes: { flags: [{ start: lo, end: hi + 1 }] }, edges: {}, nodesGrown: false, edgesGrown: false, topologyChanged: false }, birth);
  }

  /* ------------------------------------------------------------- targets */

  resize(cssW: number, cssH: number, dpr: number) {
    this.cssW = cssW;
    this.cssH = cssH;
    this.dpr = dpr;
    this.applySize();
  }

  private applySize() {
    const w = Math.max(1, Math.round(this.cssW * this.dpr * this.renderScale));
    const h = Math.max(1, Math.round(this.cssH * this.dpr * this.renderScale));
    const c = this.canvas as HTMLCanvasElement;
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    if (this.targets && this.targets.w === w && this.targets.h === h) return;
    this.targets && destroyTargets(this.targets);
    const d = this.device;
    const tex = (format: GPUTextureFormat, scale = 1, extra = 0) =>
      d.createTexture({
        size: [Math.max(1, Math.ceil(w * scale)), Math.max(1, Math.ceil(h * scale))],
        format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | extra,
      });
    this.targets = {
      w,
      h,
      color: tex(COLOR_FMT, 1, GPUTextureUsage.COPY_SRC),
      normal: tex(NORMAL_FMT),
      id: tex(ID_FMT, 1, GPUTextureUsage.COPY_SRC),
      depth: tex(DEPTH_FMT),
      accum: tex(ACCUM_FMT),
      reveal: tex(REVEAL_FMT),
      ao: tex(AO_FMT, 0.5),
    };
    this.density?.destroy();
    this.density = d.createBuffer({ label: 'edgeDensity', size: Math.max(16, Math.ceil(w / 2) * Math.ceil(h / 2) * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.targetGen++;
  }

  /* ---------------------------------------------------------- bind groups */

  private ensureBindGroups() {
    if (this.bindGen === this.bufGen && this.bindTargetGen === this.targetGen) return;
    const d = this.device;
    const B = (b: GPUBuffer) => ({ buffer: b });
    const mk = (p: GPURenderPipeline | GPUComputePipeline, g1: Record<number, GPUBindingResource>) => [
      d.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: B(this.uniform) }] }),
      d.createBindGroup({ layout: p.getBindGroupLayout(1), entries: Object.entries(g1).map(([binding, resource]) => ({ binding: Number(binding), resource })) }),
    ];
    const t = this.targets!;
    const pos = B(this.pos.buffer), nattr = B(this.nattr.buffer), eends = B(this.eends.buffer), eattr = B(this.eattr.buffer), ovr = B(this.override.buffer);
    this.bg = {
      // cull module bindings: 0 pos, 1 nattr, 2 eends, 3 eattr, 4 visNodes, 5 visSprites, 6 visEdges, 7 args, 8 ovr
      cullNodes: mk(this.pl.cullNodes, { 0: pos, 1: nattr, 4: B(this.visNodes.buffer), 5: B(this.visSprites.buffer), 7: B(this.args), 8: ovr }),
      cullEdges: mk(this.pl.cullEdges, { 0: pos, 1: nattr, 2: eends, 3: eattr, 6: B(this.visEdges.buffer), 7: B(this.args), 8: ovr, 9: B(this.density) }),
      // nodes module: 0 pos, 1 nattr, 2 vis, 3 ovr
      nodes: mk(this.pl.nodes, { 0: pos, 1: nattr, 2: B(this.visNodes.buffer), 3: ovr }),
      sprites: mk(this.pl.sprites, { 0: pos, 1: nattr, 2: B(this.visSprites.buffer), 3: ovr }),
      // edges module: 0 pos, 1 nattr, 2 eends, 3 eattr, 4 vis, 5 ovr
      edges: mk(this.pl.edges, { 0: pos, 1: nattr, 2: eends, 3: eattr, 4: B(this.visEdges.buffer), 5: ovr }),
      edgesStraight: mk(this.pl.edgesStraight, { 0: pos, 1: nattr, 2: eends, 3: eattr, 4: B(this.visEdges.buffer), 5: ovr }),
      edgesDense: mk(this.pl.edgesDense, { 0: pos, 1: nattr, 2: eends, 3: eattr, 4: B(this.visEdges.buffer), 5: ovr }),
      arrows: mk(this.pl.arrows, { 0: pos, 1: nattr, 2: eends, 3: eattr, 4: B(this.visEdges.buffer), 5: ovr }),
      ssao: mk(this.pl.ssao, { 0: t.normal.createView() }),
      composite: mk(this.pl.composite, { 0: t.color.createView(), 1: t.accum.createView(), 2: t.reveal.createView(), 3: t.ao.createView(), 4: t.id.createView(), 5: t.normal.createView(), 6: B(this.density) }),
    };
    this.bg.finalize = [d.createBindGroup({ layout: this.pl.finalize.getBindGroupLayout(1), entries: [{ binding: 7, resource: B(this.args) }] })];
    this.bindGen = this.bufGen;
    this.bindTargetGen = this.targetGen;
  }

  /* -------------------------------------------------------------- uniforms */

  private writeUniforms(f: FrameInput) {
    const U = this.uniformData, UI = this.uniformU32;
    const m = f.matrices, s = f.settings;
    const t = this.targets!;
    U.set(m.view, 0);
    U.set(m.proj, 16);
    U.set(m.viewProj, 32);
    const invProj = new Float32Array(16);
    U.set(invProj, 48);
    let o = 64;
    const v4 = (a: number, b: number, c: number, d: number) => {
      U[o++] = a; U[o++] = b; U[o++] = c; U[o++] = d;
    };
    const u4 = (a: number, b: number, c: number, d: number) => {
      UI[o++] = a >>> 0; UI[o++] = b >>> 0; UI[o++] = c >>> 0; UI[o++] = d >>> 0;
    };
    const lin = (c: [number, number, number]) => c.map(srgbToLinear) as [number, number, number];
    v4(t.w, t.h, 1 / t.w, 1 / t.h);
    v4(s.sizeScale, m.ortho ? 1 : 0, f.timeSec, s.minPx * this.dpr * this.renderScale);
    v4(s.edgeWidthScale * this.dpr * this.renderScale, s.edgeOpacity, srgbToLinear(s.dimAlpha), s.edgeCurve);
    const shading = s.mode === '2d' && s.shading === 'studio' ? 1 : s.shading === 'flat' ? 1 : 0;
    u4(this.nodeHW, this.edgeHW, shading, (s.highlightActive ? 1 : 0) | (s.arrows ? 2 : 0) | (s.edgeGradient ? 4 : 0) | (s.hoverEdgeSoft ? 8 : 0));
    // studio lights in view space
    const n = (x: number, y: number, z: number) => {
      const l = Math.hypot(x, y, z);
      return [x / l, y / l, z / l] as const;
    };
    const key = n(-0.45, 0.65, 0.6), fill = n(0.6, -0.15, 0.5);
    v4(key[0], key[1], key[2], 0); v4(0.95, 0.92, 0.88, 0);
    v4(fill[0], fill[1], fill[2], 0); v4(0.22, 0.26, 0.32, 0);
    v4(0.75, 0.82, 0.95, 0); v4(0.35, 0.3, 0.28, 0);
    v4(0.35 * s.rim, 0.42 * s.rim, 0.55 * s.rim, 3.0);
    v4(0.55, 0.38, s.outlineWidth * this.dpr * this.renderScale, s.outlineStrength);
    const acc = lin(s.accent);
    v4(acc[0], acc[1], acc[2], s.newDuration);
    const bg = lin(s.background);
    v4(bg[0], bg[1], bg[2], 1);
    const dist = Math.hypot(m.eye[0], m.eye[1], m.eye[2]);
    v4(Math.max(0, dist - f.sceneRadius * 0.2), dist + f.sceneRadius * 1.2, s.fogStrength, f.sceneRadius);
    v4(s.aoStrength, s.aoRadius, s.exposure, s.tonemap === 'aces' ? 0 : s.tonemap === 'agx' ? 1 : 2);
    const p = f.preview;
    v4(p ? p.srcSlot : -1, p ? 1 : 0, 0, p ? p.snapSlot : -1);
    v4(p ? p.to[0] : 0, p ? p.to[1] : 0, p ? p.to[2] : 0, 0);
    v4(s.ao ? 1 : 0, s.outline ? 1 : 0, s.fog ? 1 : 0, s.bloom);
    v4(this.overrideActive ? 1 : 0, this.splat ? 1 : 0, s.hoverEdgeStrength, 0);
    const pc = lin(s.pathColor);
    v4(pc[0], pc[1], pc[2], 0);
    this.device.queue.writeBuffer(this.uniform, 0, U);
  }

  private writeOverrides(ov: Map<number, [number, number, number]> | null | undefined) {
    // clear previously overridden slots
    const zero = new Float32Array(4);
    for (const s of this.lastOverrideSlots) if (!ov?.has(s)) this.device.queue.writeBuffer(this.override.buffer, s * 16, zero);
    this.lastOverrideSlots = [];
    this.overrideActive = !!ov && ov.size > 0;
    if (!ov) return;
    const v = new Float32Array(4);
    for (const [slot, p] of ov) {
      v[0] = p[0]; v[1] = p[1]; v[2] = p[2]; v[3] = 1;
      this.device.queue.writeBuffer(this.override.buffer, slot * 16, v);
      this.lastOverrideSlots.push(slot);
    }
  }

  /** Timestamp writes for the layout compute pass (index 5). */
  layoutTimestampWrites() {
    this.layoutRan = true;
    return this.tw(5);
  }
  private layoutRan = false;

  private tw(i: number) {
    const ts = this.timestamp;
    return ts ? { timestampWrites: { querySet: ts.set, beginningOfPassWriteIndex: i * 2, endOfPassWriteIndex: i * 2 + 1 } } : {};
  }

  /* ---------------------------------------------------------------- frame */

  render(f: FrameInput, target?: GPUTexture) {
    if (!this.pl || !this.targets) return;
    if (f.settings.renderScale !== this.renderScale) {
      this.renderScale = f.settings.renderScale;
      this.applySize();
    }
    this.writeOverrides(f.overrides);
    // splat when the graph is very edge-dense (hysteresis on the edge count)
    this.splat = f.settings.edgeSplat && (this.edgeHW > 1_500_000 || (this.splat && this.edgeHW > 1_000_000));
    this.ensureBindGroups();
    this.writeUniforms(f);
    const d = this.device;
    const t = this.targets;
    const curved = f.settings.edgeCurve !== 0 || this.anyCurved;
    const dense = this.stats.visibleEdges > 400_000;
    const edgeKey = curved ? 'edges' : dense ? 'edgesDense' : 'edgesStraight';
    this.argsInit[8] = curved ? (EDGE_SEGS + 1) * 2 : 4;
    this.device.queue.writeBuffer(this.args, 0, this.argsInit);
    const enc = d.createCommandEncoder({ label: 'frame' });

    if (this.splat) enc.clearBuffer(this.density);
    // layout compute (GPU layout plugs in here)
    this.layoutRan = false;
    this.computeHook?.(enc);
    const layoutRan = this.layoutRan;

    // 3. cull + LOD
    {
      const ts = this.timestamp;
      const pass = enc.beginComputePass(this.tw(0));
      const dispatch = (n: number) => {
        const groups = Math.ceil(n / 256);
        const x = Math.min(groups, 65535);
        pass.dispatchWorkgroups(Math.max(1, x), Math.max(1, Math.ceil(groups / 65535)));
      };
      pass.setPipeline(this.pl.cullNodes);
      pass.setBindGroup(0, this.bg.cullNodes[0]);
      pass.setBindGroup(1, this.bg.cullNodes[1]);
      dispatch(this.nodeHW);
      pass.setPipeline(this.pl.cullEdges);
      pass.setBindGroup(0, this.bg.cullEdges[0]);
      pass.setBindGroup(1, this.bg.cullEdges[1]);
      dispatch(this.edgeHW);
      pass.setPipeline(this.pl.finalize);
      pass.setBindGroup(1, this.bg.finalize[0]);
      pass.dispatchWorkgroups(1);
      pass.end();
    }

    // 4. opaque geometry: node impostors + point sprites
    {
      const pass = enc.beginRenderPass({
        colorAttachments: [
          { view: t.color.createView(), clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'store' },
          { view: t.normal.createView(), clearValue: [0, 0, 1, 0], loadOp: 'clear', storeOp: 'store' },
          { view: t.id.createView(), clearValue: [PICK_NONE, 0, 0, 0], loadOp: 'clear', storeOp: 'store' },
        ],
        depthStencilAttachment: { view: t.depth.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
        ...this.tw(1),
      });
      pass.setPipeline(this.pl.nodes);
      pass.setBindGroup(0, this.bg.nodes[0]);
      pass.setBindGroup(1, this.bg.nodes[1]);
      pass.drawIndirect(this.args, 0);
      pass.setPipeline(this.pl.sprites);
      pass.setBindGroup(0, this.bg.sprites[0]);
      pass.setBindGroup(1, this.bg.sprites[1]);
      pass.drawIndirect(this.args, 16);
      pass.end();
    }

    // 5. translucent edges + arrows (weighted blended OIT), also write edge ids for picking
    {
      const pass = enc.beginRenderPass({
        colorAttachments: [
          { view: t.accum.createView(), clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'store' },
          { view: t.reveal.createView(), clearValue: [1, 0, 0, 0], loadOp: 'clear', storeOp: 'store' },
          { view: t.id.createView(), loadOp: 'load', storeOp: 'store' },
        ],
        depthStencilAttachment: { view: t.depth.createView(), depthLoadOp: 'load', depthStoreOp: 'store' },
        ...this.tw(2),
      });
      pass.setPipeline(this.pl[edgeKey]);
      pass.setBindGroup(0, this.bg[edgeKey][0]);
      pass.setBindGroup(1, this.bg[edgeKey][1]);
      pass.drawIndirect(this.args, 32);
      if (f.settings.arrows) {
        pass.setPipeline(this.pl.arrows);
        pass.setBindGroup(0, this.bg.arrows[0]);
        pass.setBindGroup(1, this.bg.arrows[1]);
        pass.drawIndirect(this.args, 48);
      }
      pass.end();
    }

    // 6. SSAO (half res)
    if (f.settings.ao) {
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: t.ao.createView(), clearValue: [1, 1, 1, 1], loadOp: 'clear', storeOp: 'store' }], ...this.tw(3) });
      pass.setPipeline(this.pl.ssao);
      pass.setBindGroup(0, this.bg.ssao[0]);
      pass.setBindGroup(1, this.bg.ssao[1]);
      pass.draw(3);
      pass.end();
    }

    // 7. composite + tone map
    {
      const out = target ?? this.ctx.getCurrentTexture();
      const pass = enc.beginRenderPass({
        colorAttachments: [{ view: out.createView(), clearValue: [0, 0, 0, 1], loadOp: 'clear', storeOp: 'store' }],
        ...this.tw(4),
      });
      pass.setPipeline(this.pl.composite);
      pass.setBindGroup(0, this.bg.composite[0]);
      pass.setBindGroup(1, this.bg.composite[1]);
      pass.draw(3);
      pass.end();
    }

    // stats readback (visible counts + GPU time), non-blocking, at most one in flight
    let statBuf: GPUBuffer | null = null;
    if (this.argsReadback.length === 0) {
      statBuf = d.createBuffer({ size: 64 + 96, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      enc.copyBufferToBuffer(this.args, 0, statBuf, 0, 64);
      if (this.timestamp) {
        enc.resolveQuerySet(this.timestamp.set, 0, 12, this.timestamp.resolve, 0);
        enc.copyBufferToBuffer(this.timestamp.resolve, 0, statBuf, 64, 96);
      }
      this.argsReadback.push(statBuf);
    }
    d.queue.submit([enc.finish()]);
    if (statBuf) {
      const sb = statBuf;
      sb.mapAsync(GPUMapMode.READ).then(
        () => {
          const a = new Uint32Array(sb.getMappedRange(0, 64));
          this.stats.visibleNodes = a[1] + a[5];
          this.stats.visibleEdges = a[9];
          if (this.timestamp) {
            const ts = new BigUint64Array(sb.getMappedRange(64, 96));
            const names = ['cull', 'nodes', 'edges', 'ssao', 'composite', 'layout'];
            let total = 0;
            for (let i = 0; i < 6; i++) {
              const ns = ts[i * 2 + 1] > ts[i * 2] ? Number(ts[i * 2 + 1] - ts[i * 2]) : 0;
              if (i === 5 && !layoutRan) continue; // stale query: layout didn't run this frame
              this.stats.passMs[names[i]] = ns / 1e6;
              total += ns;
            }
            if (total > 0 && total < 1e10) this.stats.gpuMs = total / 1e6;
          }
          sb.unmap();
          sb.destroy();
          this.argsReadback = [];
        },
        () => {
          this.argsReadback = [];
        },
      );
    }
  }

  /* -------------------------------------------------------------- picking */

  private pickQueue: Promise<unknown> = Promise.resolve();

  /** Picks are serialized on one staging buffer; concurrent callers queue (never dropped). */
  pick(x: number, y: number, radiusPx = 0): Promise<number> {
    const p = this.pickQueue.then(() => this.pickNow(x, y, radiusPx));
    this.pickQueue = p.catch(() => {});
    return p;
  }

  private async pickNow(x: number, y: number, radiusPx: number): Promise<number> {
    if (!this.targets || this.pickBusy || this.disposed) return PICK_NONE;
    const t = this.targets;
    const scale = this.dpr * this.renderScale;
    const cx = Math.floor(x * scale), cy = Math.floor(y * scale);
    const r = Math.min(4, Math.ceil(radiusPx * scale));
    const size = 2 * r + 1;
    const x0 = Math.max(0, Math.min(t.w - size, cx - r)), y0 = Math.max(0, Math.min(t.h - size, cy - r));
    if (cx < 0 || cy < 0 || cx >= t.w || cy >= t.h) return PICK_NONE;
    this.pickBusy = true;
    try {
      const enc = this.device.createCommandEncoder();
      enc.copyTextureToBuffer({ texture: t.id, origin: [x0, y0] }, { buffer: this.pickBuf, bytesPerRow: 256, rowsPerImage: size }, [size, size]);
      this.device.queue.submit([enc.finish()]);
      await this.pickBuf.mapAsync(GPUMapMode.READ);
      const data = new Uint32Array(this.pickBuf.getMappedRange().slice(0));
      this.pickBuf.unmap();
      // nearest non-empty texel, nodes preferred over edges at equal distance
      let best = PICK_NONE, bestD = Infinity;
      for (let j = 0; j < size; j++) {
        for (let i = 0; i < size; i++) {
          const v = data[j * 64 + i];
          if (v === PICK_NONE) continue;
          const dx = x0 + i - cx, dy = y0 + j - cy;
          const dd = dx * dx + dy * dy + (v & 0x80000000 ? 0.5 : 0);
          if (dd < bestD) {
            bestD = dd;
            best = v;
          }
        }
      }
      return best >>> 0;
    } finally {
      this.pickBusy = false;
    }
  }

  async lasso(poly: Float32Array, m: CameraMatrices): Promise<Uint32Array> {
    if (poly.length < 6 || this.nodeHW === 0) return new Uint32Array(0);
    const d = this.device;
    const cap = this.nodeHW;
    // the lasso shader reads u.viewProj and u.viewport in css px: write a dedicated uniform copy
    const U = new Float32Array(UNIFORM_FLOATS);
    U.set(this.uniformData);
    U.set(m.viewProj, 32);
    U[64] = this.cssW;
    U[65] = this.cssH;
    const ub = d.createBuffer({ size: U.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(ub, 0, U);
    const polyBuf = d.createBuffer({ size: Math.max(16, poly.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(polyBuf, 0, poly as Float32Array<ArrayBuffer>);
    const out = d.createBuffer({ size: cap * 4 + 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const cnt = d.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    const lp = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(lp, 0, new Uint32Array([poly.length / 2, cap, 0, 0]));
    const bg0 = d.createBindGroup({ layout: this.pl.lasso.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ub } }] });
    const bg1 = d.createBindGroup({
      layout: this.pl.lasso.getBindGroupLayout(1),
      entries: [
        { binding: 0, resource: { buffer: this.pos.buffer } },
        { binding: 1, resource: { buffer: this.nattr.buffer } },
        { binding: 2, resource: { buffer: polyBuf } },
        { binding: 3, resource: { buffer: out } },
        { binding: 4, resource: { buffer: cnt } },
        { binding: 5, resource: { buffer: lp } },
      ],
    });
    const enc = d.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(this.pl.lasso);
    pass.setBindGroup(0, bg0);
    pass.setBindGroup(1, bg1);
    const groups = Math.ceil(this.nodeHW / 256);
    pass.dispatchWorkgroups(Math.min(groups, 65535), Math.ceil(groups / 65535));
    pass.end();
    const rb = d.createBuffer({ size: cap * 4 + 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    enc.copyBufferToBuffer(cnt, 0, rb, 0, 16);
    enc.copyBufferToBuffer(out, 0, rb, 16, cap * 4);
    d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const all = new Uint32Array(rb.getMappedRange());
    const n = Math.min(all[0], cap);
    const res = all.slice(4, 4 + n);
    rb.unmap();
    for (const b of [rb, ub, polyBuf, out, cnt, lp]) b.destroy();
    return res;
  }

  async readPositions(): Promise<Float32Array | null> {
    const n = this.nodeHW;
    if (!n) return new Float32Array(0);
    const rb = this.device.createBuffer({ size: n * 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.pos.buffer, 0, rb, 0, n * 16);
    this.device.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(rb.getMappedRange().slice(0));
    rb.unmap();
    rb.destroy();
    return out;
  }

  async screenshot(scale: number, f: FrameInput) {
    const prev = { w: this.cssW, h: this.cssH, dpr: this.dpr };
    this.resize(prev.w, prev.h, prev.dpr * scale);
    const t = this.targets!;
    const tex = this.device.createTexture({ size: [t.w, t.h], format: this.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    this.render(f, tex);
    const bpr = Math.ceil((t.w * 4) / 256) * 256;
    const rb = this.device.createBuffer({ size: bpr * t.h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = this.device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: tex }, { buffer: rb, bytesPerRow: bpr }, [t.w, t.h]);
    this.device.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(rb.getMappedRange());
    const data = new Uint8ClampedArray(t.w * t.h * 4);
    const bgra = this.format.startsWith('bgra');
    for (let y = 0; y < t.h; y++) {
      for (let x = 0; x < t.w; x++) {
        const s = y * bpr + x * 4, o = (y * t.w + x) * 4;
        data[o] = src[s + (bgra ? 2 : 0)];
        data[o + 1] = src[s + 1];
        data[o + 2] = src[s + (bgra ? 0 : 2)];
        data[o + 3] = 255;
      }
    }
    const res = { width: t.w, height: t.h, data };
    rb.unmap();
    rb.destroy();
    tex.destroy();
    this.resize(prev.w, prev.h, prev.dpr);
    return res;
  }

  dispose() {
    this.disposed = true;
    try {
      this.ctx?.unconfigure();
    } catch {
      /* ignore */
    }
    this.targets && destroyTargets(this.targets);
    for (const b of [this.pos, this.nattr, this.eends, this.eattr, this.override, this.visNodes, this.visSprites, this.visEdges]) b?.destroy();
    this.device?.destroy();
  }
}

function destroyTargets(t: Targets) {
  for (const k of ['color', 'normal', 'id', 'depth', 'accum', 'reveal', 'ao'] as const) t[k].destroy();
}

function mergeRanges(lists: (readonly { start: number; end: number }[] | undefined)[]): { start: number; end: number }[] {
  const all: { start: number; end: number }[] = [];
  for (const l of lists) if (l) for (const r of l) if (r.end > r.start) all.push({ start: r.start, end: r.end });
  if (all.length <= 1) return all;
  all.sort((a, b) => a.start - b.start);
  const out = [all[0]];
  for (let i = 1; i < all.length; i++) {
    const last = out[out.length - 1];
    // merge if overlapping or the gap is small (fewer, larger writeBuffer calls)
    if (all[i].start <= last.end + 256) last.end = Math.max(last.end, all[i].end);
    else out.push(all[i]);
  }
  return out;
}
