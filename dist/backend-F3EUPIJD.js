import {
  mat4
} from "./chunk-JGTIH2TR.js";
import {
  NodeFlag,
  PICK_NONE,
  srgbToLinear
} from "./chunk-5Q6X5NOI.js";

// ../core/src/render/shaders/glsl.ts
var COMMON = (
  /* glsl */
  `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform mat4 uView, uProj, uViewProj;
uniform vec4 uViewport;   // w h 1/w 1/h
uniform vec4 uP0;         // sizeScale, ortho, time, minPx
uniform vec4 uP1;         // widthScale, edgeOpacity, dimAlpha, curve
uniform uvec4 uCounts;    // nodeHW, edgeHW, shading, bits(1 highlightActive, 2 arrows, 8 soft edge hover)
uniform vec4 uAccent;     // rgb, newDur
uniform vec4 uBg;
uniform vec4 uP2;         // ambient, roughness, rim, 0
uniform vec4 uOverride;   // overrideActive, hoverEdgeStrength
uniform vec4 uPath;       // hover-path colour (linear rgb), 0
uniform sampler2D uPos;    // RGBA32F, texW wide
uniform usampler2D uAttr;  // RGBA32UI: color, sizeBits, flags, birthBits
uniform int uTexW;

const uint F_SELECTED = 1u, F_HIDDEN = 2u, F_HIGHLIGHT = 8u, F_DEAD = 16u, F_HOVERED = 32u, F_NEW = 64u, F_DIMMED = 128u, F_DRAGGING = 256u, F_SNAP = 512u, F_PATH = 1024u, E_PATH = 256u;

ivec2 texel(uint i) { return ivec2(int(i) % uTexW, int(i) / uTexW); }
vec3 nodePos(uint i) { return texelFetch(uPos, texel(i), 0).xyz; }
uvec4 nodeAttr(uint i) { return texelFetch(uAttr, texel(i), 0); }
vec3 srgbToLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c)); }
vec4 unpackColor(uint c) {
  vec4 v = vec4(float(c & 255u), float((c >> 8) & 255u), float((c >> 16) & 255u), float((c >> 24) & 255u)) / 255.0;
  return vec4(srgbToLinear(v.rgb), v.a);
}
bool alive(uint f) { return (f & (F_DEAD | F_HIDDEN)) == 0u; }
bool emphasized(uint f) { return (f & (F_HIGHLIGHT | F_SELECTED | F_HOVERED | F_DRAGGING | F_NEW | F_SNAP)) != 0u; }
bool hlActive() { return (uCounts.w & 1u) != 0u; }
bool isOrtho() { return uP0.y > 0.5; }
`
);
var GL_NODE_VS = (
  /* glsl */
  `${COMMON}
out vec3 vPos; flat out vec3 vCenter; flat out float vRadius; flat out uint vId; flat out float vFresh;
void main() {
  uint id = uint(gl_InstanceID);
  uvec4 a = nodeAttr(id);
  if (!alive(a.z) || id >= uCounts.x) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec3 c = (uView * vec4(nodePos(id), 1.0)).xyz;
  float r = uintBitsToFloat(a.y) * uP0.x;
  float age = uP0.z - uintBitsToFloat(a.w);
  float fresh = 0.0;
  if ((a.z & F_NEW) != 0u && age >= 0.0 && age < uAccent.w * 4.0) {
    float t = clamp(age / min(uAccent.w, 0.2), 0.0, 1.0);
    r *= 1.0 + 2.70158 * pow(t - 1.0, 3.0) + 1.70158 * pow(t - 1.0, 2.0);
    fresh = 1.0 - age / (uAccent.w * 4.0);
  }
  if ((a.z & (F_HOVERED | F_SNAP)) != 0u) r *= 1.12;
  float ppw = isOrtho() ? uProj[1][1] * 0.5 / uViewport.w : uProj[1][1] * 0.5 / uViewport.w / max(-c.z, 1e-4);
  r = max(r, uP0.w / ppw);
  if (!isOrtho() && -c.z + r < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  int v = gl_VertexID;
  vec2 corner = vec2(float(v & 1) * 2.0 - 1.0, float(v >> 1) * 2.0 - 1.0);
  vec3 p;
  float fringe = 1.5 / ppw;
  if (isOrtho()) { p = c + vec3(corner * (r * 1.02 + fringe), r); }
  else {
    float d = length(c);
    float s = r * d / sqrt(max(d * d - r * r, 1e-6));
    vec3 fwd = normalize(c);
    vec3 up0 = abs(fwd.y) > 0.99 ? vec3(1, 0, 0) : vec3(0, 1, 0);
    vec3 right = normalize(cross(fwd, up0));
    vec3 up = cross(right, fwd);
    p = c + (right * corner.x + up * corner.y) * (s * 1.02 + fringe);
  }
  gl_Position = uProj * vec4(p, 1.0);
  vPos = p; vCenter = c; vRadius = r; vId = id; vFresh = fresh;
}`
);
var GL_NODE_FS = (
  /* glsl */
  `${COMMON}
in vec3 vPos; flat in vec3 vCenter; flat in float vRadius; flat in uint vId; flat in float vFresh;
layout(location = 0) out vec4 oColor;
layout(location = 1) out vec4 oNormal;
layout(location = 2) out uint oId;
void main() {
  vec3 ro, rd;
  if (isOrtho()) { ro = vec3(vPos.xy, vCenter.z + vRadius * 2.0); rd = vec3(0, 0, -1); }
  else { ro = vec3(0.0); rd = normalize(vPos); }
  vec3 oc = ro - vCenter;
  float b = dot(oc, rd);
  float h = b * b - (dot(oc, oc) - vRadius * vRadius);
  float edgePx = h / max(fwidth(h), 1e-12);
  float cov = clamp(edgePx + 0.5, 0.0, 1.0);
  if (cov <= 0.0) discard;
  h = max(h, 0.0);
  vec3 hit = ro + (-b - sqrt(h)) * rd;
  vec3 n = normalize(hit - vCenter);
  vec3 v = -rd;
  uvec4 a = nodeAttr(vId);
  vec3 base = unpackColor(a.x).rgb;
  vec3 L;
  if (uCounts.z == 1u) { L = base * (0.82 + 0.18 * n.z) + base * 0.12 * max(n.y, 0.0); }
  else {
    vec3 key = normalize(vec3(-0.45, 0.65, 0.6)), fill = normalize(vec3(0.6, -0.15, 0.5));
    L = base * mix(vec3(0.35, 0.3, 0.28), vec3(0.75, 0.82, 0.95), n.y * 0.5 + 0.5) * uP2.x;
    L += base * (max(dot(n, key), 0.0) * vec3(0.95, 0.92, 0.88) + max(dot(n, fill), 0.0) * vec3(0.22, 0.26, 0.32));
    vec3 hv = normalize(v + key);
    L += pow(max(dot(n, hv), 0.0), 48.0) * 0.35 * vec3(0.95, 0.92, 0.88);
    L += pow(1.0 - max(dot(n, v), 0.0), 3.0) * vec3(0.35, 0.42, 0.55) * uP2.z;
  }
  uint f = a.z;
  float rim = pow(1.0 - max(dot(n, v), 0.0), 2.0);
  if ((f & F_SELECTED) != 0u) L = mix(L, uAccent.rgb, 0.25) + uAccent.rgb * rim * 1.5;
  if ((f & (F_HOVERED | F_SNAP)) != 0u) L = L * 1.25 + uAccent.rgb * rim * 1.2;
  if (vFresh > 0.0) L = mix(L, uAccent.rgb * 1.6, vFresh * 0.6);
  if ((f & F_PATH) != 0u && (f & F_SELECTED) == 0u) L = mix(L, uPath.rgb, 0.7);
  if ((hlActive() && !emphasized(f) && (f & F_PATH) == 0u) || (f & F_DIMMED) != 0u) L = mix(uBg.rgb, L, uP1.z);
  if (uP2.w > 0.5) L *= 1.0 - 0.55 * (1.0 - smoothstep(0.5, 2.0, edgePx));
  vec4 clip = uProj * vec4(hit, 1.0);
  gl_FragDepth = (clip.z / clip.w) * 0.5 + 0.5;
  oColor = vec4(L * cov, cov);
  oNormal = vec4(n, -hit.z);
  oId = vId;
}`
);
var GL_EDGE_VS = (
  /* glsl */
  `${COMMON}
layout(location = 0) in uvec2 aEnds;
layout(location = 1) in uvec4 aAttr;
out float vDist; flat out float vHalfCore; out vec4 vColor; flat out uint vEdge;
const int SEGS = 12;
void main() {
  uint s = aEnds.x, d = aEnds.y;
  uint ef = aAttr.w;
  uint fs = nodeAttr(s).z, fd = nodeAttr(d).z;
  if ((ef & (F_DEAD | F_HIDDEN)) != 0u || !alive(fs) || !alive(fd)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec3 pa = nodePos(s), pb = nodePos(d);
  vec3 dir = pb - pa; float L = length(dir);
  if (L > 1e-6) {
    vec3 n = dir / L;
    float ra = uintBitsToFloat(nodeAttr(s).y) * uP0.x, rb = uintBitsToFloat(nodeAttr(d).y) * uP0.x;
    if (L > ra + rb) { pa += n * ra; pb -= n * rb; }
  }
  vec4 a = uViewProj * vec4(pa, 1.0), b = uViewProj * vec4(pb, 1.0);
  if (a.w < 1e-3 && b.w < 1e-3) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  if (a.w < 1e-3) a = mix(a, b, (1e-3 - a.w) / (b.w - a.w));
  if (b.w < 1e-3) b = mix(b, a, (1e-3 - b.w) / (a.w - b.w));
  vec2 sa = a.xy / a.w * uViewport.xy * 0.5, sb = b.xy / b.w * uViewport.xy * 0.5;
  int seg = gl_VertexID >> 1;
  float side = float(gl_VertexID & 1) * 2.0 - 1.0;
  float t = float(seg) / float(SEGS);
  vec2 chord = sb - sa; float lenPx = length(chord);
  vec2 dr = lenPx > 1e-4 ? chord / lenPx : vec2(1, 0);
  vec2 perp = vec2(-dr.y, dr.x);
  float curv = uintBitsToFloat(aAttr.z) + uP1.w;
  vec2 ctrl = (sa + sb) * 0.5 + perp * curv * lenPx * 0.5;
  float omt = 1.0 - t;
  vec2 P = omt * omt * sa + 2.0 * omt * t * ctrl + t * t * sb;
  vec2 T = normalize(2.0 * omt * (ctrl - sa) + 2.0 * t * (sb - ctrl) + vec2(1e-6, 0));
  vec2 N = vec2(-T.y, T.x);
  float wpx = uintBitsToFloat(aAttr.y) * uP1.x;
  float halfW = 0.5 * max(wpx, 1.0) + 1.0;
  vec2 zw = mix(a.zw, b.zw, t);
  vec2 sp = P + N * side * halfW;
  float z = zw.x + (isOrtho() ? 2e-4 * zw.y : 0.0);
  gl_Position = vec4(sp * 2.0 * uViewport.zw * zw.y, z, zw.y);
  vDist = side * halfW; vHalfCore = halfW - 1.0;
  vec4 c = unpackColor(aAttr.x);
  float alpha = c.a * uP1.y;
  bool hl = (ef & 8u) != 0u || (emphasized(fs) && emphasized(fd));
  float hlAlpha = min(1.0, alpha * 3.0 + 0.35);
  // Soft hover (uCounts.w bit 8): the edge's own colour, hoverEdgeStrength of the way from its resting to its
  // highlighted opacity.
  bool soft = (ef & 32u) != 0u && (ef & 1u) == 0u && (uCounts.w & 8u) != 0u;
  if (!soft && ((ef & 1u) != 0u || (ef & 32u) != 0u)) { c.rgb = uAccent.rgb; alpha = 1.0; }
  else if (hlActive()) { alpha = hl ? hlAlpha : alpha * uP1.z * 0.6; }
  if (soft && !(hlActive() && hl)) alpha = mix(alpha, hlAlpha, uOverride.y);
  if ((ef & E_PATH) != 0u && (ef & 1u) == 0u) { c.rgb = uPath.rgb; alpha = 1.0; }
  if ((ef & 64u) != 0u) { c.rgb = mix(c.rgb, uAccent.rgb, 0.7); alpha = max(alpha, 0.85); }
  vColor = vec4(c.rgb, alpha * min(wpx, 1.0));
  vEdge = uint(gl_InstanceID);
}`
);
var GL_EDGE_FS = (
  /* glsl */
  `${COMMON}
in float vDist; flat in float vHalfCore; in vec4 vColor; flat in uint vEdge;
layout(location = 0) out vec4 oColor;
layout(location = 1) out vec4 oNormal;
layout(location = 2) out uint oId;
void main() {
  float a = clamp(vHalfCore + 0.5 - abs(vDist), 0.0, 1.0) * vColor.a;
  if (a < 1e-3) discard;
  oColor = vec4(vColor.rgb * a, a);
  oNormal = vec4(0.0);
  oId = vEdge | 0x80000000u;
}`
);
var GL_FULL_VS = (
  /* glsl */
  `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`
);
var GL_COMPOSITE_FS = (
  /* glsl */
  `#version 300 es
precision highp float;
precision highp usampler2D;
in vec2 vUv;
uniform sampler2D uColor;
uniform sampler2D uNormal;
uniform usampler2D uId;
uniform vec4 uBg;
uniform vec4 uOpts; // outline, outlineStrength, exposure, tonemap
out vec4 fragColor;
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
vec3 toSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }
bool isNode(uint id) { return id != 0xffffffffu && (id & 0x80000000u) == 0u; }
void main() {
  ivec2 dims = textureSize(uColor, 0);
  ivec2 px = clamp(ivec2(vUv * vec2(dims)), ivec2(0), dims - 1);
  vec4 col = texelFetch(uColor, px, 0);
  vec3 c = col.rgb + uBg.rgb * (1.0 - col.a);
  if (false) {
    uint id = texelFetch(uId, px, 0).r;
    float myD = texelFetch(uNormal, px, 0).w;
    float edge = 0.0;
    ivec2 offs[4] = ivec2[4](ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1));
    for (int k = 0; k < 4; k++) {
      ivec2 q = clamp(px + offs[k], ivec2(0), dims - 1);
      uint qid = texelFetch(uId, q, 0).r;
      float qd = texelFetch(uNormal, q, 0).w;
      if ((isNode(id) || isNode(qid)) && qid != id) {
        float a = myD > 0.0 ? myD : 1e30, b = qd > 0.0 ? qd : 1e30;
        if (a <= b + 1e-4 * a || !isNode(qid)) edge = max(edge, abs(a - b) > 0.02 * a ? 1.0 : 0.6);
      }
    }
    c = mix(c, c * (1.0 - uOpts.y), edge * (myD > 0.0 ? 1.0 : 0.5));
  }
  c *= uOpts.z;
  c = uOpts.w < 1.5 ? aces(c) : clamp(c, 0.0, 1.0);
  fragColor = vec4(toSrgb(c), 1.0);
}`
);

