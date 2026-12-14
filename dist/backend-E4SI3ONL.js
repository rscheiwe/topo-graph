import {
  GrowableBuffer,
  Packer
} from "./chunk-TLINECK3.js";
import {
  PICK_NONE,
  srgbToLinear
} from "./chunk-5Q6X5NOI.js";

// ../core/src/render/shaders/wgsl.ts
var UNIFORM_FLOATS = 164;
var PRELUDE = (
  /* wgsl */
  `
struct U {
  view: mat4x4f,
  proj: mat4x4f,
  viewProj: mat4x4f,
  invProj: mat4x4f,
  viewport: vec4f,   // w, h, 1/w, 1/h
  p0: vec4f,         // sizeScale, ortho, timeSec, minPx
  p1: vec4f,         // widthScale, edgeOpacity, dimAlpha, curve
  counts: vec4u,     // nodeHW, edgeHW, shading(0 studio,1 flat,2 matcap), bits(1 highlightActive, 2 arrows, 4 gradient, 8 soft edge hover)
  keyDir: vec4f, keyCol: vec4f, fillDir: vec4f, fillCol: vec4f,
  skyCol: vec4f, groundCol: vec4f,
  rimCol: vec4f,     // rgb, rimPow
  p2: vec4f,         // ambient, roughness, outlineWidth, outlineStrength
  accent: vec4f,     // rgb, newDurationSec
  bg: vec4f,         // linear rgb, 1
  fog: vec4f,        // start, end (view depth), strength, sceneRadius
  p3: vec4f,         // aoStrength, aoRadius(world), exposure, tonemap(0 aces, 1 agx, 2 none)
  preview: vec4f,    // srcSlot(as f32), active, dash, snapSlot(-1 none)
  previewPt: vec4f,  // world xyz of pointer end
  p4: vec4f,         // aoEnabled, outlineEnabled, fogEnabled, bloom
  p5: vec4f,         // overrideActive, labelPx, hoverEdgeStrength, spare
  path: vec4f,       // hover-path colour (linear rgb), 0
}
@group(0) @binding(0) var<uniform> u: U;

const F_SELECTED: u32 = 1u; const F_HIDDEN: u32 = 2u; const F_PINNED: u32 = 4u; const F_HIGHLIGHT: u32 = 8u;
const F_DEAD: u32 = 16u; const F_HOVERED: u32 = 32u; const F_NEW: u32 = 64u; const F_DIMMED: u32 = 128u;
const F_DRAGGING: u32 = 256u; const F_SNAP: u32 = 512u; const F_PATH: u32 = 1024u;
const E_PATH: u32 = 256u;
const E_DIRECTED: u32 = 4u;
const PICK_EDGE_BIT: u32 = 0x80000000u;
const PICK_NONE: u32 = 0xffffffffu;

fn srgbToLinear(c: vec3f) -> vec3f {
  return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}
fn unpackColor(c: u32) -> vec4f {
  let v = unpack4x8unorm(c);
  return vec4f(srgbToLinear(v.rgb), v.a);
}
fn isAlive(f: u32) -> bool { return (f & (F_DEAD | F_HIDDEN)) == 0u; }
fn emphasized(f: u32) -> bool { return (f & (F_HIGHLIGHT | F_SELECTED | F_HOVERED | F_DRAGGING | F_NEW | F_SNAP)) != 0u; }
fn highlightActive() -> bool { return (u.counts.w & 1u) != 0u; }
fn isOrtho() -> bool { return u.p0.y > 0.5; }
`
);
var CULL = (
  /* wgsl */
  `
${PRELUDE}
@group(1) @binding(0) var<storage, read> pos: array<vec4f>;
@group(1) @binding(1) var<storage, read> nattr: array<vec4u>;
@group(1) @binding(2) var<storage, read> eends: array<vec2u>;
@group(1) @binding(3) var<storage, read> eattr: array<vec4u>;
@group(1) @binding(4) var<storage, read_write> visNodes: array<u32>;
@group(1) @binding(5) var<storage, read_write> visSprites: array<u32>;
@group(1) @binding(6) var<storage, read_write> visEdges: array<u32>;
@group(1) @binding(7) var<storage, read_write> args: array<atomic<u32>>;
@group(1) @binding(8) var<storage, read> ovr: array<vec4f>;
@group(1) @binding(9) var<storage, read_write> density: array<atomic<u32>>;

fn nsizeOf(i: u32) -> f32 { return bitcast<f32>(nattr[i].y); }
fn nflagsOf(i: u32) -> u32 { return nattr[i].z; }
fn ncolorOf(i: u32) -> u32 { return nattr[i].x; }
fn birthOf(i: u32) -> f32 { return bitcast<f32>(nattr[i].w); }

fn esrcOf(e: u32) -> u32 { return eends[e].x; }
fn edstOf(e: u32) -> u32 { return eends[e].y; }
fn ecolorOf(e: u32) -> u32 { return eattr[e].x; }
fn ewidthOf(e: u32) -> f32 { return bitcast<f32>(eattr[e].y); }
fn ecurvOf(e: u32) -> f32 { return bitcast<f32>(eattr[e].z); }
fn eflagsOf(e: u32) -> u32 { return eattr[e].w; }

fn nodePos(i: u32) -> vec3f {
  if (u.p5.x > 0.5) { let o = ovr[i]; if (o.w > 0.5) { return o.xyz; } }
  return pos[i].xyz;
}

// args layout: [0..3] nodes {vtx, inst, first, firstInst}, [4..7] sprites, [8..11] edges, [12..15] arrows
// Visible lists are compacted with workgroup-local counters + one global atomic per workgroup.
var<workgroup> wgN: atomic<u32>;
var<workgroup> wgS: atomic<u32>;
var<workgroup> baseN: u32;
var<workgroup> baseS: u32;

fn classifyNode(i: u32) -> u32 {
  // 0 = culled, 1 = impostor, 2 = sprite
  if (i >= u.counts.x) { return 0u; }
  let f = nflagsOf(i);
  if (!isAlive(f)) { return 0u; }
  let p = nodePos(i);
  let r = nsizeOf(i) * u.p0.x;
  let c = u.viewProj * vec4f(p, 1.0);
  let vc = u.view * vec4f(p, 1.0);
  var rpx: f32;
  if (isOrtho()) { rpx = r * u.proj[1][1] * 0.5 * u.viewport.y; }
  else {
    if (-vc.z + r < 0.0) { return 0u; }
    rpx = r * u.proj[1][1] * 0.5 * u.viewport.y / max(-vc.z, 1e-4);
  }
  let ndc = c.xy / max(c.w, 1e-6);
  let mx = rpx * 2.0 * u.viewport.z + 0.002;
  let my = rpx * 2.0 * u.viewport.w + 0.002;
  if (c.w > 0.0 && (ndc.x < -1.0 - mx || ndc.x > 1.0 + mx || ndc.y < -1.0 - my || ndc.y > 1.0 + my)) { return 0u; }
  if (c.w > 0.0 && (c.z / c.w > 1.0)) { return 0u; }
  if (rpx < 1.5 && !emphasized(f)) { return 2u; }
  return 1u;
}

@compute @workgroup_size(256)
fn cullNodes(@builtin(global_invocation_id) gid: vec3u, @builtin(local_invocation_index) lid: u32, @builtin(num_workgroups) nwg: vec3u) {
  let i = gid.x + gid.y * nwg.x * 256u;
  if (lid == 0u) { atomicStore(&wgN, 0u); atomicStore(&wgS, 0u); }
  workgroupBarrier();
  let kind = classifyNode(i);
  var local = 0u;
  if (kind == 1u) { local = atomicAdd(&wgN, 1u); }
  if (kind == 2u) { local = atomicAdd(&wgS, 1u); }
  workgroupBarrier();
  if (lid == 0u) {
    baseN = atomicAdd(&args[1], atomicLoad(&wgN));
    baseS = atomicAdd(&args[5], atomicLoad(&wgS));
  }
  workgroupBarrier();
  if (kind == 1u) { visNodes[baseN + local] = i; }
  if (kind == 2u) { visSprites[baseS + local] = i; }
}

fn edgeVisible(e: u32) -> bool {
  if (e >= u.counts.y) { return false; }
  let f = eflagsOf(e);
  if (!isAlive(f)) { return false; }
  let s = esrcOf(e); let d = edstOf(e);
  if (!isAlive(nflagsOf(s)) || !isAlive(nflagsOf(d))) { return false; }
  let a = u.viewProj * vec4f(nodePos(s), 1.0);
  let b = u.viewProj * vec4f(nodePos(d), 1.0);
  if (a.w <= 0.0 && b.w <= 0.0) { return false; }
  if (a.w > 0.0 && b.w > 0.0) {
    let na = a.xyz / a.w; let nb = b.xyz / b.w;
    let lo = min(na, nb); let hi = max(na, nb);
    let m = 0.25 * max(hi.x - lo.x, hi.y - lo.y) * abs(u.p1.w) + 0.01;
    if (hi.x < -1.0 - m || lo.x > 1.0 + m || hi.y < -1.0 - m || lo.y > 1.0 + m) { return false; }
    let lenPx = length((nb.xy - na.xy) * 0.5 * u.viewport.xy);
    if (lenPx < 0.35) { return false; }
    // density splatting (T39): tiny edges in very dense views accumulate into a half-res buffer
    if (u.p5.y > 0.5 && lenPx < 3.0 && (f & 0x169u) == 0u && !emphasized(nflagsOf(s)) && !emphasized(nflagsOf(d))) {
      let mid = (na.xy + nb.xy) * 0.5;
      let hw = vec2u(u32(ceil(u.viewport.x * 0.5)), u32(ceil(u.viewport.y * 0.5)));
      let px = vec2i((mid * vec2f(0.5, -0.5) + 0.5) * vec2f(hw));
      if (px.x >= 0 && px.y >= 0 && px.x < i32(hw.x) && px.y < i32(hw.y)) {
        atomicAdd(&density[u32(px.y) * hw.x + u32(px.x)], u32(max(lenPx, 1.0) * 64.0));
      }
      return false;
    }
  }
  return true;
}

@compute @workgroup_size(256)
fn cullEdges(@builtin(global_invocation_id) gid: vec3u, @builtin(local_invocation_index) lid: u32, @builtin(num_workgroups) nwg: vec3u) {
  let e = gid.x + gid.y * nwg.x * 256u;
  if (lid == 0u) { atomicStore(&wgN, 0u); }
  workgroupBarrier();
  let vis = edgeVisible(e);
  var local = 0u;
  if (vis) { local = atomicAdd(&wgN, 1u); }
  workgroupBarrier();
  if (lid == 0u) { baseN = atomicAdd(&args[9], atomicLoad(&wgN)); }
  workgroupBarrier();
  if (vis) { visEdges[baseN + local] = e; }
}

// arrows reuse the visible-edge list: copy its instance count after culling
@compute @workgroup_size(1)
fn finalizeArgs() {
  atomicStore(&args[13], atomicLoad(&args[9]));
}
`
);
var NODES = (
  /* wgsl */
  `
${PRELUDE}
@group(1) @binding(0) var<storage, read> pos: array<vec4f>;
@group(1) @binding(1) var<storage, read> nattr: array<vec4u>;
@group(1) @binding(2) var<storage, read> vis: array<u32>;
@group(1) @binding(3) var<storage, read> ovr: array<vec4f>;

fn nsizeOf(i: u32) -> f32 { return bitcast<f32>(nattr[i].y); }
fn nflagsOf(i: u32) -> u32 { return nattr[i].z; }
fn ncolorOf(i: u32) -> u32 { return nattr[i].x; }
fn birthOf(i: u32) -> f32 { return bitcast<f32>(nattr[i].w); }

struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) vpos: vec3f,
  @location(1) center: vec3f,
  @location(2) @interpolate(flat) radius: f32,
  @location(3) @interpolate(flat) nodeId: u32,
  @location(4) @interpolate(flat) fresh: f32,
}

fn nodePos(i: u32) -> vec3f {
  if (u.p5.x > 0.5) { let o = ovr[i]; if (o.w > 0.5) { return o.xyz; } }
  return pos[i].xyz;
}

fn popIn(id: u32) -> vec2f {
  // returns (scale, freshness in [0,1])
  let dur = max(u.accent.w, 1e-3);
  let age = u.p0.z - birthOf(id);
  if ((nflagsOf(id) & F_NEW) == 0u || age < 0.0 || age > dur * 4.0) { return vec2f(1.0, 0.0); }
  let t = clamp(age / min(dur, 0.2), 0.0, 1.0);
  // ease-out-back for a little overshoot
  let c1 = 1.70158; let c3 = c1 + 1.0;
  let s = 1.0 + c3 * pow(t - 1.0, 3.0) + c1 * pow(t - 1.0, 2.0);
  return vec2f(max(s, 0.0), 1.0 - clamp(age / (dur * 4.0), 0.0, 1.0));
}

@vertex fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) ii: u32) -> VOut {
  let id = vis[ii];
  let c = (u.view * vec4f(nodePos(id), 1.0)).xyz;
  let pi = popIn(id);
  var r = nsizeOf(id) * u.p0.x * pi.x;
  let f = nflagsOf(id);
  if ((f & (F_HOVERED | F_SNAP)) != 0u) { r *= 1.12; }
  // enforce min screen radius
  let pxPerWorld = select(u.proj[1][1] * 0.5 * u.viewport.y / max(-c.z, 1e-4), u.proj[1][1] * 0.5 * u.viewport.y, isOrtho());
  r = max(r, u.p0.w / pxPerWorld);
  let corner = vec2f(f32(v & 1u) * 2.0 - 1.0, f32(v >> 1u) * 2.0 - 1.0);
  var p: vec3f;
  if (isOrtho()) {
    p = c + vec3f(corner * r * 1.02 + corner * 1.5 / pxPerWorld, r);
  } else {
    let d = length(c);
    let s = r * d / sqrt(max(d * d - r * r, 1e-6));
    let fwd = normalize(c);
    var up0 = vec3f(0.0, 1.0, 0.0);
    if (abs(fwd.y) > 0.99) { up0 = vec3f(1.0, 0.0, 0.0); }
    let right = normalize(cross(fwd, up0));
    let up = cross(right, fwd);
    // place quad at the near tangent plane so the impostor is never clipped by the sphere itself
    let fringe = 1.5 / pxPerWorld;
    p = c + (right * corner.x + up * corner.y) * (s * 1.02 + fringe) - fwd * r * 0.0;
  }
  var o: VOut;
  o.clip = u.proj * vec4f(p, 1.0);
  o.vpos = p; o.center = c; o.radius = r; o.nodeId = id; o.fresh = pi.y;
  return o;
}

struct FOut {
  @location(0) color: vec4f,
  @location(1) normal: vec4f,
  @location(2) id: u32,
  @builtin(frag_depth) depth: f32,
}

fn ggx(n: vec3f, v: vec3f, l: vec3f, rough: f32) -> f32 {
  let h = normalize(v + l);
  let nh = max(dot(n, h), 0.0); let nl = max(dot(n, l), 0.0); let nv = max(dot(n, v), 1e-3);
  let a = rough * rough; let a2 = a * a;
  let d = nh * nh * (a2 - 1.0) + 1.0;
  let D = a2 / (3.14159 * d * d);
  let k = (rough + 1.0) * (rough + 1.0) / 8.0;
  let G = (nl / (nl * (1.0 - k) + k)) * (nv / (nv * (1.0 - k) + k));
  let F = 0.04 + 0.96 * pow(1.0 - max(dot(h, v), 0.0), 5.0);
  return D * G * F / max(4.0 * nl * nv, 1e-3) * nl;
}

fn shade(id: u32, n: vec3f, v: vec3f, fresh: f32) -> vec3f {
  let base = unpackColor(ncolorOf(id)).rgb;
  let f = nflagsOf(id);
  var L: vec3f;
  if (u.counts.z == 1u) {
    // flat 2D look: soft radial shading with a gentle top light
    L = base * (0.82 + 0.18 * n.z) + base * 0.12 * max(n.y, 0.0);
  } else {
    L = base * mix(u.groundCol.rgb, u.skyCol.rgb, n.y * 0.5 + 0.5) * u.p2.x;
    L += base * (max(dot(n, u.keyDir.xyz), 0.0) * u.keyCol.rgb + max(dot(n, u.fillDir.xyz), 0.0) * u.fillCol.rgb);
    L += ggx(n, v, u.keyDir.xyz, u.p2.y) * u.keyCol.rgb;
    L += pow(1.0 - max(dot(n, v), 0.0), u.rimCol.w) * u.rimCol.rgb;
  }
  // editing / interaction feedback
  if ((f & F_SELECTED) != 0u) { L = mix(L, u.accent.rgb, 0.25) + u.accent.rgb * pow(1.0 - max(dot(n, v), 0.0), 2.0) * 1.5; }
  if ((f & (F_HOVERED | F_SNAP)) != 0u) { L = L * 1.25 + u.accent.rgb * pow(1.0 - max(dot(n, v), 0.0), 2.0) * 1.2; }
  if (fresh > 0.0) { L = mix(L, u.accent.rgb * 1.6, fresh * 0.6); }
  if ((f & F_PATH) != 0u && (f & F_SELECTED) == 0u) { L = mix(L, u.path.rgb, 0.7); }
  if (highlightActive() && !emphasized(f) && (f & F_PATH) == 0u) { L = mix(u.bg.rgb, L, u.p1.z); }
  if ((f & F_DIMMED) != 0u) { L = mix(u.bg.rgb, L, u.p1.z); }
  return L;
}

@fragment fn fs(in: VOut) -> FOut {
  var ro: vec3f; var rd: vec3f;
  if (isOrtho()) { ro = vec3f(in.vpos.xy, in.center.z + in.radius * 2.0); rd = vec3f(0.0, 0.0, -1.0); }
  else { ro = vec3f(0.0); rd = normalize(in.vpos); }
  let oc = ro - in.center;
  let b = dot(oc, rd);
  let cc = dot(oc, oc) - in.radius * in.radius;
  var h = b * b - cc;
  // analytic silhouette AA: distance (px) from the silhouette using the derivative of h
  let w = fwidth(h);
  let edgePx = h / max(w, 1e-12);
  let cov = clamp(edgePx + 0.5, 0.0, 1.0);
  if (cov <= 0.0) { discard; }
  h = max(h, 0.0);
  let hit = ro + (-b - sqrt(h)) * rd;
  let n = normalize(hit - in.center);
  let v = -rd;
  var L = shade(in.nodeId, n, v, in.fresh);
  // analytic, anti-aliased silhouette outline (QuteMol-style edge cueing without pixel popping)
  if (u.p4.y > 0.5) {
    let ow = max(u.p2.z, 1.0);
    L *= 1.0 - u.p2.w * (1.0 - smoothstep(ow * 0.5, ow + 1.0, edgePx));
  }
  let clip = u.proj * vec4f(hit, 1.0);
  var o: FOut;
  o.color = vec4f(L * cov, cov);
  o.normal = vec4f(n, -hit.z);
  o.id = in.nodeId;
  o.depth = clip.z / clip.w;
  return o;
}

// Point-sprite LOD (< 1.5 px): no frag depth, flat color, still pickable.
struct SOut {
  @builtin(position) clip: vec4f,
  @location(0) @interpolate(flat) nodeId: u32,
  @location(1) local: vec2f,
  @location(2) viewZ: f32,
}
@vertex fn vsSprite(@builtin(vertex_index) v: u32, @builtin(instance_index) ii: u32) -> SOut {
  let id = vis[ii];
  let c = u.viewProj * vec4f(nodePos(id), 1.0);
  let corner = vec2f(f32(v & 1u) * 2.0 - 1.0, f32(v >> 1u) * 2.0 - 1.0);
  var o: SOut;
  o.clip = vec4f(c.xy + corner * 1.5 * 2.0 * u.viewport.zw * c.w, c.zw);
  o.nodeId = id; o.local = corner * 1.5;
  o.viewZ = (u.view * vec4f(nodePos(id), 1.0)).z;
  return o;
}
@fragment fn fsSprite(in: SOut) -> FOut {
  let d = length(in.local);
  let cov = clamp(1.5 - d, 0.0, 1.0);
  if (cov <= 0.0) { discard; }
  let L = shade(in.nodeId, vec3f(0.0, 0.0, 1.0), vec3f(0.0, 0.0, 1.0), 0.0);
  var o: FOut;
  o.color = vec4f(L * cov, cov);
  o.normal = vec4f(0.0, 0.0, 1.0, -in.viewZ);
  o.id = in.nodeId;
  o.depth = in.clip.z;
  return o;
}
`
);
var EDGES = (
  /* wgsl */
  `
${PRELUDE}
@group(1) @binding(0) var<storage, read> pos: array<vec4f>;
@group(1) @binding(1) var<storage, read> nattr: array<vec4u>;
@group(1) @binding(2) var<storage, read> eends: array<vec2u>;
@group(1) @binding(3) var<storage, read> eattr: array<vec4u>;
@group(1) @binding(4) var<storage, read> vis: array<u32>;
@group(1) @binding(5) var<storage, read> ovr: array<vec4f>;

fn nsizeOf(i: u32) -> f32 { return bitcast<f32>(nattr[i].y); }
fn nflagsOf(i: u32) -> u32 { return nattr[i].z; }
fn ncolorOf(i: u32) -> u32 { return nattr[i].x; }
fn birthOf(i: u32) -> f32 { return bitcast<f32>(nattr[i].w); }

fn esrcOf(e: u32) -> u32 { return eends[e].x; }
fn edstOf(e: u32) -> u32 { return eends[e].y; }
fn ecolorOf(e: u32) -> u32 { return eattr[e].x; }
fn ewidthOf(e: u32) -> f32 { return bitcast<f32>(eattr[e].y); }
fn ecurvOf(e: u32) -> f32 { return bitcast<f32>(eattr[e].z); }
fn eflagsOf(e: u32) -> u32 { return eattr[e].w; }

override SEGS: u32 = 12u;
override FRINGE: f32 = 1.0;

struct EOut {
  @builtin(position) clip: vec4f,
  @location(0) dist: f32,
  @location(1) @interpolate(flat) halfCore: f32,
  @location(2) color: vec4f,
  @location(3) @interpolate(flat) edgeId: u32,
  @location(4) along: f32,
  @location(5) @interpolate(flat) lenPx: f32,
}

fn nodePos(i: u32) -> vec3f {
  if (u.p5.x > 0.5) { let o = ovr[i]; if (o.w > 0.5) { return o.xyz; } }
  return pos[i].xyz;
}

fn clipNear(a: vec4f, b: vec4f) -> vec4f {
  // pull a toward b until w >= eps (near-plane clip for edges crossing the camera)
  let eps = 1e-3;
  if (a.w >= eps) { return a; }
  let t = (eps - a.w) / (b.w - a.w);
  return mix(a, b, t);
}

struct Ends { a: vec4f, b: vec4f, sa: vec2f, sb: vec2f, ok: bool }

fn edgeEnds(e: u32) -> Ends {
  let s = esrcOf(e); let d = edstOf(e);
  var pa = nodePos(s); var pb = nodePos(d);
  // trim at node surfaces (world space)
  let dir = pb - pa; let L = length(dir);
  var r: Ends; r.ok = true;
  if (L > 1e-6) {
    let n = dir / L;
    let ra = nsizeOf(s) * u.p0.x; let rb = nsizeOf(d) * u.p0.x;
    if (L > ra + rb) { pa = pa + n * ra; pb = pb - n * rb; }
  }
  var a = u.viewProj * vec4f(pa, 1.0);
  var b = u.viewProj * vec4f(pb, 1.0);
  if (a.w < 1e-3 && b.w < 1e-3) { r.ok = false; }
  a = clipNear(a, b); b = clipNear(b, a);
  r.a = a; r.b = b;
  r.sa = a.xy / a.w * u.viewport.xy * 0.5;
  r.sb = b.xy / b.w * u.viewport.xy * 0.5;
  return r;
}

fn edgeColor(e: u32) -> vec4f {
  let f = eflagsOf(e);
  var c = unpackColor(ecolorOf(e));
  if ((u.counts.w & 4u) != 0u) {
    // endpoint gradient handled per-vertex by caller
  }
  let s = esrcOf(e); let d = edstOf(e);
  let fs = nflagsOf(s); let fd = nflagsOf(d);
  let hl = ((f & 8u) != 0u) || (emphasized(fs) && emphasized(fd));
  var alpha = c.a * u.p1.y;
  let hlAlpha = min(1.0, alpha * 3.0 + 0.35);
  // Soft hover (counts.w bit 8): the edge's own colour, hoverEdgeStrength of the way from its resting to its
  // highlighted opacity.
  let soft = (f & 32u) != 0u && (f & 1u) == 0u && (u.counts.w & 8u) != 0u;
  if (!soft && ((f & 1u) != 0u || (f & 32u) != 0u)) { c = vec4f(u.accent.rgb, 1.0); alpha = 1.0; }
  else if (highlightActive()) {
    if (hl) { alpha = hlAlpha; } else { alpha *= u.p1.z * 0.6; }
  }
  if (soft && !(highlightActive() && hl)) { alpha = mix(alpha, hlAlpha, u.p5.z); }
  if ((f & E_PATH) != 0u && (f & 1u) == 0u) { c = vec4f(u.path.rgb, 1.0); alpha = 1.0; }
  if ((f & 64u) != 0u) { c = vec4f(mix(c.rgb, u.accent.rgb, 0.7), c.a); alpha = max(alpha, 0.85); }
  return vec4f(c.rgb, alpha);
}

@vertex fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) ii: u32) -> EOut {
  let e = vis[ii];
  let en = edgeEnds(e);
  var o: EOut;
  if (!en.ok) { o.clip = vec4f(2.0, 2.0, 2.0, 1.0); return o; }
  let seg = v >> 1u;
  let side = f32(v & 1u) * 2.0 - 1.0;
  let t = f32(seg) / f32(SEGS);
  let chord = en.sb - en.sa;
  let lenPx = length(chord);
  let dir = select(vec2f(1.0, 0.0), chord / lenPx, lenPx > 1e-4);
  let perp = vec2f(-dir.y, dir.x);
  let curv = ecurvOf(e) + u.p1.w * select(1.0, -1.0, (e & 1u) == 1u) * select(0.0, 1.0, u.p1.w != 0.0);
  let ctrl = (en.sa + en.sb) * 0.5 + perp * curv * lenPx * 0.5;
  // quadratic Bezier in screen space
  let omt = 1.0 - t;
  let P = omt * omt * en.sa + 2.0 * omt * t * ctrl + t * t * en.sb;
  let T = normalize(2.0 * omt * (ctrl - en.sa) + 2.0 * t * (en.sb - ctrl) + vec2f(1e-6, 0.0));
  let N = vec2f(-T.y, T.x);
  let wpx = ewidthOf(e) * u.p1.x;
  let halfW = 0.5 * max(wpx, 1.0) + FRINGE;
  let zw = mix(en.a.zw, en.b.zw, t);
  let sp = P + N * side * halfW;
  var z = zw.x;
  if (isOrtho()) { z = z + 2e-4 * zw.y; } // keep 2D edges under node discs
  o.clip = vec4f(sp * 2.0 * u.viewport.zw * zw.y, z, zw.y);
  o.dist = side * halfW;
  o.halfCore = halfW - FRINGE;
  var c = edgeColor(e);
  if ((u.counts.w & 4u) != 0u) {
    let ca = unpackColor(ncolorOf(esrcOf(e))).rgb; let cb = unpackColor(ncolorOf(edstOf(e))).rgb;
    c = vec4f(mix(ca, cb, t), c.a);
  }
  c.a *= min(wpx, 1.0);   // sub-pixel fade instead of vanishing
  o.color = c;
  o.edgeId = e;
  o.along = t * lenPx;
  o.lenPx = lenPx;
  return o;
}

fn coverage(in: EOut) -> f32 {
  return clamp((in.halfCore + FRINGE * 0.5 - abs(in.dist)) / FRINGE, 0.0, 1.0);
}

struct OitOut {
  @location(0) accum: vec4f,
  @location(1) reveal: vec4f,
  @location(2) id: u32,
}

fn oitWeight(z: f32, a: f32) -> f32 {
  // McGuire & Bavoil 2013, eq. 10 variant on clip depth in [0,1]
  return clamp(a * max(1e-2, 3e3 * pow(1.0 - z, 3.0)), 1e-2, 3e3);
}

@fragment fn fsOit(in: EOut) -> OitOut {
  let a = coverage(in) * in.color.a;
  if (a < 1e-3) { discard; }
  let w = oitWeight(in.clip.z, a);
  var o: OitOut;
  o.accum = vec4f(in.color.rgb * a, a) * w;
  o.reveal = vec4f(a);
  o.id = in.edgeId | PICK_EDGE_BIT;
  return o;
}

// arrowheads: one triangle per directed edge, at the trimmed target end
struct AOut {
  @builtin(position) clip: vec4f,
  @location(0) local: vec2f,
  @location(1) color: vec4f,
  @location(2) @interpolate(flat) edgeId: u32,
  @location(3) @interpolate(flat) size: f32,
}
@vertex fn vsArrow(@builtin(vertex_index) v: u32, @builtin(instance_index) ii: u32) -> AOut {
  let e = vis[ii];
  var o: AOut;
  let en = edgeEnds(e);
  let lenPx = length(en.sb - en.sa);
  if (!en.ok || (eflagsOf(e) & E_DIRECTED) == 0u || (u.counts.w & 2u) == 0u || lenPx < 12.0) { o.clip = vec4f(2.0, 2.0, 2.0, 1.0); return o; }
  // tangent at t=1 of the bezier
  let chord = en.sb - en.sa;
  let dir0 = chord / lenPx;
  let perp = vec2f(-dir0.y, dir0.x);
  let curv = ecurvOf(e) + u.p1.w * select(1.0, -1.0, (e & 1u) == 1u) * select(0.0, 1.0, u.p1.w != 0.0);
  let ctrl = (en.sa + en.sb) * 0.5 + perp * curv * lenPx * 0.5;
  let T = normalize(en.sb - ctrl + vec2f(1e-6, 0.0));
  let N = vec2f(-T.y, T.x);
  let size = clamp(ewidthOf(e) * u.p1.x * 4.0 + 5.0, 6.0, 14.0);
  // triangle (tip, left, right), expanded by 1px for AA
  var loc: vec2f;
  if (v == 0u) { loc = vec2f(1.0, 0.0); } else if (v == 1u) { loc = vec2f(-1.2, 1.0); } else { loc = vec2f(-1.2, -1.0); }
  let local = loc * vec2f(size, size * 0.45) + vec2f(-size * 0.0, 0.0);
  let sp = en.sb - T * size + T * (local.x + size) * 0.5 * 1.0 + N * local.y * 1.15;
  o.clip = vec4f(sp * 2.0 * u.viewport.zw * en.b.w, en.b.z, en.b.w);
  o.local = local;
  var c = edgeColor(e);
  c.a = min(1.0, c.a * 2.0 + 0.3);
  o.color = c; o.edgeId = e; o.size = size;
  return o;
}
@fragment fn fsArrow(in: AOut) -> OitOut {
  // SDF of the triangle in local px coords
  let s = in.size;
  let p = in.local;
  let a = vec2f(s, 0.0); let b = vec2f(-1.2 * s, 0.45 * s); let c = vec2f(-1.2 * s, -0.45 * s);
  let e0 = b - a; let e1 = c - b; let e2 = a - c;
  let d0 = (p.x - a.x) * e0.y - (p.y - a.y) * e0.x;
  let d1 = (p.x - b.x) * e1.y - (p.y - b.y) * e1.x;
  let d2 = (p.x - c.x) * e2.y - (p.y - c.y) * e2.x;
  let dd = max(max(d0 / length(e0), d1 / length(e1)), d2 / length(e2));
  let cov = clamp(0.5 - dd, 0.0, 1.0) ;
  let al = cov * in.color.a;
  if (al < 1e-3) { discard; }
  let w = oitWeight(in.clip.z, al);
  var o: OitOut;
  o.accum = vec4f(in.color.rgb * al, al) * w;
  o.reveal = vec4f(al);
  o.id = in.edgeId | PICK_EDGE_BIT;
  return o;
}
`
);
var FULLSCREEN_VS = (
  /* wgsl */
  `
struct FsOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vsFull(@builtin(vertex_index) v: u32) -> FsOut {
  let p = vec2f(f32((v << 1u) & 2u), f32(v & 2u));
  var o: FsOut;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}
`
);
var SSAO = (
  /* wgsl */
  `
${PRELUDE}
${FULLSCREEN_VS}
@group(1) @binding(0) var normalTex: texture_2d<f32>;

fn viewPosAt(px: vec2i) -> vec4f {
  // returns view-space position (xyz) and validity in w
  let nd = textureLoad(normalTex, px, 0);
  if (nd.w <= 0.0) { return vec4f(0.0); }
  let dims = vec2f(textureDimensions(normalTex));
  let uv = (vec2f(px) + 0.5) / dims;
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let z = -nd.w;
  var xy: vec2f;
  if (isOrtho()) {
    xy = (ndc - vec2f(u.proj[3][0], u.proj[3][1])) / vec2f(u.proj[0][0], u.proj[1][1]);
  } else {
    xy = ndc * (-z) / vec2f(u.proj[0][0], u.proj[1][1]);
  }
  return vec4f(xy, z, 1.0);
}

fn hash(p: vec2f) -> f32 { return fract(52.9829189 * fract(dot(floor(p), vec2f(0.06711056, 0.00583715)))); }

@fragment fn fsSsao(in: FsOut) -> @location(0) vec4f {
  let full = vec2f(textureDimensions(normalTex));
  let px = vec2i(in.uv * full);
  let P = viewPosAt(px);
  if (P.w == 0.0) { return vec4f(1.0); }
  let n = textureLoad(normalTex, px, 0).xyz;
  let radius = u.p3.y;
  // projected radius in px
  var rpx = radius * u.proj[1][1] * 0.5 * full.y;
  if (!isOrtho()) { rpx = rpx / max(-P.z, 1e-3); }
  rpx = clamp(rpx, 2.0, 40.0);
  let N = 8;
  var occ = 0.0;
  let rot = hash(in.uv * full) * 6.2831853;
  for (var i = 0; i < N; i++) {
    let fi = f32(i);
    let ang = rot + fi * 2.39996323;  // golden angle spiral
    let rr = rpx * sqrt((fi + 0.5) / f32(N));
    let q = px + vec2i(vec2f(cos(ang), sin(ang)) * rr);
    if (q.x < 0 || q.y < 0 || q.x >= i32(full.x) || q.y >= i32(full.y)) { continue; }
    let S = viewPosAt(q);
    if (S.w == 0.0) { continue; }
    let v = S.xyz - P.xyz;
    let vv = dot(v, v);
    let d = dot(v, n) - 0.002 * (-P.z);
    let falloff = max(0.0, 1.0 - vv / (radius * radius * 4.0));
    occ += max(0.0, d) / (vv + 1e-3 * radius * radius) * falloff * radius;
  }
  let ao = clamp(1.0 - u.p3.x * occ * 1.2 / f32(N), 0.25, 1.0);
  return vec4f(ao, ao, ao, 1.0);
}
`
);
var COMPOSITE = (
  /* wgsl */
  `
${PRELUDE}
${FULLSCREEN_VS}
@group(1) @binding(0) var colorTex: texture_2d<f32>;
@group(1) @binding(1) var accumTex: texture_2d<f32>;
@group(1) @binding(2) var revealTex: texture_2d<f32>;
@group(1) @binding(3) var aoTex: texture_2d<f32>;
@group(1) @binding(4) var idTex: texture_2d<u32>;
@group(1) @binding(5) var normalTex: texture_2d<f32>;
@group(1) @binding(6) var<storage, read> density: array<u32>;

fn aces(x: vec3f) -> vec3f {
  let a = 2.51; let b = 0.03; let c = 2.43; let d = 0.59; let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3f(0.0), vec3f(1.0));
}
// AgX (minimal, Troy Sobotka / Benjamin Wrensch fit)
fn agxContrast(x: vec3f) -> vec3f {
  let x2 = x * x; let x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}
fn agx(c: vec3f) -> vec3f {
  let m = mat3x3f(vec3f(0.842479062253094, 0.0423282422610123, 0.0423756549057051),
                  vec3f(0.0784335999999992, 0.878468636469772, 0.0784336),
                  vec3f(0.0792237451477643, 0.0791661274605434, 0.879142973793104));
  let minEv = -12.47393; let maxEv = 4.026069;
  var v = m * c;
  v = clamp(log2(max(v, vec3f(1e-10))), vec3f(minEv), vec3f(maxEv));
  v = (v - minEv) / (maxEv - minEv);
  v = agxContrast(v);
  let mi = mat3x3f(vec3f(1.19687900512017, -0.0528968517574562, -0.0529716355144438),
                   vec3f(-0.0980208811401368, 1.15190312990417, -0.0980434501171241),
                   vec3f(-0.0990297440797205, -0.0989611768448433, 1.15107367264116));
  v = mi * v;
  return pow(max(v, vec3f(0.0)), vec3f(2.2)); // back to linear for sRGB encode
}
fn linearToSrgb(c: vec3f) -> vec3f {
  return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308));
}

fn isNode(id: u32) -> bool { return id != PICK_NONE && (id & PICK_EDGE_BIT) == 0u; }

@fragment fn fsComposite(in: FsOut) -> @location(0) vec4f {
  let dims = vec2i(textureDimensions(colorTex));
  let px = clamp(vec2i(in.uv * vec2f(dims)), vec2i(0), dims - 1);
  let col = textureLoad(colorTex, px, 0);
  var opaque = col.rgb + u.bg.rgb * (1.0 - col.a);
  let id = textureLoad(idTex, px, 0).r;
  let nd = textureLoad(normalTex, px, 0);
  let nodeHere = nd.w > 0.0;

  // ambient occlusion (depth-aware 3x3 upsample of the half-res AO)
  if (u.p4.x > 0.5 && nodeHere) {
    let aoDims = vec2i(textureDimensions(aoTex));
    let ap = px / 2;
    var s = 0.0; var wsum = 0.0;
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        let q = clamp(ap + vec2i(dx, dy), vec2i(0), aoDims - 1);
        let qd = textureLoad(normalTex, clamp(q * 2, vec2i(0), dims - 1), 0).w;
        let w = exp(-abs(qd - nd.w) / max(nd.w * 0.02, 1e-4));
        s += textureLoad(aoTex, q, 0).r * w;
        wsum += w;
      }
    }
    let ao = s / max(wsum, 1e-4);
    opaque = mix(opaque, opaque * ao, col.a);
  }

  // (outlines are drawn analytically in the node shader; the id-based pass aliased under motion)
  if (false) {
    var edge = 0.0;
    let ow = i32(max(u.p2.z, 1.0));
    let offs = array<vec2i, 4>(vec2i(ow, 0), vec2i(-ow, 0), vec2i(0, ow), vec2i(0, -ow));
    for (var k = 0; k < 4; k++) {
      let q = clamp(px + offs[k], vec2i(0), dims - 1);
      let qid = textureLoad(idTex, q, 0).r;
      let qd = textureLoad(normalTex, q, 0).w;
      if (isNode(id) || isNode(qid)) {
        if (qid != id) {
          // darken the nearer-or-equal side only where depth jumps (or against background)
          let myD = select(1e30, nd.w, nodeHere);
          let theirD = select(1e30, qd, qd > 0.0);
          if (myD <= theirD + 1e-4 * myD || !isNode(qid)) { edge = max(edge, select(0.6, 1.0, abs(myD - theirD) > 0.02 * myD)); }
        }
      }
    }
    opaque = mix(opaque, opaque * (1.0 - u.p2.w), edge * select(0.5, 1.0, nodeHere));
  }

  // splatted edge density (drawn under nodes)
  var dens = 0.0;
  if (u.p5.y > 0.5) {
    let hw = vec2i(i32(ceil(f32(dims.x) * 0.5)), i32(ceil(f32(dims.y) * 0.5)));
    let q = min(px / 2, hw - 1);
    dens = f32(density[u32(q.y * hw.x + q.x)]) / 64.0;
    let a = (1.0 - exp(-dens * u.p1.y * 0.35)) * (1.0 - col.a);
    let ramp = mix(vec3f(0.18, 0.26, 0.40), vec3f(0.55, 0.70, 0.95), clamp(dens / 24.0, 0.0, 1.0));
    opaque = mix(opaque, ramp, a);
  }

  // weighted-blended OIT resolve (edges)
  let acc = textureLoad(accumTex, px, 0);
  if (col.a < 1e-4 && acc.a < 1e-5 && dens <= 0.0) { return vec4f(linearToSrgb(u.bg.rgb), 1.0); }
  let reveal = textureLoad(revealTex, px, 0).r;
  var c = opaque;
  if (acc.a > 1e-5) {
    let avg = acc.rgb / max(acc.a, 1e-5);
    c = avg * (1.0 - reveal) + opaque * reveal;
  }

  // depth cueing / fog (3D only)
  if (u.p4.z > 0.5 && !isOrtho() && nodeHere) {
    let f = clamp((nd.w - u.fog.x) / max(u.fog.y - u.fog.x, 1e-3), 0.0, 1.0) * u.fog.z;
    c = mix(c, u.bg.rgb, f);
  }

  // cheap bloom on emphasized nodes: glow from nearby selected/hovered ids
  if (u.p4.w > 0.0) {
    var glow = 0.0;
    for (var k = 1; k <= 3; k++) {
      let r = k * 2;
      let samples = array<vec2i, 4>(vec2i(r, 0), vec2i(-r, 0), vec2i(0, r), vec2i(0, -r));
      for (var j = 0; j < 4; j++) {
        let q = clamp(px + samples[j], vec2i(0), dims - 1);
        let qid = textureLoad(idTex, q, 0).r;
        if (isNode(qid) && qid != id) {
          // emphasis is encoded by the geometry pass: bright accent pixels
          let qc = textureLoad(colorTex, q, 0).rgb;
          glow += select(0.0, 1.0 / f32(k), max(max(qc.r, qc.g), qc.b) > 1.2);
        }
      }
    }
    c += u.accent.rgb * glow * 0.04 * u.p4.w;
  }

  c *= u.p3.z;
  var outc: vec3f;
  if (u.p3.w < 0.5) { outc = aces(c); }
  else if (u.p3.w < 1.5) { outc = agx(c); }
  else { outc = clamp(c, vec3f(0.0), vec3f(1.0)); }
  return vec4f(linearToSrgb(outc), 1.0);
}
`
);
var LASSO = (
  /* wgsl */
  `
${PRELUDE}
@group(1) @binding(0) var<storage, read> pos: array<vec4f>;
@group(1) @binding(1) var<storage, read> nattr: array<vec4u>;
@group(1) @binding(2) var<storage, read> poly: array<vec2f>;
@group(1) @binding(3) var<storage, read_write> outList: array<u32>;
@group(1) @binding(4) var<storage, read_write> outCount: array<atomic<u32>>;
struct LassoParams { count: u32, cap: u32, pad0: u32, pad1: u32 }
@group(1) @binding(5) var<uniform> lp: LassoParams;

@compute @workgroup_size(256)
fn lasso(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
  let i = gid.x + gid.y * nwg.x * 256u;
  if (i >= u.counts.x) { return; }
  if (!isAlive(nattr[i].z)) { return; }
  let c = u.viewProj * vec4f(pos[i].xyz, 1.0);
  if (c.w <= 0.0) { return; }
  let s = (c.xy / c.w * vec2f(0.5, -0.5) + 0.5) * u.viewport.xy;
  var inside = false;
  var j = lp.count - 1u;
  for (var k = 0u; k < lp.count; k++) {
    let a = poly[k]; let b = poly[j];
    if (((a.y > s.y) != (b.y > s.y)) && (s.x < (b.x - a.x) * (s.y - a.y) / (b.y - a.y) + a.x)) { inside = !inside; }
    j = k;
  }
  if (inside) {
    let n = atomicAdd(&outCount[0], 1u);
    if (n < lp.cap) { outList[n] = i; }
  }
}
`
);

