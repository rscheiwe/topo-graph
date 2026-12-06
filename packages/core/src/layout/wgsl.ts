/**
 * WGSL compute kernels for the GPU force layout (spec T18-T20):
 *   leaf build -> level builds (bottom-up BVH over Morton-ordered bodies) -> forces -> integrate.
 * Cells: 3 x vec4f = (com.xyz, mass), (min.xyz, -), (max.xyz, -).
 */
export const LAYOUT_WGSL = /* wgsl */ `
struct LP {
  counts: vec4u,     // bodies (order length), nodeHW, depths, dims
  f0: vec4f,         // alpha, charge, theta^2, distMin2
  f1: vec4f,         // linkDistance, linkStrength, gravity, velocityDecay
  f2: vec4f,         // collide, vmax, heatDecay, sizeScale
  depthOff: array<vec4u, 5>,   // up to 20 depth offsets (4 per vec4)
  depthCnt: array<vec4u, 5>,
}
@group(0) @binding(0) var<uniform> lp: LP;
@group(0) @binding(1) var<storage, read_write> pos: array<vec4f>;
@group(0) @binding(2) var<storage, read> nattr: array<vec4u>;
@group(0) @binding(3) var<storage, read_write> vel: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> heat: array<f32>;
@group(0) @binding(5) var<storage, read> order: array<u32>;
@group(0) @binding(6) var<storage, read_write> cells: array<vec4f>;
@group(0) @binding(7) var<storage, read> csrOff: array<u32>;
@group(0) @binding(8) var<storage, read> csrNbr: array<u32>;
@group(0) @binding(9) var<storage, read> info: array<vec4u>;   // isLeaf, start, end, depth

struct LevelU { level: u32, pad0: u32, pad1: u32, pad2: u32 }
@group(1) @binding(0) var<uniform> lv: LevelU;

const F_PINNED: u32 = 4u; const F_DEAD: u32 = 16u; const F_DRAGGING: u32 = 256u;

fn depthOff(l: u32) -> u32 { return lp.depthOff[l / 4u][l % 4u]; }
fn depthCnt(l: u32) -> u32 { return lp.depthCnt[l / 4u][l % 4u]; }
fn idx(gid: vec3u, nwg: vec3u) -> u32 { return gid.x + gid.y * nwg.x * 64u; }
fn alive(i: u32) -> bool { return (nattr[i].z & F_DEAD) == 0u; }
fn sizeOf(i: u32) -> f32 { return bitcast<f32>(nattr[i].y) * lp.f2.w; }

fn writeCell(c: u32, com: vec3f, m: f32, mn: vec3f, mx: vec3f) {
  cells[c * 3u] = vec4f(com, m);
  cells[c * 3u + 1u] = vec4f(mn, 0.0);
  cells[c * 3u + 2u] = vec4f(mx, 0.0);
}

// bottom-up: one dispatch per depth, deepest first
@compute @workgroup_size(64)
fn buildDepth(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
  let d = lv.level;
  let k = idx(gid, nwg);
  if (k >= depthCnt(d)) { return; }
  let c = depthOff(d) + k;
  let inf = info[c];
  var acc = vec3f(0.0); var m = 0.0;
  var mn = vec3f(1e30); var mx = vec3f(-1e30);
  if (inf.x == 1u) {
    for (var q = inf.y; q < inf.z; q++) {
      let i = order[q];
      if (!alive(i)) { continue; }
      let p = pos[i].xyz;
      acc += p; m += 1.0;
      mn = min(mn, p); mx = max(mx, p);
    }
  } else {
    for (var q = inf.y; q < inf.z; q++) {
      let a = cells[q * 3u];
      if (a.w <= 0.0) { continue; }
      acc += a.xyz * a.w; m += a.w;
      mn = min(mn, cells[q * 3u + 1u].xyz); mx = max(mx, cells[q * 3u + 2u].xyz);
    }
  }
  writeCell(c, select(vec3f(0.0), acc / m, m > 0.0), m, mn, mx);
}

@compute @workgroup_size(64)
fn forces(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
  let q = idx(gid, nwg);
  if (q >= lp.counts.x) { return; }
  let i = order[q];
  let f = nattr[i].z;
  if ((f & (F_DEAD | F_PINNED | F_DRAGGING)) != 0u) { return; }
  let a = max(heat[i], lp.f0.x);
  if (a < 1e-4) { return; }
  let p = pos[i].xyz;
  let ri = sizeOf(i);
  let sa = lp.f0.y * a;
  let collide = lp.f2.x * min(1.0, a * 10.0);
  var force = vec3f(0.0);

  // Barnes-Hut traversal of the linear octree with an explicit stack of cell indices
  var stack: array<u32, 96>;
  var sp = 1u;
  stack[0] = 0u;
  loop {
    if (sp == 0u) { break; }
    sp--;
    let c = stack[sp];
    let o = c * 3u;
    let cm = cells[o];
    if (cm.w <= 0.0) { continue; }
    let mn = cells[o + 1u].xyz; let mx = cells[o + 2u].xyz;
    let d = cm.xyz - p;
    let d2 = dot(d, d);
    let ext = mx - mn;
    let size = max(ext.x, max(ext.y, ext.z));
    let inside = all(p >= mn) && all(p <= mx);
    if (!inside && size * size < lp.f0.z * d2) {
      force += d * (sa * cm.w / max(d2, lp.f0.w));
      continue;
    }
    let inf = info[c];
    if (inf.x == 1u) {
      for (var k = inf.y; k < inf.z; k++) {
        let j = order[k];
        if (j == i || !alive(j)) { continue; }
        var dj = pos[j].xyz - p;
        var e2 = dot(dj, dj);
        if (e2 == 0.0) {
          dj = vec3f(f32((i * 7919u + j) % 13u) * 1e-3 - 6e-3, f32((i * 104729u + j) % 17u) * 1e-3 - 8e-3, 0.0);
          e2 = dot(dj, dj);
        }
        force += dj * (sa / max(e2, lp.f0.w));
        if (collide > 0.0) {
          let rr = (ri + sizeOf(j)) * 1.05;
          if (e2 < rr * rr) {
            let dd = max(sqrt(e2), 1e-6);
            force -= dj * ((rr - dd) / dd * 0.5 * collide);
          }
        }
      }
      continue;
    }
    for (var k = inf.y; k < inf.z; k++) {
      if (sp < 96u) { stack[sp] = k; sp++; }
    }
  }

  // links over CSR (d3 semantics, node-centric)
  let o0 = csrOff[i]; let o1 = csrOff[i + 1u];
  let di = f32(o1 - o0);
  for (var k = o0; k < o1; k++) {
    let j = csrNbr[k];
    if (j == i) { continue; }
    let dj = f32(csrOff[j + 1u] - csrOff[j]);
    let dv = pos[j].xyz - p;
    let l = max(length(dv), 1e-6);
    let fl = (l - lp.f1.x) / l * a * lp.f1.y / max(1.0, min(di, dj));
    force += dv * (fl * dj / (di + dj));
  }
  force -= p * (lp.f1.z * a);
  vel[i] = vec4f(vel[i].xyz + force, 0.0);
}

@compute @workgroup_size(64)
fn integrate(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
  let i = idx(gid, nwg);
  if (i >= lp.counts.y) { return; }
  heat[i] = select(heat[i] * lp.f2.z, 0.0, heat[i] * lp.f2.z < 1e-4);
  let f = nattr[i].z;
  if ((f & (F_DEAD | F_PINNED | F_DRAGGING)) != 0u) { vel[i] = vec4f(0.0); return; }
  var v = vel[i].xyz * (1.0 - lp.f1.w);
  if (lp.counts.w == 2u) { v.z = 0.0; }
  let sp = length(v);
  if (sp > lp.f2.y) { v = v * (lp.f2.y / sp); }
  vel[i] = vec4f(v, 0.0);
  if (sp == 0.0) { return; }
  var p = pos[i].xyz + v;
  if (lp.counts.w == 2u) { p.z = 0.0; }
  pos[i] = vec4f(p, pos[i].w);
}
`;
