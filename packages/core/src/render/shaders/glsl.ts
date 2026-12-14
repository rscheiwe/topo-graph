/** GLSL ES 3.0 sources for the WebGL2 fallback (same frame graph, no compute). */

const COMMON = /* glsl */ `#version 300 es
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
`;

export const GL_NODE_VS = /* glsl */ `${COMMON}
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
}`;

export const GL_NODE_FS = /* glsl */ `${COMMON}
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
}`;

export const GL_EDGE_VS = /* glsl */ `${COMMON}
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
}`;

export const GL_EDGE_FS = /* glsl */ `${COMMON}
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
}`;

export const GL_FULL_VS = /* glsl */ `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export const GL_COMPOSITE_FS = /* glsl */ `#version 300 es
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
}`;