// ../core/src/gpu/webgpu/backend.ts
var COLOR_FMT = "rgba16float";
var NORMAL_FMT = "rgba16float";
var ID_FMT = "r32uint";
var DEPTH_FMT = "depth32float";
var ACCUM_FMT = "rgba16float";
var REVEAL_FMT = "r8unorm";
var AO_FMT = "r8unorm";
var EDGE_SEGS = 12;
async function isWebGPUAvailable() {
  try {
    const gpu = globalThis.navigator?.gpu;
    if (!gpu) return false;
    const a = await gpu.requestAdapter();
    return !!a;
  } catch {
    return false;
  }
}
var WebGPUBackend = class _WebGPUBackend {
  kind = "webgpu";
  stats = { visibleNodes: 0, visibleEdges: 0, gpuMs: null, passMs: {} };
  onDeviceLost;
  /** Hook for GPU layout: runs inside the frame's command encoder before culling. */
  computeHook;
  device;
  ctx;
  format;
  canvas;
  uniform;
  uniformData = new Float32Array(UNIFORM_FLOATS);
  uniformU32 = new Uint32Array(this.uniformData.buffer);
  pos;
  nattr;
  eends;
  eattr;
  override;
  visNodes;
  visSprites;
  visEdges;
  args;
  density;
  splat = false;
  argsReadback = [];
  argsInit = new Uint32Array([4, 0, 0, 0, 4, 0, 0, 0, (EDGE_SEGS + 1) * 2, 0, 0, 0, 3, 0, 0, 0]);
  packer = new Packer();
  anyCurved = false;
  nodeHW = 0;
  edgeHW = 0;
  bufGen = 0;
  bindGen = -1;
  targets = null;
  targetGen = 0;
  bindTargetGen = -1;
  pl;
  bg = {};
  pickBuf;
  pickBusy = false;
  timestamp = null;
  overrideActive = false;
  lastOverrideSlots = [];
  cssW = 1;
  cssH = 1;
  dpr = 1;
  renderScale = 1;
  disposed = false;
  constructor(init) {
    this.canvas = init.canvas;
  }
  static async create(init) {
    const b = new _WebGPUBackend(init);
    await b.init(init.powerPreference ?? "high-performance");
    return b;
  }
  async init(powerPreference) {
    const gpu = navigator.gpu;
    if (!gpu) throw new Error("WebGPU not available");
    const adapter = await gpu.requestAdapter({ powerPreference });
    if (!adapter) throw new Error("No WebGPU adapter");
    const features = [];
    if (adapter.features.has("timestamp-query")) features.push("timestamp-query");
    const L = adapter.limits;
    this.device = await adapter.requestDevice({
      requiredFeatures: features,
      requiredLimits: {
        maxStorageBufferBindingSize: L.maxStorageBufferBindingSize,
        maxBufferSize: L.maxBufferSize,
        maxStorageBuffersPerShaderStage: Math.min(L.maxStorageBuffersPerShaderStage, 10),
        maxComputeWorkgroupsPerDimension: L.maxComputeWorkgroupsPerDimension
      }
    });
    this.device.lost.then((info) => {
      if (!this.disposed) this.onDeviceLost?.(info.message || String(info.reason));
    });
    this.device.addEventListener?.("uncapturederror", (e) => {
      console.error("[topo-graph] WebGPU error:", e.error.message);
    });
    this.ctx = this.canvas.getContext("webgpu");
    this.format = gpu.getPreferredCanvasFormat();
    this.ctx.configure({ device: this.device, format: this.format, alphaMode: "opaque", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const d = this.device;
    this.uniform = d.createBuffer({ label: "uniforms", size: UNIFORM_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.pos = new GrowableBuffer(d, "pos", 16, 1024);
    this.nattr = new GrowableBuffer(d, "nattr", 16, 1024);
    this.eends = new GrowableBuffer(d, "eends", 8, 1024);
    this.eattr = new GrowableBuffer(d, "eattr", 16, 1024);
    this.override = new GrowableBuffer(d, "override", 16, 1024);
    this.visNodes = new GrowableBuffer(d, "visNodes", 4, 1024);
    this.visSprites = new GrowableBuffer(d, "visSprites", 4, 1024);
    this.visEdges = new GrowableBuffer(d, "visEdges", 4, 1024);
    this.args = d.createBuffer({ label: "indirect", size: 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    this.pickBuf = d.createBuffer({ label: "pick", size: 256 * 9, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    if (d.features.has("timestamp-query")) {
      this.timestamp = {
        set: d.createQuerySet({ type: "timestamp", count: 12 }),
        resolve: d.createBuffer({ size: 96, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }),
        read: []
      };
    }
    await this.createPipelines();
  }
  async createPipelines() {
    const d = this.device;
    const mod = (code, label) => {
      const m = d.createShaderModule({ code, label });
      m.getCompilationInfo?.().then((info) => {
        for (const msg of info.messages) if (msg.type === "error") console.error(`[topo-graph] ${label} WGSL ${msg.lineNum}:${msg.linePos} ${msg.message}`);
      });
      return m;
    };
    const cull = mod(CULL, "cull");
    const nodes = mod(NODES, "nodes");
    const edges = mod(EDGES, "edges");
    const ssao = mod(SSAO, "ssao");
    const comp = mod(COMPOSITE, "composite");
    const lasso = mod(LASSO, "lasso");
    const gbufTargets = [
      { format: COLOR_FMT, blend: { color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" } } },
      { format: NORMAL_FMT },
      { format: ID_FMT }
    ];
    const oitTargets = [
      { format: ACCUM_FMT, blend: { color: { srcFactor: "one", dstFactor: "one" }, alpha: { srcFactor: "one", dstFactor: "one" } } },
      { format: REVEAL_FMT, blend: { color: { srcFactor: "zero", dstFactor: "one-minus-src" }, alpha: { srcFactor: "zero", dstFactor: "one-minus-src" } } },
      { format: ID_FMT }
    ];
    const oitNoId = [oitTargets[0], oitTargets[1], { format: ID_FMT, writeMask: 0 }];
    const edgeVariant = (segs, fringe, targets) => d.createRenderPipelineAsync({
      layout: "auto",
      vertex: { module: edges, entryPoint: "vs", constants: { SEGS: segs, FRINGE: fringe } },
      fragment: { module: edges, entryPoint: "fsOit", targets, constants: { FRINGE: fringe } },
      primitive: { topology: "triangle-strip" },
      depthStencil: { format: DEPTH_FMT, depthWriteEnabled: false, depthCompare: "less" }
    });
    const [edgesStraight, edgesDense] = await Promise.all([edgeVariant(1, 1, oitTargets), edgeVariant(1, 0.6, oitNoId)]);
    const [cullNodes, cullEdges, finalize, lassoP, nodesP, spritesP, edgesP, arrowsP, ssaoP, compP] = await Promise.all([
      d.createComputePipelineAsync({ layout: "auto", compute: { module: cull, entryPoint: "cullNodes" } }),
      d.createComputePipelineAsync({ layout: "auto", compute: { module: cull, entryPoint: "cullEdges" } }),
      d.createComputePipelineAsync({ layout: "auto", compute: { module: cull, entryPoint: "finalizeArgs" } }),
      d.createComputePipelineAsync({ layout: "auto", compute: { module: lasso, entryPoint: "lasso" } }),
      d.createRenderPipelineAsync({
        layout: "auto",
        vertex: { module: nodes, entryPoint: "vs" },
        fragment: { module: nodes, entryPoint: "fs", targets: gbufTargets },
        primitive: { topology: "triangle-strip" },
        depthStencil: { format: DEPTH_FMT, depthWriteEnabled: true, depthCompare: "less" }
      }),
      d.createRenderPipelineAsync({
        layout: "auto",
        vertex: { module: nodes, entryPoint: "vsSprite" },
        fragment: { module: nodes, entryPoint: "fsSprite", targets: gbufTargets },
        primitive: { topology: "triangle-strip" },
        depthStencil: { format: DEPTH_FMT, depthWriteEnabled: true, depthCompare: "less" }
      }),
      d.createRenderPipelineAsync({
        layout: "auto",
        vertex: { module: edges, entryPoint: "vs", constants: { SEGS: EDGE_SEGS } },
        fragment: { module: edges, entryPoint: "fsOit", targets: oitTargets },
        primitive: { topology: "triangle-strip" },
        depthStencil: { format: DEPTH_FMT, depthWriteEnabled: false, depthCompare: "less" }
      }),
      d.createRenderPipelineAsync({
        layout: "auto",
        vertex: { module: edges, entryPoint: "vsArrow" },
        fragment: { module: edges, entryPoint: "fsArrow", targets: oitTargets },
        primitive: { topology: "triangle-list" },
        depthStencil: { format: DEPTH_FMT, depthWriteEnabled: false, depthCompare: "less-equal" }
      }),
      d.createRenderPipelineAsync({
        layout: "auto",
        vertex: { module: ssao, entryPoint: "vsFull" },
        fragment: { module: ssao, entryPoint: "fsSsao", targets: [{ format: AO_FMT }] },
        primitive: { topology: "triangle-list" }
      }),
      d.createRenderPipelineAsync({
        layout: "auto",
        vertex: { module: comp, entryPoint: "vsFull" },
        fragment: { module: comp, entryPoint: "fsComposite", targets: [{ format: this.format }] },
        primitive: { topology: "triangle-list" }
      })
    ]);
    this.pl = { cullNodes, cullEdges, finalize, nodes: nodesP, sprites: spritesP, edges: edgesP, edgesStraight, edgesDense, arrows: arrowsP, ssao: ssaoP, composite: compP, lasso: lassoP };
  }
  /* ------------------------------------------------------------- buffers */
  get gpuBuffers() {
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
      generation: this.bufGen
    };
  }
  sync(store, dirty, birth) {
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
    const full = dirty.nodesGrown && this.isRemap(store, "n") || this.nodeHW === 0;
    if (full) this.pos.write(N.position, 0, nHW);
    else for (const r of dirty.nodes.position ?? []) this.pos.write(N.position, r.start, Math.min(r.end, nHW));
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
    const efull = dirty.edgesGrown && this.isRemap(store, "e") || this.edgeHW === 0;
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
  lastCap = { n: 0, e: 0 };
  isRemap(store, which) {
    const hw = which === "n" ? store.nodeHighWater : store.edgeHighWater;
    const prev = which === "n" ? this.nodeHW : this.edgeHW;
    return hw < prev;
  }
  /** Upload changed birth times (pop-in animation) for a range of slots. */
  writeBirth(store, birth, slots) {
    if (!slots.length) return;
    let lo = Infinity, hi = -1;
    for (let i = 0; i < slots.length; i++) {
      lo = Math.min(lo, slots[i]);
      hi = Math.max(hi, slots[i]);
    }
    this.sync(store, { nodes: { flags: [{ start: lo, end: hi + 1 }] }, edges: {}, nodesGrown: false, edgesGrown: false, topologyChanged: false }, birth);
  }
  /* ------------------------------------------------------------- targets */
  resize(cssW, cssH, dpr) {
    this.cssW = cssW;
    this.cssH = cssH;
    this.dpr = dpr;
    this.applySize();
  }
  applySize() {
    const w = Math.max(1, Math.round(this.cssW * this.dpr * this.renderScale));
    const h = Math.max(1, Math.round(this.cssH * this.dpr * this.renderScale));
    const c = this.canvas;
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    if (this.targets && this.targets.w === w && this.targets.h === h) return;
    this.targets && destroyTargets(this.targets);
    const d = this.device;
    const tex = (format, scale = 1, extra = 0) => d.createTexture({
      size: [Math.max(1, Math.ceil(w * scale)), Math.max(1, Math.ceil(h * scale))],
      format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | extra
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
      ao: tex(AO_FMT, 0.5)
    };
    this.density?.destroy();
    this.density = d.createBuffer({ label: "edgeDensity", size: Math.max(16, Math.ceil(w / 2) * Math.ceil(h / 2) * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.targetGen++;
  }
  /* ---------------------------------------------------------- bind groups */
  ensureBindGroups() {
    if (this.bindGen === this.bufGen && this.bindTargetGen === this.targetGen) return;
    const d = this.device;
    const B = (b) => ({ buffer: b });
    const mk = (p, g1) => [
      d.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: B(this.uniform) }] }),
      d.createBindGroup({ layout: p.getBindGroupLayout(1), entries: Object.entries(g1).map(([binding, resource]) => ({ binding: Number(binding), resource })) })
    ];
    const t = this.targets;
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
      composite: mk(this.pl.composite, { 0: t.color.createView(), 1: t.accum.createView(), 2: t.reveal.createView(), 3: t.ao.createView(), 4: t.id.createView(), 5: t.normal.createView(), 6: B(this.density) })
    };
    this.bg.finalize = [d.createBindGroup({ layout: this.pl.finalize.getBindGroupLayout(1), entries: [{ binding: 7, resource: B(this.args) }] })];
    this.bindGen = this.bufGen;
    this.bindTargetGen = this.targetGen;
  }
  /* -------------------------------------------------------------- uniforms */
  writeUniforms(f) {
    const U = this.uniformData, UI = this.uniformU32;
    const m = f.matrices, s = f.settings;
    const t = this.targets;
    U.set(m.view, 0);
    U.set(m.proj, 16);
    U.set(m.viewProj, 32);
    const invProj = new Float32Array(16);
    U.set(invProj, 48);
    let o = 64;
    const v4 = (a, b, c, d) => {
      U[o++] = a;
      U[o++] = b;
      U[o++] = c;
      U[o++] = d;
    };
    const u4 = (a, b, c, d) => {
      UI[o++] = a >>> 0;
      UI[o++] = b >>> 0;
      UI[o++] = c >>> 0;
      UI[o++] = d >>> 0;
    };
    const lin = (c) => c.map(srgbToLinear);
    v4(t.w, t.h, 1 / t.w, 1 / t.h);
    v4(s.sizeScale, m.ortho ? 1 : 0, f.timeSec, s.minPx * this.dpr * this.renderScale);
    v4(s.edgeWidthScale * this.dpr * this.renderScale, s.edgeOpacity, srgbToLinear(s.dimAlpha), s.edgeCurve);
    const shading = s.mode === "2d" && s.shading === "studio" ? 1 : s.shading === "flat" ? 1 : 0;
    u4(this.nodeHW, this.edgeHW, shading, (s.highlightActive ? 1 : 0) | (s.arrows ? 2 : 0) | (s.edgeGradient ? 4 : 0) | (s.hoverEdgeSoft ? 8 : 0));
    const n = (x, y, z) => {
      const l = Math.hypot(x, y, z);
      return [x / l, y / l, z / l];
    };
    const key = n(-0.45, 0.65, 0.6), fill = n(0.6, -0.15, 0.5);
    v4(key[0], key[1], key[2], 0);
    v4(0.95, 0.92, 0.88, 0);
    v4(fill[0], fill[1], fill[2], 0);
    v4(0.22, 0.26, 0.32, 0);
    v4(0.75, 0.82, 0.95, 0);
    v4(0.35, 0.3, 0.28, 0);
    v4(0.35 * s.rim, 0.42 * s.rim, 0.55 * s.rim, 3);
    v4(0.55, 0.38, s.outlineWidth * this.dpr * this.renderScale, s.outlineStrength);
    const acc = lin(s.accent);
    v4(acc[0], acc[1], acc[2], s.newDuration);
    const bg = lin(s.background);
    v4(bg[0], bg[1], bg[2], 1);
    const dist = Math.hypot(m.eye[0], m.eye[1], m.eye[2]);
    v4(Math.max(0, dist - f.sceneRadius * 0.2), dist + f.sceneRadius * 1.2, s.fogStrength, f.sceneRadius);
    v4(s.aoStrength, s.aoRadius, s.exposure, s.tonemap === "aces" ? 0 : s.tonemap === "agx" ? 1 : 2);
    const p = f.preview;
    v4(p ? p.srcSlot : -1, p ? 1 : 0, 0, p ? p.snapSlot : -1);
    v4(p ? p.to[0] : 0, p ? p.to[1] : 0, p ? p.to[2] : 0, 0);
    v4(s.ao ? 1 : 0, s.outline ? 1 : 0, s.fog ? 1 : 0, s.bloom);
    v4(this.overrideActive ? 1 : 0, this.splat ? 1 : 0, s.hoverEdgeStrength, 0);
    const pc = lin(s.pathColor);
    v4(pc[0], pc[1], pc[2], 0);
    this.device.queue.writeBuffer(this.uniform, 0, U);
  }
  writeOverrides(ov) {
    const zero = new Float32Array(4);
    for (const s of this.lastOverrideSlots) if (!ov?.has(s)) this.device.queue.writeBuffer(this.override.buffer, s * 16, zero);
    this.lastOverrideSlots = [];
    this.overrideActive = !!ov && ov.size > 0;
    if (!ov) return;
    const v = new Float32Array(4);
    for (const [slot, p] of ov) {
      v[0] = p[0];
      v[1] = p[1];
      v[2] = p[2];
      v[3] = 1;
      this.device.queue.writeBuffer(this.override.buffer, slot * 16, v);
      this.lastOverrideSlots.push(slot);
    }
  }
  /** Timestamp writes for the layout compute pass (index 5). */
  layoutTimestampWrites() {
    this.layoutRan = true;
    return this.tw(5);
  }
  layoutRan = false;
  tw(i) {
    const ts = this.timestamp;
    return ts ? { timestampWrites: { querySet: ts.set, beginningOfPassWriteIndex: i * 2, endOfPassWriteIndex: i * 2 + 1 } } : {};
  }
  /* ---------------------------------------------------------------- frame */
  render(f, target) {
    if (!this.pl || !this.targets) return;
    if (f.settings.renderScale !== this.renderScale) {
      this.renderScale = f.settings.renderScale;
      this.applySize();
    }
    this.writeOverrides(f.overrides);
    this.splat = f.settings.edgeSplat && (this.edgeHW > 15e5 || this.splat && this.edgeHW > 1e6);
    this.ensureBindGroups();
    this.writeUniforms(f);
    const d = this.device;
    const t = this.targets;
    const curved = f.settings.edgeCurve !== 0 || this.anyCurved;
    const dense = this.stats.visibleEdges > 4e5;
    const edgeKey = curved ? "edges" : dense ? "edgesDense" : "edgesStraight";
    this.argsInit[8] = curved ? (EDGE_SEGS + 1) * 2 : 4;
    this.device.queue.writeBuffer(this.args, 0, this.argsInit);
    const enc = d.createCommandEncoder({ label: "frame" });
    if (this.splat) enc.clearBuffer(this.density);
    this.layoutRan = false;
    this.computeHook?.(enc);
    const layoutRan = this.layoutRan;
    {
      const ts = this.timestamp;
      const pass = enc.beginComputePass(this.tw(0));
      const dispatch = (n) => {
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
    {
      const pass = enc.beginRenderPass({
        colorAttachments: [
          { view: t.color.createView(), clearValue: [0, 0, 0, 0], loadOp: "clear", storeOp: "store" },
          { view: t.normal.createView(), clearValue: [0, 0, 1, 0], loadOp: "clear", storeOp: "store" },
          { view: t.id.createView(), clearValue: [PICK_NONE, 0, 0, 0], loadOp: "clear", storeOp: "store" }
        ],
        depthStencilAttachment: { view: t.depth.createView(), depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" },
        ...this.tw(1)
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
    {
      const pass = enc.beginRenderPass({
        colorAttachments: [
          { view: t.accum.createView(), clearValue: [0, 0, 0, 0], loadOp: "clear", storeOp: "store" },
          { view: t.reveal.createView(), clearValue: [1, 0, 0, 0], loadOp: "clear", storeOp: "store" },
          { view: t.id.createView(), loadOp: "load", storeOp: "store" }
        ],
        depthStencilAttachment: { view: t.depth.createView(), depthLoadOp: "load", depthStoreOp: "store" },
        ...this.tw(2)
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
    if (f.settings.ao) {
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: t.ao.createView(), clearValue: [1, 1, 1, 1], loadOp: "clear", storeOp: "store" }], ...this.tw(3) });
      pass.setPipeline(this.pl.ssao);
      pass.setBindGroup(0, this.bg.ssao[0]);
      pass.setBindGroup(1, this.bg.ssao[1]);
      pass.draw(3);
      pass.end();
    }
    {
      const out = target ?? this.ctx.getCurrentTexture();
      const pass = enc.beginRenderPass({
        colorAttachments: [{ view: out.createView(), clearValue: [0, 0, 0, 1], loadOp: "clear", storeOp: "store" }],
        ...this.tw(4)
      });
      pass.setPipeline(this.pl.composite);
      pass.setBindGroup(0, this.bg.composite[0]);
      pass.setBindGroup(1, this.bg.composite[1]);
      pass.draw(3);
      pass.end();
    }
    let statBuf = null;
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
            const names = ["cull", "nodes", "edges", "ssao", "composite", "layout"];
            let total = 0;
            for (let i = 0; i < 6; i++) {
              const ns = ts[i * 2 + 1] > ts[i * 2] ? Number(ts[i * 2 + 1] - ts[i * 2]) : 0;
              if (i === 5 && !layoutRan) continue;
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
        }
      );
    }
  }
  /* -------------------------------------------------------------- picking */
  pickQueue = Promise.resolve();
  /** Picks are serialized on one staging buffer; concurrent callers queue (never dropped). */
  pick(x, y, radiusPx = 0) {
    const p = this.pickQueue.then(() => this.pickNow(x, y, radiusPx));
    this.pickQueue = p.catch(() => {
    });
    return p;
  }
  async pickNow(x, y, radiusPx) {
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
      let best = PICK_NONE, bestD = Infinity;
      for (let j = 0; j < size; j++) {
        for (let i = 0; i < size; i++) {
          const v = data[j * 64 + i];
          if (v === PICK_NONE) continue;
          const dx = x0 + i - cx, dy = y0 + j - cy;
          const dd = dx * dx + dy * dy + (v & 2147483648 ? 0.5 : 0);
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
  async lasso(poly, m) {
    if (poly.length < 6 || this.nodeHW === 0) return new Uint32Array(0);
    const d = this.device;
    const cap = this.nodeHW;
    const U = new Float32Array(UNIFORM_FLOATS);
    U.set(this.uniformData);
    U.set(m.viewProj, 32);
    U[64] = this.cssW;
    U[65] = this.cssH;
    const ub = d.createBuffer({ size: U.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(ub, 0, U);
    const polyBuf = d.createBuffer({ size: Math.max(16, poly.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(polyBuf, 0, poly);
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
        { binding: 5, resource: { buffer: lp } }
      ]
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
  async readPositions() {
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
  async screenshot(scale, f) {
    const prev = { w: this.cssW, h: this.cssH, dpr: this.dpr };
    this.resize(prev.w, prev.h, prev.dpr * scale);
    const t = this.targets;
    const tex = this.device.createTexture({ size: [t.w, t.h], format: this.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    this.render(f, tex);
    const bpr = Math.ceil(t.w * 4 / 256) * 256;
    const rb = this.device.createBuffer({ size: bpr * t.h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = this.device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: tex }, { buffer: rb, bytesPerRow: bpr }, [t.w, t.h]);
    this.device.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(rb.getMappedRange());
    const data = new Uint8ClampedArray(t.w * t.h * 4);
    const bgra = this.format.startsWith("bgra");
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
    }
    this.targets && destroyTargets(this.targets);
    for (const b of [this.pos, this.nattr, this.eends, this.eattr, this.override, this.visNodes, this.visSprites, this.visEdges]) b?.destroy();
    this.device?.destroy();
  }
};
function destroyTargets(t) {
  for (const k of ["color", "normal", "id", "depth", "accum", "reveal", "ao"]) t[k].destroy();
}
function mergeRanges(lists) {
  const all = [];
  for (const l of lists) if (l) {
    for (const r of l) if (r.end > r.start) all.push({ start: r.start, end: r.end });
  }
  if (all.length <= 1) return all;
  all.sort((a, b) => a.start - b.start);
  const out = [all[0]];
  for (let i = 1; i < all.length; i++) {
    const last = out[out.length - 1];
    if (all[i].start <= last.end + 256) last.end = Math.max(last.end, all[i].end);
    else out.push(all[i]);
  }
  return out;
}
export {
  WebGPUBackend,
  isWebGPUAvailable
};
