import type { CameraMatrices } from '../../camera/camera';
import { mat4 } from '../../camera/math';
import type { FrameInput, FrameStats, RenderBackend } from '../../render/backend';
import { srgbToLinear } from '../../render/settings';
import { GL_COMPOSITE_FS, GL_EDGE_FS, GL_EDGE_VS, GL_FULL_VS, GL_NODE_FS, GL_NODE_VS } from '../../render/shaders/glsl';
import { NodeFlag, PICK_NONE, type DirtySet, type GraphStore } from '../../types';

const TEX_W = 2048;
const EDGE_SEGS = 12;

export function isWebGL2Available(): boolean {
  try {
    const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    const gl = c.getContext('webgl2') as WebGL2RenderingContext | null;
    return !!gl && !!gl.getExtension('EXT_color_buffer_float');
  } catch {
    return false;
  }
}

/**
 * WebGL2 fallback: same frame graph minus compute. Node data lives in float/uint textures,
 * nodes and edges are instanced draws over all slots (dead/hidden ones collapse in the VS),
 * culling is the rasterizer's clip, picking reads the ID attachment.
 * SSAO/fog/bloom are omitted on this path (quality knobs), outlines and tone mapping are kept.
 */
export class WebGL2Backend implements RenderBackend {
  readonly kind = 'webgl2' as const;
  stats: FrameStats = { visibleNodes: 0, visibleEdges: 0, gpuMs: null, passMs: {} };
  onDeviceLost?: (reason: string) => void;
  private gl: WebGL2RenderingContext;
  private canvas: HTMLCanvasElement | OffscreenCanvas;
  private progNode: WebGLProgram;
  private progEdge: WebGLProgram;
  private progComp: WebGLProgram;
  private posTex: WebGLTexture;
  private attrTex: WebGLTexture;
  private texH = 1;
  private edgeVao: WebGLVertexArrayObject;
  private emptyVao: WebGLVertexArrayObject;
  private endsBuf: WebGLBuffer;
  private eattrBuf: WebGLBuffer;
  private edgeCap = 0;
  private nodeHW = 0;
  private edgeHW = 0;
  private fbo: WebGLFramebuffer | null = null;
  private rt: { color: WebGLTexture; normal: WebGLTexture; id: WebGLTexture; depth: WebGLRenderbuffer; w: number; h: number } | null = null;
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;
  private uniformCache = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private posStage = new Float32Array(0);
  private attrStage = new Uint32Array(0);
  private storeRef: GraphStore | null = null;
  private lastFrame: FrameInput | null = null;

  static create(init: { canvas: HTMLCanvasElement | OffscreenCanvas }): WebGL2Backend {
    return new WebGL2Backend(init.canvas);
  }

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { antialias: false, depth: false, alpha: false, premultipliedAlpha: false, preserveDrawingBuffer: false }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('WebGL2 not available');
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('EXT_color_buffer_float required');
    this.gl = gl;
    (canvas as HTMLCanvasElement).addEventListener?.('webglcontextlost', (e) => {
      e.preventDefault();
      this.onDeviceLost?.('webgl context lost');
    });
    this.progNode = this.program(GL_NODE_VS, GL_NODE_FS);
    this.progEdge = this.program(GL_EDGE_VS, GL_EDGE_FS);
    this.progComp = this.program(GL_FULL_VS, GL_COMPOSITE_FS);
    this.posTex = this.dataTex(gl.RGBA32F, 1);
    this.attrTex = this.dataTex(gl.RGBA32UI, 1);
    this.emptyVao = gl.createVertexArray()!;
    this.edgeVao = gl.createVertexArray()!;
    this.endsBuf = gl.createBuffer()!;
    this.eattrBuf = gl.createBuffer()!;
    gl.bindVertexArray(this.edgeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.endsBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribIPointer(0, 2, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.eattrBuf);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribIPointer(1, 4, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);
  }

