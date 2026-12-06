"use strict";exports.id=988,exports.ids=[988],exports.modules={1988:(a,b,c)=>{c.d(b,{WebGPUBackend:()=>v});var d=c(5411),e=c(4346),f=c(7844),g=`
struct U {
  view: mat4x4f,
  proj: mat4x4f,
  viewProj: mat4x4f,
  invProj: mat4x4f,
  viewport: vec4f,   // w, h, 1/w, 1/h
  p0: vec4f,         // sizeScale, ortho, timeSec, minPx
  p1: vec4f,         // widthScale, edgeOpacity, dimAlpha, curve
  counts: vec4u,     // nodeHW, edgeHW, shading(0 studio,1 flat,2 matcap), bits(1 highlightActive, 2 arrows, 4 gradient)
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
  p5: vec4f,         // overrideActive, labelPx, spare, spare
}
@group(0) @binding(0) var<uniform> u: U;

const F_SELECTED: u32 = 1u; const F_HIDDEN: u32 = 2u; const F_PINNED: u32 = 4u; const F_HIGHLIGHT: u32 = 8u;
const F_DEAD: u32 = 16u; const F_HOVERED: u32 = 32u; const F_NEW: u32 = 64u; const F_DIMMED: u32 = 128u;
const F_DRAGGING: u32 = 256u; const F_SNAP: u32 = 512u;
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
`,h=`
${g}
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
    if (u.p5.y > 0.5 && lenPx < 3.0 && (f & 0x69u) == 0u && !emphasized(nflagsOf(s)) && !emphasized(nflagsOf(d))) {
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
`,i=`
${g}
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
  if (highlightActive() && !emphasized(f)) { L = mix(u.bg.rgb, L, u.p1.z); }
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
`,j=`
${g}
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
  if ((f & 1u) != 0u || (f & 32u) != 0u) { c = vec4f(u.accent.rgb, 1.0); alpha = 1.0; }
  else if (highlightActive()) {
    if (hl) { alpha = min(1.0, alpha * 3.0 + 0.35); } else { alpha *= u.p1.z * 0.6; }
  }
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
`,k=`
struct FsOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vsFull(@builtin(vertex_index) v: u32) -> FsOut {
  let p = vec2f(f32((v << 1u) & 2u), f32(v & 2u));
  var o: FsOut;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}
`,l=`
${g}
${k}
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
`,m=`
${g}
${k}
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
`,n=`
${g}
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
`,o="rgba16float",p="rgba16float",q="r32uint",r="depth32float",s="rgba16float",t="r8unorm",u="r8unorm",v=class a{constructor(a){this.kind="webgpu",this.stats={visibleNodes:0,visibleEdges:0,gpuMs:null,passMs:{}},this.uniformData=new Float32Array(160),this.uniformU32=new Uint32Array(this.uniformData.buffer),this.splat=!1,this.argsReadback=[],this.argsInit=new Uint32Array([4,0,0,0,4,0,0,0,26,0,0,0,3,0,0,0]),this.packer=new d.N,this.anyCurved=!1,this.nodeHW=0,this.edgeHW=0,this.bufGen=0,this.bindGen=-1,this.targets=null,this.targetGen=0,this.bindTargetGen=-1,this.bg={},this.pickBusy=!1,this.timestamp=null,this.overrideActive=!1,this.lastOverrideSlots=[],this.cssW=1,this.cssH=1,this.dpr=1,this.renderScale=1,this.disposed=!1,this.lastCap={n:0,e:0},this.layoutRan=!1,this.pickQueue=Promise.resolve(),this.canvas=a.canvas}static async create(b){let c=new a(b);return await c.init(b.powerPreference??"high-performance"),c}async init(a){let b=navigator.gpu;if(!b)throw Error("WebGPU not available");let c=await b.requestAdapter({powerPreference:a});if(!c)throw Error("No WebGPU adapter");let e=[];c.features.has("timestamp-query")&&e.push("timestamp-query");let f=c.limits;this.device=await c.requestDevice({requiredFeatures:e,requiredLimits:{maxStorageBufferBindingSize:f.maxStorageBufferBindingSize,maxBufferSize:f.maxBufferSize,maxStorageBuffersPerShaderStage:Math.min(f.maxStorageBuffersPerShaderStage,10),maxComputeWorkgroupsPerDimension:f.maxComputeWorkgroupsPerDimension}}),this.device.lost.then(a=>{this.disposed||this.onDeviceLost?.(a.message||String(a.reason))}),this.device.addEventListener?.("uncapturederror",a=>{console.error("[topo-graph] WebGPU error:",a.error.message)}),this.ctx=this.canvas.getContext("webgpu"),this.format=b.getPreferredCanvasFormat(),this.ctx.configure({device:this.device,format:this.format,alphaMode:"opaque",usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});let g=this.device;this.uniform=g.createBuffer({label:"uniforms",size:640,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST}),this.pos=new d.Y(g,"pos",16,1024),this.nattr=new d.Y(g,"nattr",16,1024),this.eends=new d.Y(g,"eends",8,1024),this.eattr=new d.Y(g,"eattr",16,1024),this.override=new d.Y(g,"override",16,1024),this.visNodes=new d.Y(g,"visNodes",4,1024),this.visSprites=new d.Y(g,"visSprites",4,1024),this.visEdges=new d.Y(g,"visEdges",4,1024),this.args=g.createBuffer({label:"indirect",size:64,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.INDIRECT|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC}),this.pickBuf=g.createBuffer({label:"pick",size:2304,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ}),g.features.has("timestamp-query")&&(this.timestamp={set:g.createQuerySet({type:"timestamp",count:12}),resolve:g.createBuffer({size:96,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC}),read:[]}),await this.createPipelines()}async createPipelines(){let a=this.device,b=(b,c)=>{let d=a.createShaderModule({code:b,label:c});return d.getCompilationInfo?.().then(a=>{for(let b of a.messages)"error"===b.type&&console.error(`[topo-graph] ${c} WGSL ${b.lineNum}:${b.linePos} ${b.message}`)}),d},c=b(h,"cull"),d=b(i,"nodes"),e=b(j,"edges"),f=b(l,"ssao"),g=b(m,"composite"),k=b(n,"lasso"),v=[{format:o,blend:{color:{srcFactor:"one",dstFactor:"one-minus-src-alpha"},alpha:{srcFactor:"one",dstFactor:"one-minus-src-alpha"}}},{format:p},{format:q}],w=[{format:s,blend:{color:{srcFactor:"one",dstFactor:"one"},alpha:{srcFactor:"one",dstFactor:"one"}}},{format:t,blend:{color:{srcFactor:"zero",dstFactor:"one-minus-src"},alpha:{srcFactor:"zero",dstFactor:"one-minus-src"}}},{format:q}],x=[w[0],w[1],{format:q,writeMask:0}],y=(b,c,d)=>a.createRenderPipelineAsync({layout:"auto",vertex:{module:e,entryPoint:"vs",constants:{SEGS:b,FRINGE:c}},fragment:{module:e,entryPoint:"fsOit",targets:d,constants:{FRINGE:c}},primitive:{topology:"triangle-strip"},depthStencil:{format:r,depthWriteEnabled:!1,depthCompare:"less"}}),[z,A]=await Promise.all([y(1,1,w),y(1,.6,x)]),[B,C,D,E,F,G,H,I,J,K]=await Promise.all([a.createComputePipelineAsync({layout:"auto",compute:{module:c,entryPoint:"cullNodes"}}),a.createComputePipelineAsync({layout:"auto",compute:{module:c,entryPoint:"cullEdges"}}),a.createComputePipelineAsync({layout:"auto",compute:{module:c,entryPoint:"finalizeArgs"}}),a.createComputePipelineAsync({layout:"auto",compute:{module:k,entryPoint:"lasso"}}),a.createRenderPipelineAsync({layout:"auto",vertex:{module:d,entryPoint:"vs"},fragment:{module:d,entryPoint:"fs",targets:v},primitive:{topology:"triangle-strip"},depthStencil:{format:r,depthWriteEnabled:!0,depthCompare:"less"}}),a.createRenderPipelineAsync({layout:"auto",vertex:{module:d,entryPoint:"vsSprite"},fragment:{module:d,entryPoint:"fsSprite",targets:v},primitive:{topology:"triangle-strip"},depthStencil:{format:r,depthWriteEnabled:!0,depthCompare:"less"}}),a.createRenderPipelineAsync({layout:"auto",vertex:{module:e,entryPoint:"vs",constants:{SEGS:12}},fragment:{module:e,entryPoint:"fsOit",targets:w},primitive:{topology:"triangle-strip"},depthStencil:{format:r,depthWriteEnabled:!1,depthCompare:"less"}}),a.createRenderPipelineAsync({layout:"auto",vertex:{module:e,entryPoint:"vsArrow"},fragment:{module:e,entryPoint:"fsArrow",targets:w},primitive:{topology:"triangle-list"},depthStencil:{format:r,depthWriteEnabled:!1,depthCompare:"less-equal"}}),a.createRenderPipelineAsync({layout:"auto",vertex:{module:f,entryPoint:"vsFull"},fragment:{module:f,entryPoint:"fsSsao",targets:[{format:u}]},primitive:{topology:"triangle-list"}}),a.createRenderPipelineAsync({layout:"auto",vertex:{module:g,entryPoint:"vsFull"},fragment:{module:g,entryPoint:"fsComposite",targets:[{format:this.format}]},primitive:{topology:"triangle-list"}})]);this.pl={cullNodes:B,cullEdges:C,finalize:D,nodes:F,sprites:G,edges:H,edgesStraight:z,edgesDense:A,arrows:I,ssao:J,composite:K,lasso:E}}get gpuBuffers(){return{device:this.device,pos:this.pos.buffer,nattr:this.nattr.buffer,eends:this.eends.buffer,eattr:this.eattr.buffer,nodeCapacity:this.pos.capacity,edgeCapacity:this.eends.capacity,nodeHighWater:this.nodeHW,edgeHighWater:this.edgeHW,generation:this.bufGen}}sync(a,b,c){let d=a.nodeCapacity,e=a.edgeCapacity,f=a.nodeHighWater,g=a.edgeHighWater,h=!1;h=this.pos.ensure(d)||h,h=this.nattr.ensure(d)||h,h=this.override.ensure(d)||h,h=this.visNodes.ensure(d)||h,h=this.visSprites.ensure(d)||h,h=this.eends.ensure(e)||h,h=this.eattr.ensure(e)||h,(h=this.visEdges.ensure(e)||h)&&this.bufGen++;let i=a.nodes,j=a.edges,k=b.nodesGrown&&this.isRemap(a,"n")||0===this.nodeHW;if(k)this.pos.write(i.position,0,f);else for(let a of b.nodes.position??[])this.pos.write(i.position,a.start,Math.min(a.end,f));let l=k?[{start:0,end:f}]:x([b.nodes.color,b.nodes.size,b.nodes.flags]);for(let a of(f>this.nodeHW&&l.push({start:this.nodeHW,end:f}),x([l]))){let b=a.start,d=Math.min(a.end,f);if(d<=b)continue;let e=this.packer.view((d-b)*16),g=new Uint32Array(e,0,(d-b)*4),h=new Float32Array(e,0,(d-b)*4);for(let a=b,e=0;a<d;a++,e+=4)g[e]=i.color[a],h[e+1]=i.size[a],g[e+2]=i.flags[a],h[e+3]=c[a]??-1e9;this.device.queue.writeBuffer(this.nattr.buffer,16*b,e,0,(d-b)*16)}f>this.nodeHW&&!k&&this.pos.write(i.position,this.nodeHW,f);let m=b.edgesGrown&&this.isRemap(a,"e")||0===this.edgeHW,n=m?[{start:0,end:g}]:x([b.edges.src,b.edges.dst]),o=m?[{start:0,end:g}]:x([b.edges.color,b.edges.width,b.edges.curvature,b.edges.flags]);for(let a of(g>this.edgeHW&&(n.push({start:this.edgeHW,end:g}),o.push({start:this.edgeHW,end:g})),x([n]))){let b=a.start,c=Math.min(a.end,g);if(c<=b)continue;let d=this.packer.view((c-b)*8),e=new Uint32Array(d,0,(c-b)*2);for(let a=b,d=0;a<c;a++,d+=2)e[d]=j.src[a],e[d+1]=j.dst[a];this.device.queue.writeBuffer(this.eends.buffer,8*b,d,0,(c-b)*8)}for(let a of x([o])){let b=a.start,c=Math.min(a.end,g);if(c<=b)continue;let d=this.packer.view((c-b)*16),e=new Uint32Array(d,0,(c-b)*4),f=new Float32Array(d,0,(c-b)*4);for(let a=b,d=0;a<c;a++,d+=4)e[d]=j.color[a],f[d+1]=j.width[a],f[d+2]=j.curvature[a],0!==j.curvature[a]&&(this.anyCurved=!0),e[d+3]=j.flags[a];this.device.queue.writeBuffer(this.eattr.buffer,16*b,d,0,(c-b)*16)}this.nodeHW=f,this.edgeHW=g}isRemap(a,b){return("n"===b?a.nodeHighWater:a.edgeHighWater)<("n"===b?this.nodeHW:this.edgeHW)}writeBirth(a,b,c){if(!c.length)return;let d=1/0,e=-1;for(let a=0;a<c.length;a++)d=Math.min(d,c[a]),e=Math.max(e,c[a]);this.sync(a,{nodes:{flags:[{start:d,end:e+1}]},edges:{},nodesGrown:!1,edgesGrown:!1,topologyChanged:!1},b)}resize(a,b,c){this.cssW=a,this.cssH=b,this.dpr=c,this.applySize()}applySize(){let a=Math.max(1,Math.round(this.cssW*this.dpr*this.renderScale)),b=Math.max(1,Math.round(this.cssH*this.dpr*this.renderScale)),c=this.canvas;if((c.width!==a||c.height!==b)&&(c.width=a,c.height=b),this.targets&&this.targets.w===a&&this.targets.h===b)return;this.targets&&w(this.targets);let d=this.device,e=(c,e=1,f=0)=>d.createTexture({size:[Math.max(1,Math.ceil(a*e)),Math.max(1,Math.ceil(b*e))],format:c,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING|f});this.targets={w:a,h:b,color:e(o,1,GPUTextureUsage.COPY_SRC),normal:e(p),id:e(q,1,GPUTextureUsage.COPY_SRC),depth:e(r),accum:e(s),reveal:e(t),ao:e(u,.5)},this.density?.destroy(),this.density=d.createBuffer({label:"edgeDensity",size:Math.max(16,Math.ceil(a/2)*Math.ceil(b/2)*4),usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),this.targetGen++}ensureBindGroups(){if(this.bindGen===this.bufGen&&this.bindTargetGen===this.targetGen)return;let a=this.device,b=a=>({buffer:a}),c=(c,d)=>[a.createBindGroup({layout:c.getBindGroupLayout(0),entries:[{binding:0,resource:b(this.uniform)}]}),a.createBindGroup({layout:c.getBindGroupLayout(1),entries:Object.entries(d).map(([a,b])=>({binding:Number(a),resource:b}))})],d=this.targets,e=b(this.pos.buffer),f=b(this.nattr.buffer),g=b(this.eends.buffer),h=b(this.eattr.buffer),i=b(this.override.buffer);this.bg={cullNodes:c(this.pl.cullNodes,{0:e,1:f,4:b(this.visNodes.buffer),5:b(this.visSprites.buffer),7:b(this.args),8:i}),cullEdges:c(this.pl.cullEdges,{0:e,1:f,2:g,3:h,6:b(this.visEdges.buffer),7:b(this.args),8:i,9:b(this.density)}),nodes:c(this.pl.nodes,{0:e,1:f,2:b(this.visNodes.buffer),3:i}),sprites:c(this.pl.sprites,{0:e,1:f,2:b(this.visSprites.buffer),3:i}),edges:c(this.pl.edges,{0:e,1:f,2:g,3:h,4:b(this.visEdges.buffer),5:i}),edgesStraight:c(this.pl.edgesStraight,{0:e,1:f,2:g,3:h,4:b(this.visEdges.buffer),5:i}),edgesDense:c(this.pl.edgesDense,{0:e,1:f,2:g,3:h,4:b(this.visEdges.buffer),5:i}),arrows:c(this.pl.arrows,{0:e,1:f,2:g,3:h,4:b(this.visEdges.buffer),5:i}),ssao:c(this.pl.ssao,{0:d.normal.createView()}),composite:c(this.pl.composite,{0:d.color.createView(),1:d.accum.createView(),2:d.reveal.createView(),3:d.ao.createView(),4:d.id.createView(),5:d.normal.createView(),6:b(this.density)})},this.bg.finalize=[a.createBindGroup({layout:this.pl.finalize.getBindGroupLayout(1),entries:[{binding:7,resource:b(this.args)}]})],this.bindGen=this.bufGen,this.bindTargetGen=this.targetGen}writeUniforms(a){var b,c,d;let f=this.uniformData,g=this.uniformU32,h=a.matrices,i=a.settings,j=this.targets;f.set(h.view,0),f.set(h.proj,16),f.set(h.viewProj,32);let k=new Float32Array(16);f.set(k,48);let l=64,m=(a,b,c,d)=>{f[l++]=a,f[l++]=b,f[l++]=c,f[l++]=d},n=a=>a.map(e.N0);m(j.w,j.h,1/j.w,1/j.h),m(i.sizeScale,+!!h.ortho,a.timeSec,i.minPx*this.dpr*this.renderScale),m(i.edgeWidthScale*this.dpr*this.renderScale,i.edgeOpacity,(0,e.N0)(i.dimAlpha),i.edgeCurve);let o="2d"===i.mode&&"studio"===i.shading?1:+("flat"===i.shading);b=this.nodeHW,c=this.edgeHW,d=!!i.highlightActive|2*!!i.arrows|4*!!i.edgeGradient,g[l++]=b>>>0,g[l++]=c>>>0,g[l++]=o>>>0,g[l++]=d>>>0;let p=(a,b,c)=>{let d=Math.hypot(a,b,c);return[a/d,b/d,c/d]},q=p(-.45,.65,.6),r=p(.6,-.15,.5);m(q[0],q[1],q[2],0),m(.95,.92,.88,0),m(r[0],r[1],r[2],0),m(.22,.26,.32,0),m(.75,.82,.95,0),m(.35,.3,.28,0),m(.35*i.rim,.42*i.rim,.55*i.rim,3),m(.55,.38,i.outlineWidth*this.dpr*this.renderScale,i.outlineStrength);let s=n(i.accent);m(s[0],s[1],s[2],i.newDuration);let t=n(i.background);m(t[0],t[1],t[2],1);let u=Math.hypot(h.eye[0],h.eye[1],h.eye[2]);m(Math.max(0,u-.2*a.sceneRadius),u+1.2*a.sceneRadius,i.fogStrength,a.sceneRadius),m(i.aoStrength,i.aoRadius,i.exposure,"aces"===i.tonemap?0:"agx"===i.tonemap?1:2);let v=a.preview;m(v?v.srcSlot:-1,+!!v,0,v?v.snapSlot:-1),m(v?v.to[0]:0,v?v.to[1]:0,v?v.to[2]:0,0),m(+!!i.ao,+!!i.outline,+!!i.fog,i.bloom),m(+!!this.overrideActive,+!!this.splat,0,0),this.device.queue.writeBuffer(this.uniform,0,f)}writeOverrides(a){let b=new Float32Array(4);for(let c of this.lastOverrideSlots)a?.has(c)||this.device.queue.writeBuffer(this.override.buffer,16*c,b);if(this.lastOverrideSlots=[],this.overrideActive=!!a&&a.size>0,!a)return;let c=new Float32Array(4);for(let[b,d]of a)c[0]=d[0],c[1]=d[1],c[2]=d[2],c[3]=1,this.device.queue.writeBuffer(this.override.buffer,16*b,c),this.lastOverrideSlots.push(b)}layoutTimestampWrites(){return this.layoutRan=!0,this.tw(5)}tw(a){let b=this.timestamp;return b?{timestampWrites:{querySet:b.set,beginningOfPassWriteIndex:2*a,endOfPassWriteIndex:2*a+1}}:{}}render(a,b){if(!this.pl||!this.targets)return;a.settings.renderScale!==this.renderScale&&(this.renderScale=a.settings.renderScale,this.applySize()),this.writeOverrides(a.overrides),this.splat=a.settings.edgeSplat&&(this.edgeHW>15e5||this.splat&&this.edgeHW>1e6),this.ensureBindGroups(),this.writeUniforms(a);let c=this.device,d=this.targets,e=0!==a.settings.edgeCurve||this.anyCurved,g=this.stats.visibleEdges>4e5,h=e?"edges":g?"edgesDense":"edgesStraight";this.argsInit[8]=e?26:4,this.device.queue.writeBuffer(this.args,0,this.argsInit);let i=c.createCommandEncoder({label:"frame"});this.splat&&i.clearBuffer(this.density),this.layoutRan=!1,this.computeHook?.(i);let j=this.layoutRan;{this.timestamp;let a=i.beginComputePass(this.tw(0)),b=b=>{let c=Math.ceil(b/256),d=Math.min(c,65535);a.dispatchWorkgroups(Math.max(1,d),Math.max(1,Math.ceil(c/65535)))};a.setPipeline(this.pl.cullNodes),a.setBindGroup(0,this.bg.cullNodes[0]),a.setBindGroup(1,this.bg.cullNodes[1]),b(this.nodeHW),a.setPipeline(this.pl.cullEdges),a.setBindGroup(0,this.bg.cullEdges[0]),a.setBindGroup(1,this.bg.cullEdges[1]),b(this.edgeHW),a.setPipeline(this.pl.finalize),a.setBindGroup(1,this.bg.finalize[0]),a.dispatchWorkgroups(1),a.end()}{let a=i.beginRenderPass({colorAttachments:[{view:d.color.createView(),clearValue:[0,0,0,0],loadOp:"clear",storeOp:"store"},{view:d.normal.createView(),clearValue:[0,0,1,0],loadOp:"clear",storeOp:"store"},{view:d.id.createView(),clearValue:[f.xN,0,0,0],loadOp:"clear",storeOp:"store"}],depthStencilAttachment:{view:d.depth.createView(),depthClearValue:1,depthLoadOp:"clear",depthStoreOp:"store"},...this.tw(1)});a.setPipeline(this.pl.nodes),a.setBindGroup(0,this.bg.nodes[0]),a.setBindGroup(1,this.bg.nodes[1]),a.drawIndirect(this.args,0),a.setPipeline(this.pl.sprites),a.setBindGroup(0,this.bg.sprites[0]),a.setBindGroup(1,this.bg.sprites[1]),a.drawIndirect(this.args,16),a.end()}{let b=i.beginRenderPass({colorAttachments:[{view:d.accum.createView(),clearValue:[0,0,0,0],loadOp:"clear",storeOp:"store"},{view:d.reveal.createView(),clearValue:[1,0,0,0],loadOp:"clear",storeOp:"store"},{view:d.id.createView(),loadOp:"load",storeOp:"store"}],depthStencilAttachment:{view:d.depth.createView(),depthLoadOp:"load",depthStoreOp:"store"},...this.tw(2)});b.setPipeline(this.pl[h]),b.setBindGroup(0,this.bg[h][0]),b.setBindGroup(1,this.bg[h][1]),b.drawIndirect(this.args,32),a.settings.arrows&&(b.setPipeline(this.pl.arrows),b.setBindGroup(0,this.bg.arrows[0]),b.setBindGroup(1,this.bg.arrows[1]),b.drawIndirect(this.args,48)),b.end()}if(a.settings.ao){let a=i.beginRenderPass({colorAttachments:[{view:d.ao.createView(),clearValue:[1,1,1,1],loadOp:"clear",storeOp:"store"}],...this.tw(3)});a.setPipeline(this.pl.ssao),a.setBindGroup(0,this.bg.ssao[0]),a.setBindGroup(1,this.bg.ssao[1]),a.draw(3),a.end()}{let a=b??this.ctx.getCurrentTexture(),c=i.beginRenderPass({colorAttachments:[{view:a.createView(),clearValue:[0,0,0,1],loadOp:"clear",storeOp:"store"}],...this.tw(4)});c.setPipeline(this.pl.composite),c.setBindGroup(0,this.bg.composite[0]),c.setBindGroup(1,this.bg.composite[1]),c.draw(3),c.end()}let k=null;if(0===this.argsReadback.length&&(k=c.createBuffer({size:160,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ}),i.copyBufferToBuffer(this.args,0,k,0,64),this.timestamp&&(i.resolveQuerySet(this.timestamp.set,0,12,this.timestamp.resolve,0),i.copyBufferToBuffer(this.timestamp.resolve,0,k,64,96)),this.argsReadback.push(k)),c.queue.submit([i.finish()]),k){let a=k;a.mapAsync(GPUMapMode.READ).then(()=>{let b=new Uint32Array(a.getMappedRange(0,64));if(this.stats.visibleNodes=b[1]+b[5],this.stats.visibleEdges=b[9],this.timestamp){let b=new BigUint64Array(a.getMappedRange(64,96)),c=["cull","nodes","edges","ssao","composite","layout"],d=0;for(let a=0;a<6;a++){let e=b[2*a+1]>b[2*a]?Number(b[2*a+1]-b[2*a]):0;(5!==a||j)&&(this.stats.passMs[c[a]]=e/1e6,d+=e)}d>0&&d<1e10&&(this.stats.gpuMs=d/1e6)}a.unmap(),a.destroy(),this.argsReadback=[]},()=>{this.argsReadback=[]})}}pick(a,b,c=0){let d=this.pickQueue.then(()=>this.pickNow(a,b,c));return this.pickQueue=d.catch(()=>{}),d}async pickNow(a,b,c){if(!this.targets||this.pickBusy||this.disposed)return f.xN;let d=this.targets,e=this.dpr*this.renderScale,g=Math.floor(a*e),h=Math.floor(b*e),i=Math.min(4,Math.ceil(c*e)),j=2*i+1,k=Math.max(0,Math.min(d.w-j,g-i)),l=Math.max(0,Math.min(d.h-j,h-i));if(g<0||h<0||g>=d.w||h>=d.h)return f.xN;this.pickBusy=!0;try{let a=this.device.createCommandEncoder();a.copyTextureToBuffer({texture:d.id,origin:[k,l]},{buffer:this.pickBuf,bytesPerRow:256,rowsPerImage:j},[j,j]),this.device.queue.submit([a.finish()]),await this.pickBuf.mapAsync(GPUMapMode.READ);let b=new Uint32Array(this.pickBuf.getMappedRange().slice(0));this.pickBuf.unmap();let c=f.xN,e=1/0;for(let a=0;a<j;a++)for(let d=0;d<j;d++){let i=b[64*a+d];if(i===f.xN)continue;let j=k+d-g,m=l+a-h,n=j*j+m*m+(0x80000000&i?.5:0);n<e&&(e=n,c=i)}return c>>>0}finally{this.pickBusy=!1}}async lasso(a,b){if(a.length<6||0===this.nodeHW)return new Uint32Array(0);let c=this.device,d=this.nodeHW,e=new Float32Array(160);e.set(this.uniformData),e.set(b.viewProj,32),e[64]=this.cssW,e[65]=this.cssH;let f=c.createBuffer({size:e.byteLength,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});c.queue.writeBuffer(f,0,e);let g=c.createBuffer({size:Math.max(16,a.byteLength),usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});c.queue.writeBuffer(g,0,a);let h=c.createBuffer({size:4*d+16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC}),i=c.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST}),j=c.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});c.queue.writeBuffer(j,0,new Uint32Array([a.length/2,d,0,0]));let k=c.createBindGroup({layout:this.pl.lasso.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:f}}]}),l=c.createBindGroup({layout:this.pl.lasso.getBindGroupLayout(1),entries:[{binding:0,resource:{buffer:this.pos.buffer}},{binding:1,resource:{buffer:this.nattr.buffer}},{binding:2,resource:{buffer:g}},{binding:3,resource:{buffer:h}},{binding:4,resource:{buffer:i}},{binding:5,resource:{buffer:j}}]}),m=c.createCommandEncoder(),n=m.beginComputePass();n.setPipeline(this.pl.lasso),n.setBindGroup(0,k),n.setBindGroup(1,l);let o=Math.ceil(this.nodeHW/256);n.dispatchWorkgroups(Math.min(o,65535),Math.ceil(o/65535)),n.end();let p=c.createBuffer({size:4*d+16,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});m.copyBufferToBuffer(i,0,p,0,16),m.copyBufferToBuffer(h,0,p,16,4*d),c.queue.submit([m.finish()]),await p.mapAsync(GPUMapMode.READ);let q=new Uint32Array(p.getMappedRange()),r=Math.min(q[0],d),s=q.slice(4,4+r);for(let a of(p.unmap(),[p,f,g,h,i,j]))a.destroy();return s}async readPositions(){let a=this.nodeHW;if(!a)return new Float32Array(0);let b=this.device.createBuffer({size:16*a,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ}),c=this.device.createCommandEncoder();c.copyBufferToBuffer(this.pos.buffer,0,b,0,16*a),this.device.queue.submit([c.finish()]),await b.mapAsync(GPUMapMode.READ);let d=new Float32Array(b.getMappedRange().slice(0));return b.unmap(),b.destroy(),d}async screenshot(a,b){let c={w:this.cssW,h:this.cssH,dpr:this.dpr};this.resize(c.w,c.h,c.dpr*a);let d=this.targets,e=this.device.createTexture({size:[d.w,d.h],format:this.format,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});this.render(b,e);let f=256*Math.ceil(4*d.w/256),g=this.device.createBuffer({size:f*d.h,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ}),h=this.device.createCommandEncoder();h.copyTextureToBuffer({texture:e},{buffer:g,bytesPerRow:f},[d.w,d.h]),this.device.queue.submit([h.finish()]),await g.mapAsync(GPUMapMode.READ);let i=new Uint8Array(g.getMappedRange()),j=new Uint8ClampedArray(d.w*d.h*4),k=this.format.startsWith("bgra");for(let a=0;a<d.h;a++)for(let b=0;b<d.w;b++){let c=a*f+4*b,e=(a*d.w+b)*4;j[e]=i[c+2*!!k],j[e+1]=i[c+1],j[e+2]=i[c+2*!k],j[e+3]=255}let l={width:d.w,height:d.h,data:j};return g.unmap(),g.destroy(),e.destroy(),this.resize(c.w,c.h,c.dpr),l}dispose(){this.disposed=!0;try{this.ctx?.unconfigure()}catch{}for(let a of(this.targets&&w(this.targets),[this.pos,this.nattr,this.eends,this.eattr,this.override,this.visNodes,this.visSprites,this.visEdges]))a?.destroy();this.device?.destroy()}};function w(a){for(let b of["color","normal","id","depth","accum","reveal","ao"])a[b].destroy()}function x(a){let b=[];for(let c of a)if(c)for(let a of c)a.end>a.start&&b.push({start:a.start,end:a.end});if(b.length<=1)return b;b.sort((a,b)=>a.start-b.start);let c=[b[0]];for(let a=1;a<b.length;a++){let d=c[c.length-1];b[a].start<=d.end+256?d.end=Math.max(d.end,b[a].end):c.push(b[a])}return c}}};