// ../core/src/gpu/webgl2/backend.ts
var TEX_W = 2048;
var EDGE_SEGS = 12;
function isWebGL2Available() {
  try {
    const c = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(1, 1) : document.createElement("canvas");
    const gl = c.getContext("webgl2");
    return !!gl && !!gl.getExtension("EXT_color_buffer_float");
  } catch {
    return false;
  }
}
var WebGL2Backend = class _WebGL2Backend {
  kind = "webgl2";
  stats = { visibleNodes: 0, visibleEdges: 0, gpuMs: null, passMs: {} };
  onDeviceLost;
  gl;
  canvas;
  progNode;
  progEdge;
  progComp;
  posTex;
  attrTex;
  texH = 1;
  edgeVao;
  emptyVao;
  endsBuf;
  eattrBuf;
  edgeCap = 0;
  nodeHW = 0;
  edgeHW = 0;
  fbo = null;
  rt = null;
  cssW = 1;
  cssH = 1;
  dpr = 1;
  uniformCache = /* @__PURE__ */ new Map();
  posStage = new Float32Array(0);
  attrStage = new Uint32Array(0);
  storeRef = null;
  lastFrame = null;
  static create(init) {
    return new _WebGL2Backend(init.canvas);
  }
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", { antialias: false, depth: false, alpha: false, premultipliedAlpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error("WebGL2 not available");
    if (!gl.getExtension("EXT_color_buffer_float")) throw new Error("EXT_color_buffer_float required");
    this.gl = gl;
    canvas.addEventListener?.("webglcontextlost", (e) => {
      e.preventDefault();
      this.onDeviceLost?.("webgl context lost");
    });
    this.progNode = this.program(GL_NODE_VS, GL_NODE_FS);
    this.progEdge = this.program(GL_EDGE_VS, GL_EDGE_FS);
    this.progComp = this.program(GL_FULL_VS, GL_COMPOSITE_FS);
    this.posTex = this.dataTex(gl.RGBA32F, 1);
    this.attrTex = this.dataTex(gl.RGBA32UI, 1);
    this.emptyVao = gl.createVertexArray();
    this.edgeVao = gl.createVertexArray();
    this.endsBuf = gl.createBuffer();
    this.eattrBuf = gl.createBuffer();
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
  program(vs, fs) {
    const gl = this.gl;
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error("GLSL: " + gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error("GLSL link: " + gl.getProgramInfoLog(p));
    return p;
  }
  loc(p, name) {
    let m = this.uniformCache.get(p);
    if (!m) this.uniformCache.set(p, m = /* @__PURE__ */ new Map());
    if (!m.has(name)) m.set(name, this.gl.getUniformLocation(p, name));
    return m.get(name);
  }
  dataTex(internal, h) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, internal, TEX_W, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return t;
  }
  /* -------------------------------------------------------------- sync */
  sync(store, dirty, birth) {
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
    const ranges = (lists) => {
      let lo2 = Infinity, hi2 = -1;
      for (const l of lists) for (const r of l ?? []) {
        lo2 = Math.min(lo2, r.start);
        hi2 = Math.max(hi2, r.end);
      }
      return hi2 > lo2 ? { start: lo2, end: Math.min(hi2, nHW) } : null;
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
    const mark = (l) => l?.forEach((r) => (lo = Math.min(lo, r.start), hi = Math.max(hi, r.end)));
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
  resize(cssW, cssH, dpr) {
    this.cssW = cssW;
    this.cssH = cssH;
    this.dpr = dpr;
    this.applySize(1);
  }
  applySize(scale) {
    const gl = this.gl;
    const w = Math.max(1, Math.round(this.cssW * this.dpr * scale)), h = Math.max(1, Math.round(this.cssH * this.dpr * scale));
    const c = this.canvas;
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
    const tex = (internal) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, internal, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      return t;
    };
    const color = tex(gl.RGBA16F), normal = tex(gl.RGBA16F), id = tex(gl.R32UI);
    const depth = gl.createRenderbuffer();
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
  setCommon(p, f) {
    const gl = this.gl, m = f.matrices, s = f.settings, rt = this.rt;
    const L = (n) => this.loc(p, n);
    const fix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 2, 0, 0, 0, -1, 1]);
    const proj = mat4.multiply(mat4.create(), fix, m.proj);
    const vp = mat4.multiply(mat4.create(), proj, m.view);
    gl.uniformMatrix4fv(L("uView"), false, m.view);
    gl.uniformMatrix4fv(L("uProj"), false, proj);
    gl.uniformMatrix4fv(L("uViewProj"), false, vp);
    gl.uniform4f(L("uViewport"), rt.w, rt.h, 1 / rt.w, 1 / rt.h);
    gl.uniform4f(L("uP0"), s.sizeScale, m.ortho ? 1 : 0, f.timeSec, s.minPx * this.dpr);
    gl.uniform4f(L("uP1"), s.edgeWidthScale * this.dpr, s.edgeOpacity, srgbToLinear(s.dimAlpha), s.edgeCurve);
    const shading = s.mode === "2d" || s.shading === "flat" ? 1 : 0;
    gl.uniform4ui(L("uCounts"), this.nodeHW, this.edgeHW, shading, (s.highlightActive ? 1 : 0) | (s.arrows ? 2 : 0) | (s.hoverEdgeSoft ? 8 : 0));
    const acc = s.accent.map(srgbToLinear), bg = s.background.map(srgbToLinear);
    gl.uniform4f(L("uAccent"), acc[0], acc[1], acc[2], s.newDuration);
    gl.uniform4f(L("uBg"), bg[0], bg[1], bg[2], 1);
    gl.uniform4f(L("uOverride"), 0, s.hoverEdgeStrength, 0, 0);
    const pc = s.pathColor.map(srgbToLinear);
    gl.uniform4f(L("uPath"), pc[0], pc[1], pc[2], 0);
    gl.uniform4f(L("uP2"), 0.55, 0.38, s.rim, s.outline ? 1 : 0);
    gl.uniform1i(L("uTexW"), TEX_W);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.posTex);
    gl.uniform1i(L("uPos"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.attrTex);
    gl.uniform1i(L("uAttr"), 1);
  }
  render(f) {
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
    gl.depthMask(true);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.progNode);
    this.setCommon(this.progNode, f);
    gl.bindVertexArray(this.emptyVao);
    if (this.nodeHW) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.nodeHW);
    gl.depthMask(false);
    gl.useProgram(this.progEdge);
    this.setCommon(this.progEdge, f);
    gl.bindVertexArray(this.edgeVao);
    if (this.edgeHW) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (EDGE_SEGS + 1) * 2, this.edgeHW);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, rt.w, rt.h);
    gl.useProgram(this.progComp);
    gl.bindVertexArray(this.emptyVao);
    const s = f.settings;
    const bg = s.background.map(srgbToLinear);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, rt.color);
    gl.uniform1i(this.loc(this.progComp, "uColor"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, rt.normal);
    gl.uniform1i(this.loc(this.progComp, "uNormal"), 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, rt.id);
    gl.uniform1i(this.loc(this.progComp, "uId"), 2);
    gl.uniform4f(this.loc(this.progComp, "uBg"), bg[0], bg[1], bg[2], 1);
    gl.uniform4f(this.loc(this.progComp, "uOpts"), s.outline ? 1 : 0, s.outlineStrength, s.exposure, s.tonemap === "none" ? 2 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.stats.visibleNodes = this.nodeHW;
    this.stats.visibleEdges = this.edgeHW;
  }
  /** Overrides on WebGL2: patch the position texture directly (and restore after). */
  overridden = /* @__PURE__ */ new Set();
  applyOverrides(f) {
    const ov = f.overrides;
    const store = this.storeRef;
    if (!store) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.posTex);
    const write = (slot, p) => gl.texSubImage2D(gl.TEXTURE_2D, 0, slot % TEX_W, Math.floor(slot / TEX_W), 1, 1, gl.RGBA, gl.FLOAT, new Float32Array([p[0], p[1], p[2], 0]));
    for (const s of this.overridden) if (!ov?.has(s)) write(s, store.nodes.position.subarray(s * 4, s * 4 + 4));
    this.overridden.clear();
    if (ov) for (const [s, p] of ov) {
      write(s, p);
      this.overridden.add(s);
    }
  }
  async pick(x, y, radiusPx = 0) {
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
        const d = dx * dx + dy * dy + (v & 2147483648 ? 0.5 : 0);
        if (d < bestD) {
          bestD = d;
          best = v;
        }
      }
    return best >>> 0;
  }
  /** CPU lasso (WebGL2 has no compute): project live nodes, point-in-polygon in css px. */
  async lasso(poly, m) {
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
    const out = [];
    for (let s = 0; s < store.nodeHighWater; s++) {
      if (F[s] & (NodeFlag.DEAD | NodeFlag.HIDDEN)) continue;
      const x = P[s * 4], y = P[s * 4 + 1], z = P[s * 4 + 2];
      const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
      if (w <= 0) continue;
      const sx = ((vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / w * 0.5 + 0.5) * this.cssW;
      const sy = (0.5 - (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / w * 0.5) * this.cssH;
      if (sx < minX || sx > maxX || sy < minY || sy > maxY) continue;
      let inside = false;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const ax = poly[i * 2], ay = poly[i * 2 + 1], bx = poly[j * 2], by = poly[j * 2 + 1];
        if (ay > sy !== by > sy && sx < (bx - ax) * (sy - ay) / (by - ay) + ax) inside = !inside;
      }
      if (inside) out.push(s);
    }
    return Uint32Array.from(out);
  }
  async screenshot(scale, f) {
    this.applySize(scale);
    this.render(f);
    const gl = this.gl, rt = this.rt;
    const data = new Uint8ClampedArray(rt.w * rt.h * 4);
    gl.readPixels(0, 0, rt.w, rt.h, gl.RGBA, gl.UNSIGNED_BYTE, data);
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
    const ext = this.gl.getExtension("WEBGL_lose_context");
    ext?.loseContext();
  }
};
export {
  WebGL2Backend,
  isWebGL2Available
};