  private program(vs: string, fs: string) {
    const gl = this.gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('GLSL: ' + gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('GLSL link: ' + gl.getProgramInfoLog(p));
    return p;
  }

  private loc(p: WebGLProgram, name: string) {
    let m = this.uniformCache.get(p);
    if (!m) this.uniformCache.set(p, (m = new Map()));
    if (!m.has(name)) m.set(name, this.gl.getUniformLocation(p, name));
    return m.get(name)!;
  }

  private dataTex(internal: number, h: number) {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, internal, TEX_W, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return t;
  }

  /* -------------------------------------------------------------- sync */

  sync(store: GraphStore, dirty: DirtySet, birth: Float32Array) {
    const gl = this.gl;
    this.storeRef = store;
    const nHW = store.nodeHighWater, eHW = store.edgeHighWater;
    const needRows = Math.max(1, Math.ceil(store.nodeCapacity / TEX_W));
    let fullNodes = this.nodeHW === 0 || dirty.nodesGrown;
    if (needRows > this.texH) {
      gl.deleteTexture(this.posTex);
      gl.deleteTexture(this.attrTex);
      this.texH = needRows;
      this.posTex = this.dataTex(gl.RGBA32F, needRows);
      this.attrTex = this.dataTex(gl.RGBA32UI, needRows);
      fullNodes = true;
    }
    const N = store.nodes;
    const ranges = (lists: ({ start: number; end: number }[] | undefined)[]) => {
      let lo = Infinity, hi = -1;
      for (const l of lists) for (const r of l ?? []) {
        lo = Math.min(lo, r.start);
        hi = Math.max(hi, r.end);
      }
      return hi > lo ? { start: lo, end: Math.min(hi, nHW) } : null;
    };
    const posR = fullNodes ? { start: 0, end: nHW } : ranges([dirty.nodes.position, nHW > this.nodeHW ? [{ start: this.nodeHW, end: nHW }] : []]);
    const attrR = fullNodes ? { start: 0, end: nHW } : ranges([dirty.nodes.color, dirty.nodes.size, dirty.nodes.flags, nHW > this.nodeHW ? [{ start: this.nodeHW, end: nHW }] : []]);
    if (posR && posR.end > posR.start) {
      const r0 = Math.floor(posR.start / TEX_W), r1 = Math.floor((posR.end - 1) / TEX_W);
      const count = (r1 - r0 + 1) * TEX_W;
      if (this.posStage.length < count * 4) this.posStage = new Float32Array(count * 4);
      const src = N.position.subarray(r0 * TEX_W * 4, Math.min(N.position.length, (r1 + 1) * TEX_W * 4));
      this.posStage.set(src);
      gl.bindTexture(gl.TEXTURE_2D, this.posTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, r0, TEX_W, r1 - r0 + 1, gl.RGBA, gl.FLOAT, this.posStage, 0);
    }
    if (attrR && attrR.end > attrR.start) {
      const r0 = Math.floor(attrR.start / TEX_W), r1 = Math.floor((attrR.end - 1) / TEX_W);
      const count = (r1 - r0 + 1) * TEX_W;
      if (this.attrStage.length < count * 4) this.attrStage = new Uint32Array(count * 4);
      const f = new Float32Array(this.attrStage.buffer);
      const base = r0 * TEX_W;
      const end = Math.min(base + count, nHW);
      for (let i = base, k = 0; i < end; i++, k += 4) {
        this.attrStage[k] = N.color[i];
        f[k + 1] = N.size[i];
        this.attrStage[k + 2] = N.flags[i];
        f[k + 3] = birth[i] ?? -1e9;
      }
      for (let i = end, k = (end - base) * 4; i < base + count; i++, k += 4) this.attrStage[k + 2] = NodeFlag.DEAD;
      gl.bindTexture(gl.TEXTURE_2D, this.attrTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, r0, TEX_W, r1 - r0 + 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, this.attrStage, 0);
    }

    // edges: interleave into instance buffers
    const E = store.edges;
    let fullEdges = this.edgeHW === 0 || dirty.edgesGrown || store.edgeCapacity > this.edgeCap;
    if (store.edgeCapacity > this.edgeCap) {
      this.edgeCap = store.edgeCapacity;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.endsBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.edgeCap * 8, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.eattrBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.edgeCap * 16, gl.DYNAMIC_DRAW);
      fullEdges = true;
    }
    let lo = Infinity, hi = -1;
    const mark = (l?: { start: number; end: number }[]) => l?.forEach((r) => ((lo = Math.min(lo, r.start)), (hi = Math.max(hi, r.end))));
    if (fullEdges) {
      lo = 0;
      hi = eHW;
    } else {
      [dirty.edges.src, dirty.edges.dst, dirty.edges.color, dirty.edges.width, dirty.edges.curvature, dirty.edges.flags].forEach(mark);
      if (eHW > this.edgeHW) mark([{ start: this.edgeHW, end: eHW }]);
    }
    hi = Math.min(hi, eHW);
    if (hi > lo) {
      const n = hi - lo;
      const ends = new Uint32Array(n * 2), attr = new Uint32Array(n * 4), af = new Float32Array(attr.buffer);
      for (let i = 0; i < n; i++) {
        const e = lo + i;
        ends[i * 2] = E.src[e];
        ends[i * 2 + 1] = E.dst[e];
        attr[i * 4] = E.color[e];
        af[i * 4 + 1] = E.width[e];
        af[i * 4 + 2] = E.curvature[e];
        attr[i * 4 + 3] = E.flags[e];
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.endsBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, lo * 8, ends);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.eattrBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, lo * 16, attr);
    }
    this.nodeHW = nHW;
    this.edgeHW = eHW;
  }

  /* ------------------------------------------------------------ targets */

  resize(cssW: number, cssH: number, dpr: number) {
    this.cssW = cssW;
    this.cssH = cssH;
    this.dpr = dpr;
    this.applySize(1);
  }

  private applySize(scale: number) {
    const gl = this.gl;
    const w = Math.max(1, Math.round(this.cssW * this.dpr * scale)), h = Math.max(1, Math.round(this.cssH * this.dpr * scale));
    const c = this.canvas as HTMLCanvasElement;
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    if (this.rt && this.rt.w === w && this.rt.h === h) return;
    if (this.rt) {
      gl.deleteTexture(this.rt.color);
      gl.deleteTexture(this.rt.normal);
      gl.deleteTexture(this.rt.id);
      gl.deleteRenderbuffer(this.rt.depth);
    }
    const tex = (internal: number) => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, internal, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      return t;
    };
    const color = tex(gl.RGBA16F), normal = tex(gl.RGBA16F), id = tex(gl.R32UI);
    const depth = gl.createRenderbuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT32F, w, h);
    this.fbo ??= gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, normal, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, gl.TEXTURE_2D, id, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.rt = { color, normal, id, depth, w, h };
  }

  /* -------------------------------------------------------------- frame */

  private setCommon(p: WebGLProgram, f: FrameInput) {
    const gl = this.gl, m = f.matrices, s = f.settings, rt = this.rt!;
    const L = (n: string) => this.loc(p, n);
    // GL clip z is [-1,1]: convert the WebGPU [0,1] projection
    const fix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 2, 0, 0, 0, -1, 1]);
    const proj = mat4.multiply(mat4.create(), fix, m.proj);
    const vp = mat4.multiply(mat4.create(), proj, m.view);
    gl.uniformMatrix4fv(L('uView'), false, m.view);
    gl.uniformMatrix4fv(L('uProj'), false, proj);
    gl.uniformMatrix4fv(L('uViewProj'), false, vp);
    gl.uniform4f(L('uViewport'), rt.w, rt.h, 1 / rt.w, 1 / rt.h);
    gl.uniform4f(L('uP0'), s.sizeScale, m.ortho ? 1 : 0, f.timeSec, s.minPx * this.dpr);
    gl.uniform4f(L('uP1'), s.edgeWidthScale * this.dpr, s.edgeOpacity, srgbToLinear(s.dimAlpha), s.edgeCurve);
    const shading = s.mode === '2d' || s.shading === 'flat' ? 1 : 0;
    gl.uniform4ui(L('uCounts'), this.nodeHW, this.edgeHW, shading, (s.highlightActive ? 1 : 0) | (s.arrows ? 2 : 0) | (s.hoverEdgeSoft ? 8 : 0));
    const acc = s.accent.map(srgbToLinear), bg = s.background.map(srgbToLinear);
    gl.uniform4f(L('uAccent'), acc[0], acc[1], acc[2], s.newDuration);
    gl.uniform4f(L('uBg'), bg[0], bg[1], bg[2], 1);
    gl.uniform4f(L('uOverride'), 0, s.hoverEdgeStrength, 0, 0);
    const pc = s.pathColor.map(srgbToLinear);
    gl.uniform4f(L('uPath'), pc[0], pc[1], pc[2], 0);
    gl.uniform4f(L('uP2'), 0.55, 0.38, s.rim, s.outline ? 1 : 0);
    gl.uniform1i(L('uTexW'), TEX_W);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.posTex);
    gl.uniform1i(L('uPos'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.attrTex);
    gl.uniform1i(L('uAttr'), 1);
  }

  render(f: FrameInput) {
    const gl = this.gl;
    if (!this.rt) return;
    this.lastFrame = f;
    this.applyOverrides(f);
    const rt = this.rt;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, rt.w, rt.h);
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
    gl.clearBufferfv(gl.COLOR, 1, [0, 0, 1, 0]);
    gl.clearBufferuiv(gl.COLOR, 2, [PICK_NONE, 0, 0, 0]);
    gl.clearBufferfv(gl.DEPTH, 0, [1]);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);

    // nodes (opaque, frag depth)
    gl.depthMask(true);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.progNode);
    this.setCommon(this.progNode, f);
    gl.bindVertexArray(this.emptyVao);
    if (this.nodeHW) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.nodeHW);

    // edges (translucent, premultiplied over, no depth write)
    gl.depthMask(false);
    gl.useProgram(this.progEdge);
    this.setCommon(this.progEdge, f);
    gl.bindVertexArray(this.edgeVao);
    if (this.edgeHW) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (EDGE_SEGS + 1) * 2, this.edgeHW);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);

    // composite
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, rt.w, rt.h);
    gl.useProgram(this.progComp);
    gl.bindVertexArray(this.emptyVao);
    const s = f.settings;
    const bg = s.background.map(srgbToLinear);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, rt.color);
    gl.uniform1i(this.loc(this.progComp, 'uColor'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, rt.normal);
    gl.uniform1i(this.loc(this.progComp, 'uNormal'), 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, rt.id);
    gl.uniform1i(this.loc(this.progComp, 'uId'), 2);
    gl.uniform4f(this.loc(this.progComp, 'uBg'), bg[0], bg[1], bg[2], 1);
    gl.uniform4f(this.loc(this.progComp, 'uOpts'), s.outline ? 1 : 0, s.outlineStrength, s.exposure, s.tonemap === 'none' ? 2 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.stats.visibleNodes = this.nodeHW;
    this.stats.visibleEdges = this.edgeHW;
  }

  /** Overrides on WebGL2: patch the position texture directly (and restore after). */
  private overridden = new Set<number>();
  private applyOverrides(f: FrameInput) {
    const ov = f.overrides;
    const store = this.storeRef;
    if (!store) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.posTex);
    const write = (slot: number, p: ArrayLike<number>) =>
      gl.texSubImage2D(gl.TEXTURE_2D, 0, slot % TEX_W, Math.floor(slot / TEX_W), 1, 1, gl.RGBA, gl.FLOAT, new Float32Array([p[0], p[1], p[2], 0]));
    for (const s of this.overridden) if (!ov?.has(s)) write(s, store.nodes.position.subarray(s * 4, s * 4 + 4));
    this.overridden.clear();
    if (ov) for (const [s, p] of ov) {
      write(s, p);
      this.overridden.add(s);
    }
  }

  async pick(x: number, y: number, radiusPx = 0): Promise<number> {
    const gl = this.gl, rt = this.rt;
    if (!rt) return PICK_NONE;
    const cx = Math.floor(x * this.dpr), cy = rt.h - 1 - Math.floor(y * this.dpr);
    if (cx < 0 || cy < 0 || cx >= rt.w || cy >= rt.h) return PICK_NONE;
    const r = Math.min(4, Math.ceil(radiusPx * this.dpr));
    const size = 2 * r + 1;
    const x0 = Math.max(0, Math.min(rt.w - size, cx - r)), y0 = Math.max(0, Math.min(rt.h - size, cy - r));
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.fbo);
    gl.readBuffer(gl.COLOR_ATTACHMENT2);
    const buf = new Uint32Array(size * size * 4);
    gl.readPixels(x0, y0, size, size, gl.RGBA_INTEGER, gl.UNSIGNED_INT, buf);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    let best = PICK_NONE, bestD = Infinity;
    for (let j = 0; j < size; j++)
      for (let i = 0; i < size; i++) {
        const v = buf[(j * size + i) * 4];
        if (v === PICK_NONE) continue;
        const dx = x0 + i - cx, dy = y0 + j - cy;
        const d = dx * dx + dy * dy + (v & 0x80000000 ? 0.5 : 0);
        if (d < bestD) {
          bestD = d;
          best = v;
        }
      }
    return best >>> 0;
  }

  /** CPU lasso (WebGL2 has no compute): project live nodes, point-in-polygon in css px. */
  async lasso(poly: Float32Array, m: CameraMatrices): Promise<Uint32Array> {
    const store = this.storeRef;
    if (!store) return new Uint32Array(0);
    const P = store.nodes.position, F = store.nodes.flags, vp = m.viewProj;
    const n = poly.length / 2;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      minX = Math.min(minX, poly[i * 2]);
      maxX = Math.max(maxX, poly[i * 2]);
      minY = Math.min(minY, poly[i * 2 + 1]);
      maxY = Math.max(maxY, poly[i * 2 + 1]);
    }
    const out: number[] = [];
    for (let s = 0; s < store.nodeHighWater; s++) {
      if (F[s] & (NodeFlag.DEAD | NodeFlag.HIDDEN)) continue;
      const x = P[s * 4], y = P[s * 4 + 1], z = P[s * 4 + 2];
      const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
      if (w <= 0) continue;
      const sx = (((vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / w) * 0.5 + 0.5) * this.cssW;
      const sy = (0.5 - ((vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / w) * 0.5) * this.cssH;
      if (sx < minX || sx > maxX || sy < minY || sy > maxY) continue;
      let inside = false;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const ax = poly[i * 2], ay = poly[i * 2 + 1], bx = poly[j * 2], by = poly[j * 2 + 1];
        if (ay > sy !== by > sy && sx < ((bx - ax) * (sy - ay)) / (by - ay) + ax) inside = !inside;
      }
      if (inside) out.push(s);
    }
    return Uint32Array.from(out);
  }

  async screenshot(scale: number, f: FrameInput) {
    this.applySize(scale);
    this.render(f);
    const gl = this.gl, rt = this.rt!;
    const data = new Uint8ClampedArray(rt.w * rt.h * 4);
    gl.readPixels(0, 0, rt.w, rt.h, gl.RGBA, gl.UNSIGNED_BYTE, data);
    // flip Y
    const row = rt.w * 4, tmp = new Uint8ClampedArray(row);
    for (let y = 0; y < rt.h >> 1; y++) {
      const a = y * row, b = (rt.h - 1 - y) * row;
      tmp.set(data.subarray(a, a + row));
      data.copyWithin(a, b, b + row);
      data.set(tmp, b);
    }
    const res = { width: rt.w, height: rt.h, data };
    this.applySize(1);
    if (this.lastFrame) this.render(this.lastFrame);
    return res;
  }

  dispose() {
    const ext = this.gl.getExtension('WEBGL_lose_context');
    ext?.loseContext();
  }
}
