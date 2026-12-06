"use strict";exports.id=179,exports.ids=[179],exports.modules={3179:(a,b,c)=>{c.d(b,{WebGL2Backend:()=>n});var d=c(435),e=c(4346),f=c(7844),g=`#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform mat4 uView, uProj, uViewProj;
uniform vec4 uViewport;   // w h 1/w 1/h
uniform vec4 uP0;         // sizeScale, ortho, time, minPx
uniform vec4 uP1;         // widthScale, edgeOpacity, dimAlpha, curve
uniform uvec4 uCounts;    // nodeHW, edgeHW, shading, bits
uniform vec4 uAccent;     // rgb, newDur
uniform vec4 uBg;
uniform vec4 uP2;         // ambient, roughness, rim, 0
uniform vec4 uOverride;   // overrideActive
uniform sampler2D uPos;    // RGBA32F, texW wide
uniform usampler2D uAttr;  // RGBA32UI: color, sizeBits, flags, birthBits
uniform int uTexW;

const uint F_SELECTED = 1u, F_HIDDEN = 2u, F_HIGHLIGHT = 8u, F_DEAD = 16u, F_HOVERED = 32u, F_NEW = 64u, F_DIMMED = 128u, F_DRAGGING = 256u, F_SNAP = 512u;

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
`,h=`${g}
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
}`,i=`${g}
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
  if ((hlActive() && !emphasized(f)) || (f & F_DIMMED) != 0u) L = mix(uBg.rgb, L, uP1.z);
  if (uP2.w > 0.5) L *= 1.0 - 0.55 * (1.0 - smoothstep(0.5, 2.0, edgePx));
  vec4 clip = uProj * vec4(hit, 1.0);
  gl_FragDepth = (clip.z / clip.w) * 0.5 + 0.5;
  oColor = vec4(L * cov, cov);
  oNormal = vec4(n, -hit.z);
  oId = vId;
}`,j=`${g}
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
  if ((ef & 1u) != 0u || (ef & 32u) != 0u) { c.rgb = uAccent.rgb; alpha = 1.0; }
  else if (hlActive()) { alpha = hl ? min(1.0, alpha * 3.0 + 0.35) : alpha * uP1.z * 0.6; }
  if ((ef & 64u) != 0u) { c.rgb = mix(c.rgb, uAccent.rgb, 0.7); alpha = max(alpha, 0.85); }
  vColor = vec4(c.rgb, alpha * min(wpx, 1.0));
  vEdge = uint(gl_InstanceID);
}`,k=`${g}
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
}`,l=`#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`,m=`#version 300 es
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
}`,n=class a{static create(b){return new a(b.canvas)}constructor(a){this.kind="webgl2",this.stats={visibleNodes:0,visibleEdges:0,gpuMs:null,passMs:{}},this.texH=1,this.edgeCap=0,this.nodeHW=0,this.edgeHW=0,this.fbo=null,this.rt=null,this.cssW=1,this.cssH=1,this.dpr=1,this.uniformCache=new Map,this.posStage=new Float32Array(0),this.attrStage=new Uint32Array(0),this.storeRef=null,this.lastFrame=null,this.overridden=new Set,this.canvas=a;let b=a.getContext("webgl2",{antialias:!1,depth:!1,alpha:!1,premultipliedAlpha:!1,preserveDrawingBuffer:!1});if(!b)throw Error("WebGL2 not available");if(!b.getExtension("EXT_color_buffer_float"))throw Error("EXT_color_buffer_float required");this.gl=b,a.addEventListener?.("webglcontextlost",a=>{a.preventDefault(),this.onDeviceLost?.("webgl context lost")}),this.progNode=this.program(h,i),this.progEdge=this.program(j,k),this.progComp=this.program(l,m),this.posTex=this.dataTex(b.RGBA32F,1),this.attrTex=this.dataTex(b.RGBA32UI,1),this.emptyVao=b.createVertexArray(),this.edgeVao=b.createVertexArray(),this.endsBuf=b.createBuffer(),this.eattrBuf=b.createBuffer(),b.bindVertexArray(this.edgeVao),b.bindBuffer(b.ARRAY_BUFFER,this.endsBuf),b.enableVertexAttribArray(0),b.vertexAttribIPointer(0,2,b.UNSIGNED_INT,0,0),b.vertexAttribDivisor(0,1),b.bindBuffer(b.ARRAY_BUFFER,this.eattrBuf),b.enableVertexAttribArray(1),b.vertexAttribIPointer(1,4,b.UNSIGNED_INT,0,0),b.vertexAttribDivisor(1,1),b.bindVertexArray(null)}program(a,b){let c=this.gl,d=(a,b)=>{let d=c.createShader(a);if(c.shaderSource(d,b),c.compileShader(d),!c.getShaderParameter(d,c.COMPILE_STATUS))throw Error("GLSL: "+c.getShaderInfoLog(d));return d},e=c.createProgram();if(c.attachShader(e,d(c.VERTEX_SHADER,a)),c.attachShader(e,d(c.FRAGMENT_SHADER,b)),c.linkProgram(e),!c.getProgramParameter(e,c.LINK_STATUS))throw Error("GLSL link: "+c.getProgramInfoLog(e));return e}loc(a,b){let c=this.uniformCache.get(a);return c||this.uniformCache.set(a,c=new Map),c.has(b)||c.set(b,this.gl.getUniformLocation(a,b)),c.get(b)}dataTex(a,b){let c=this.gl,d=c.createTexture();return c.bindTexture(c.TEXTURE_2D,d),c.texStorage2D(c.TEXTURE_2D,1,a,2048,b),c.texParameteri(c.TEXTURE_2D,c.TEXTURE_MIN_FILTER,c.NEAREST),c.texParameteri(c.TEXTURE_2D,c.TEXTURE_MAG_FILTER,c.NEAREST),d}sync(a,b,c){let d=this.gl;this.storeRef=a;let e=a.nodeHighWater,g=a.edgeHighWater,h=Math.max(1,Math.ceil(a.nodeCapacity/2048)),i=0===this.nodeHW||b.nodesGrown;h>this.texH&&(d.deleteTexture(this.posTex),d.deleteTexture(this.attrTex),this.texH=h,this.posTex=this.dataTex(d.RGBA32F,h),this.attrTex=this.dataTex(d.RGBA32UI,h),i=!0);let j=a.nodes,k=a=>{let b=1/0,c=-1;for(let d of a)for(let a of d??[])b=Math.min(b,a.start),c=Math.max(c,a.end);return c>b?{start:b,end:Math.min(c,e)}:null},l=i?{start:0,end:e}:k([b.nodes.position,e>this.nodeHW?[{start:this.nodeHW,end:e}]:[]]),m=i?{start:0,end:e}:k([b.nodes.color,b.nodes.size,b.nodes.flags,e>this.nodeHW?[{start:this.nodeHW,end:e}]:[]]);if(l&&l.end>l.start){let a=Math.floor(l.start/2048),b=Math.floor((l.end-1)/2048),c=(b-a+1)*2048;this.posStage.length<4*c&&(this.posStage=new Float32Array(4*c));let e=j.position.subarray(2048*a*4,Math.min(j.position.length,(b+1)*8192));this.posStage.set(e),d.bindTexture(d.TEXTURE_2D,this.posTex),d.texSubImage2D(d.TEXTURE_2D,0,0,a,2048,b-a+1,d.RGBA,d.FLOAT,this.posStage,0)}if(m&&m.end>m.start){let a=Math.floor(m.start/2048),b=Math.floor((m.end-1)/2048),g=(b-a+1)*2048;this.attrStage.length<4*g&&(this.attrStage=new Uint32Array(4*g));let h=new Float32Array(this.attrStage.buffer),i=2048*a,k=Math.min(i+g,e);for(let a=i,b=0;a<k;a++,b+=4)this.attrStage[b]=j.color[a],h[b+1]=j.size[a],this.attrStage[b+2]=j.flags[a],h[b+3]=c[a]??-1e9;for(let a=k,b=(k-i)*4;a<i+g;a++,b+=4)this.attrStage[b+2]=f.tx.DEAD;d.bindTexture(d.TEXTURE_2D,this.attrTex),d.texSubImage2D(d.TEXTURE_2D,0,0,a,2048,b-a+1,d.RGBA_INTEGER,d.UNSIGNED_INT,this.attrStage,0)}let n=a.edges,o=0===this.edgeHW||b.edgesGrown||a.edgeCapacity>this.edgeCap;a.edgeCapacity>this.edgeCap&&(this.edgeCap=a.edgeCapacity,d.bindBuffer(d.ARRAY_BUFFER,this.endsBuf),d.bufferData(d.ARRAY_BUFFER,8*this.edgeCap,d.DYNAMIC_DRAW),d.bindBuffer(d.ARRAY_BUFFER,this.eattrBuf),d.bufferData(d.ARRAY_BUFFER,16*this.edgeCap,d.DYNAMIC_DRAW),o=!0);let p=1/0,q=-1,r=a=>a?.forEach(a=>(p=Math.min(p,a.start),q=Math.max(q,a.end)));if(o?(p=0,q=g):([b.edges.src,b.edges.dst,b.edges.color,b.edges.width,b.edges.curvature,b.edges.flags].forEach(r),g>this.edgeHW&&r([{start:this.edgeHW,end:g}])),(q=Math.min(q,g))>p){let a=q-p,b=new Uint32Array(2*a),c=new Uint32Array(4*a),e=new Float32Array(c.buffer);for(let d=0;d<a;d++){let a=p+d;b[2*d]=n.src[a],b[2*d+1]=n.dst[a],c[4*d]=n.color[a],e[4*d+1]=n.width[a],e[4*d+2]=n.curvature[a],c[4*d+3]=n.flags[a]}d.bindBuffer(d.ARRAY_BUFFER,this.endsBuf),d.bufferSubData(d.ARRAY_BUFFER,8*p,b),d.bindBuffer(d.ARRAY_BUFFER,this.eattrBuf),d.bufferSubData(d.ARRAY_BUFFER,16*p,c)}this.nodeHW=e,this.edgeHW=g}resize(a,b,c){this.cssW=a,this.cssH=b,this.dpr=c,this.applySize(1)}applySize(a){let b=this.gl,c=Math.max(1,Math.round(this.cssW*this.dpr*a)),d=Math.max(1,Math.round(this.cssH*this.dpr*a)),e=this.canvas;if((e.width!==c||e.height!==d)&&(e.width=c,e.height=d),this.rt&&this.rt.w===c&&this.rt.h===d)return;this.rt&&(b.deleteTexture(this.rt.color),b.deleteTexture(this.rt.normal),b.deleteTexture(this.rt.id),b.deleteRenderbuffer(this.rt.depth));let f=a=>{let e=b.createTexture();return b.bindTexture(b.TEXTURE_2D,e),b.texStorage2D(b.TEXTURE_2D,1,a,c,d),b.texParameteri(b.TEXTURE_2D,b.TEXTURE_MIN_FILTER,b.NEAREST),b.texParameteri(b.TEXTURE_2D,b.TEXTURE_MAG_FILTER,b.NEAREST),e},g=f(b.RGBA16F),h=f(b.RGBA16F),i=f(b.R32UI),j=b.createRenderbuffer();b.bindRenderbuffer(b.RENDERBUFFER,j),b.renderbufferStorage(b.RENDERBUFFER,b.DEPTH_COMPONENT32F,c,d),this.fbo??=b.createFramebuffer(),b.bindFramebuffer(b.FRAMEBUFFER,this.fbo),b.framebufferTexture2D(b.FRAMEBUFFER,b.COLOR_ATTACHMENT0,b.TEXTURE_2D,g,0),b.framebufferTexture2D(b.FRAMEBUFFER,b.COLOR_ATTACHMENT1,b.TEXTURE_2D,h,0),b.framebufferTexture2D(b.FRAMEBUFFER,b.COLOR_ATTACHMENT2,b.TEXTURE_2D,i,0),b.framebufferRenderbuffer(b.FRAMEBUFFER,b.DEPTH_ATTACHMENT,b.RENDERBUFFER,j),b.drawBuffers([b.COLOR_ATTACHMENT0,b.COLOR_ATTACHMENT1,b.COLOR_ATTACHMENT2]),b.bindFramebuffer(b.FRAMEBUFFER,null),this.rt={color:g,normal:h,id:i,depth:j,w:c,h:d}}setCommon(a,b){let c=this.gl,f=b.matrices,g=b.settings,h=this.rt,i=b=>this.loc(a,b),j=new Float32Array([1,0,0,0,0,1,0,0,0,0,2,0,0,0,-1,1]),k=d.p.multiply(d.p.create(),j,f.proj),l=d.p.multiply(d.p.create(),k,f.view);c.uniformMatrix4fv(i("uView"),!1,f.view),c.uniformMatrix4fv(i("uProj"),!1,k),c.uniformMatrix4fv(i("uViewProj"),!1,l),c.uniform4f(i("uViewport"),h.w,h.h,1/h.w,1/h.h),c.uniform4f(i("uP0"),g.sizeScale,+!!f.ortho,b.timeSec,g.minPx*this.dpr),c.uniform4f(i("uP1"),g.edgeWidthScale*this.dpr,g.edgeOpacity,(0,e.N0)(g.dimAlpha),g.edgeCurve);let m=+("2d"===g.mode||"flat"===g.shading);c.uniform4ui(i("uCounts"),this.nodeHW,this.edgeHW,m,!!g.highlightActive|2*!!g.arrows);let n=g.accent.map(e.N0),o=g.background.map(e.N0);c.uniform4f(i("uAccent"),n[0],n[1],n[2],g.newDuration),c.uniform4f(i("uBg"),o[0],o[1],o[2],1),c.uniform4f(i("uP2"),.55,.38,g.rim,+!!g.outline),c.uniform1i(i("uTexW"),2048),c.activeTexture(c.TEXTURE0),c.bindTexture(c.TEXTURE_2D,this.posTex),c.uniform1i(i("uPos"),0),c.activeTexture(c.TEXTURE1),c.bindTexture(c.TEXTURE_2D,this.attrTex),c.uniform1i(i("uAttr"),1)}render(a){let b=this.gl;if(!this.rt)return;this.lastFrame=a,this.applyOverrides(a);let c=this.rt;b.bindFramebuffer(b.FRAMEBUFFER,this.fbo),b.viewport(0,0,c.w,c.h),b.clearBufferfv(b.COLOR,0,[0,0,0,0]),b.clearBufferfv(b.COLOR,1,[0,0,1,0]),b.clearBufferuiv(b.COLOR,2,[f.xN,0,0,0]),b.clearBufferfv(b.DEPTH,0,[1]),b.enable(b.DEPTH_TEST),b.depthFunc(b.LESS),b.depthMask(!0),b.enable(b.BLEND),b.blendFuncSeparate(b.ONE,b.ONE_MINUS_SRC_ALPHA,b.ONE,b.ONE_MINUS_SRC_ALPHA),b.useProgram(this.progNode),this.setCommon(this.progNode,a),b.bindVertexArray(this.emptyVao),this.nodeHW&&b.drawArraysInstanced(b.TRIANGLE_STRIP,0,4,this.nodeHW),b.depthMask(!1),b.useProgram(this.progEdge),this.setCommon(this.progEdge,a),b.bindVertexArray(this.edgeVao),this.edgeHW&&b.drawArraysInstanced(b.TRIANGLE_STRIP,0,26,this.edgeHW),b.depthMask(!0),b.disable(b.BLEND),b.disable(b.DEPTH_TEST),b.bindFramebuffer(b.FRAMEBUFFER,null),b.viewport(0,0,c.w,c.h),b.useProgram(this.progComp),b.bindVertexArray(this.emptyVao);let d=a.settings,g=d.background.map(e.N0);b.activeTexture(b.TEXTURE0),b.bindTexture(b.TEXTURE_2D,c.color),b.uniform1i(this.loc(this.progComp,"uColor"),0),b.activeTexture(b.TEXTURE1),b.bindTexture(b.TEXTURE_2D,c.normal),b.uniform1i(this.loc(this.progComp,"uNormal"),1),b.activeTexture(b.TEXTURE2),b.bindTexture(b.TEXTURE_2D,c.id),b.uniform1i(this.loc(this.progComp,"uId"),2),b.uniform4f(this.loc(this.progComp,"uBg"),g[0],g[1],g[2],1),b.uniform4f(this.loc(this.progComp,"uOpts"),+!!d.outline,d.outlineStrength,d.exposure,2*("none"===d.tonemap)),b.drawArrays(b.TRIANGLES,0,3),this.stats.visibleNodes=this.nodeHW,this.stats.visibleEdges=this.edgeHW}applyOverrides(a){let b=a.overrides,c=this.storeRef;if(!c)return;let d=this.gl;d.bindTexture(d.TEXTURE_2D,this.posTex);let e=(a,b)=>d.texSubImage2D(d.TEXTURE_2D,0,a%2048,Math.floor(a/2048),1,1,d.RGBA,d.FLOAT,new Float32Array([b[0],b[1],b[2],0]));for(let a of this.overridden)b?.has(a)||e(a,c.nodes.position.subarray(4*a,4*a+4));if(this.overridden.clear(),b)for(let[a,c]of b)e(a,c),this.overridden.add(a)}async pick(a,b,c=0){let d=this.gl,e=this.rt;if(!e)return f.xN;let g=Math.floor(a*this.dpr),h=e.h-1-Math.floor(b*this.dpr);if(g<0||h<0||g>=e.w||h>=e.h)return f.xN;let i=Math.min(4,Math.ceil(c*this.dpr)),j=2*i+1,k=Math.max(0,Math.min(e.w-j,g-i)),l=Math.max(0,Math.min(e.h-j,h-i));d.bindFramebuffer(d.READ_FRAMEBUFFER,this.fbo),d.readBuffer(d.COLOR_ATTACHMENT2);let m=new Uint32Array(j*j*4);d.readPixels(k,l,j,j,d.RGBA_INTEGER,d.UNSIGNED_INT,m),d.bindFramebuffer(d.READ_FRAMEBUFFER,null);let n=f.xN,o=1/0;for(let a=0;a<j;a++)for(let b=0;b<j;b++){let c=m[(a*j+b)*4];if(c===f.xN)continue;let d=k+b-g,e=l+a-h,i=d*d+e*e+(0x80000000&c?.5:0);i<o&&(o=i,n=c)}return n>>>0}async lasso(a,b){let c=this.storeRef;if(!c)return new Uint32Array(0);let d=c.nodes.position,e=c.nodes.flags,g=b.viewProj,h=a.length/2,i=1/0,j=1/0,k=-1/0,l=-1/0;for(let b=0;b<h;b++)i=Math.min(i,a[2*b]),k=Math.max(k,a[2*b]),j=Math.min(j,a[2*b+1]),l=Math.max(l,a[2*b+1]);let m=[];for(let b=0;b<c.nodeHighWater;b++){if(e[b]&(f.tx.DEAD|f.tx.HIDDEN))continue;let c=d[4*b],n=d[4*b+1],o=d[4*b+2],p=g[3]*c+g[7]*n+g[11]*o+g[15];if(p<=0)continue;let q=((g[0]*c+g[4]*n+g[8]*o+g[12])/p*.5+.5)*this.cssW,r=(.5-(g[1]*c+g[5]*n+g[9]*o+g[13])/p*.5)*this.cssH;if(q<i||q>k||r<j||r>l)continue;let s=!1;for(let b=0,c=h-1;b<h;c=b++){let d=a[2*b],e=a[2*b+1],f=a[2*c],g=a[2*c+1];e>r!=g>r&&q<(f-d)*(r-e)/(g-e)+d&&(s=!s)}s&&m.push(b)}return Uint32Array.from(m)}async screenshot(a,b){this.applySize(a),this.render(b);let c=this.gl,d=this.rt,e=new Uint8ClampedArray(d.w*d.h*4);c.readPixels(0,0,d.w,d.h,c.RGBA,c.UNSIGNED_BYTE,e);let f=4*d.w,g=new Uint8ClampedArray(f);for(let a=0;a<d.h>>1;a++){let b=a*f,c=(d.h-1-a)*f;g.set(e.subarray(b,b+f)),e.copyWithin(b,c,c+f),e.set(g,c)}let h={width:d.w,height:d.h,data:e};return this.applySize(1),this.lastFrame&&this.render(this.lastFrame),h}dispose(){let a=this.gl.getExtension("WEBGL_lose_context");a?.loseContext()}}}};