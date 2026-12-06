import { useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { NodeFlag, type GraphStore } from '@topo-graph/core';

/**
 * <GraphLayer> for react-three-fiber (spec T36): renders a topo-graph store inside an existing
 * three.js scene so it composes with other 3D content. Nodes are ray-cast sphere impostors
 * (same math as the core renderer, as a GLSL ShaderMaterial on instanced quads with exact
 * per-pixel depth); edges are one LineSegments draw. Documented envelope: up to ~250k nodes.
 * Position/color/size updates are applied incrementally from the store's dirty ranges.
 */
export interface GraphLayerProps {
  store: GraphStore;
  sizeScale?: number;
  edgeOpacity?: number;
  edgeColor?: THREE.ColorRepresentation;
  /** light direction in view space */
  lightDir?: [number, number, number];
}

const VS = /* glsl */ `
attribute vec4 iPos;      // xyz, size
attribute vec4 iColor;    // rgb (linear), alive
uniform float uSizeScale;
varying vec3 vCenter;
varying vec3 vPos;
varying float vRadius;
varying vec3 vColor;
void main() {
  vec4 c4 = modelViewMatrix * vec4(iPos.xyz, 1.0);
  vec3 c = c4.xyz;
  float r = iPos.w * uSizeScale;
  if (iColor.a < 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float d = length(c);
  float s = r * d / sqrt(max(d * d - r * r, 1e-6));
  vec3 fwd = normalize(c);
  vec3 up0 = abs(fwd.y) > 0.99 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
  vec3 right = normalize(cross(fwd, up0));
  vec3 up = cross(right, fwd);
  vec3 p = c + (right * position.x + up * position.y) * s * 1.05;
  vCenter = c; vPos = p; vRadius = r; vColor = iColor.rgb;
  gl_Position = projectionMatrix * vec4(p, 1.0);
}`;

const FS = /* glsl */ `
uniform vec3 uLight;
uniform mat4 projectionMatrix;
varying vec3 vCenter;
varying vec3 vPos;
varying float vRadius;
varying vec3 vColor;
void main() {
  vec3 rd = normalize(vPos);
  vec3 oc = -vCenter;
  float b = dot(oc, rd);
  float h = b * b - (dot(oc, oc) - vRadius * vRadius);
  if (h < 0.0) discard;
  vec3 hit = (-b - sqrt(h)) * rd;
  vec3 n = normalize(hit - vCenter);
  vec3 v = -rd;
  vec3 L = vColor * (0.35 + 0.65 * max(dot(n, normalize(uLight)), 0.0));
  L += pow(max(dot(n, normalize(v + normalize(uLight))), 0.0), 48.0) * 0.3;
  L += pow(1.0 - max(dot(n, v), 0.0), 3.0) * 0.25;
  vec4 clip = projectionMatrix * vec4(hit, 1.0);
  gl_FragDepth = (clip.z / clip.w) * 0.5 + 0.5;
  gl_FragColor = vec4(L, 1.0);
  #include <colorspace_fragment>
}`;

function unpack(c: number, out: Float32Array, o: number) {
  const tl = (x: number) => {
    const v = x / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  out[o] = tl(c & 255);
  out[o + 1] = tl((c >>> 8) & 255);
  out[o + 2] = tl((c >>> 16) & 255);
}

export function GraphLayer({ store, sizeScale = 1, edgeOpacity = 0.25, edgeColor = '#7f93b5', lightDir = [-0.4, 0.7, 0.6] }: GraphLayerProps) {
  const nodes = useMemo(() => {
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    const mat = new THREE.ShaderMaterial({
      vertexShader: VS,
      fragmentShader: FS,
      uniforms: { uSizeScale: { value: sizeScale }, uLight: { value: new THREE.Vector3(...lightDir) } },
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    return { geo, mat, mesh };
  }, []);
  const edges = useMemo(() => {
    const geo = new THREE.BufferGeometry();
    const mat = new THREE.LineBasicMaterial({ color: edgeColor, transparent: true, opacity: edgeOpacity, depthWrite: false });
    const lines = new THREE.LineSegments(geo, mat);
    lines.frustumCulled = false;
    return { geo, mat, lines };
  }, []);

  useEffect(() => {
    nodes.mat.uniforms.uSizeScale.value = sizeScale;
    nodes.mat.uniforms.uLight.value.set(...lightDir);
    edges.mat.opacity = edgeOpacity;
    edges.mat.color.set(edgeColor);
  }, [sizeScale, edgeOpacity, edgeColor, lightDir[0], lightDir[1], lightDir[2]]);

  useEffect(() => {
    if (store.nodeHighWater > 250_000) console.warn('[topo-graph/r3f] GraphLayer is documented up to ~250k nodes; use <GraphCanvas> for larger graphs.');
    return () => {
      nodes.geo.dispose();
      nodes.mat.dispose();
      edges.geo.dispose();
      edges.mat.dispose();
    };
  }, [store]);

  // full rebuild on topology / growth, cheap attribute refresh otherwise
  const sync = useMemo(() => {
    let cap = 0;
    let edgeVersion = -1;
    let iPos: THREE.InstancedBufferAttribute | null = null;
    let iColor: THREE.InstancedBufferAttribute | null = null;
    return (force: boolean) => {
      const d = store.takeDirty();
      const n = store.nodeHighWater;
      const P = store.nodes.position, S = store.nodes.size, C = store.nodes.color, F = store.nodes.flags;
      if (force || !iPos || n > cap || d.nodesGrown) {
        cap = Math.max(n, 1);
        iPos = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
        iColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
        nodes.geo.setAttribute('iPos', iPos);
        nodes.geo.setAttribute('iColor', iColor);
        force = true;
      }
      const posArr = iPos.array as Float32Array, colArr = iColor!.array as Float32Array;
      const ranges = force ? [{ start: 0, end: n }] : [...(d.nodes.position ?? []), ...(d.nodes.size ?? []), ...(d.nodes.color ?? []), ...(d.nodes.flags ?? [])];
      for (const r of ranges) {
        for (let i = r.start; i < Math.min(r.end, n); i++) {
          posArr[i * 4] = P[i * 4];
          posArr[i * 4 + 1] = P[i * 4 + 1];
          posArr[i * 4 + 2] = P[i * 4 + 2];
          posArr[i * 4 + 3] = S[i];
          unpack(C[i], colArr, i * 4);
          colArr[i * 4 + 3] = F[i] & (NodeFlag.DEAD | NodeFlag.HIDDEN) ? 0 : 1;
        }
      }
      if (ranges.length) {
        iPos.needsUpdate = true;
        iColor!.needsUpdate = true;
      }
      nodes.geo.instanceCount = n;
      // edges: rebuild endpoints when topology or any position changed
      if (force || d.topologyChanged || ranges.length || edgeVersion !== store.adjacency.version) {
        edgeVersion = store.adjacency.version;
        const E = store.edges;
        const m = store.edgeHighWater;
        const arr = new Float32Array(m * 6);
        let k = 0;
        for (let e = 0; e < m; e++) {
          if (E.flags[e] & 16) continue;
          const a = E.src[e], b = E.dst[e];
          if (F[a] & (NodeFlag.DEAD | NodeFlag.HIDDEN) || F[b] & (NodeFlag.DEAD | NodeFlag.HIDDEN)) continue;
          arr[k++] = P[a * 4]; arr[k++] = P[a * 4 + 1]; arr[k++] = P[a * 4 + 2];
          arr[k++] = P[b * 4]; arr[k++] = P[b * 4 + 1]; arr[k++] = P[b * 4 + 2];
        }
        edges.geo.setAttribute('position', new THREE.BufferAttribute(arr.subarray(0, k), 3));
      }
    };
  }, [store]);

  useEffect(() => sync(true), [sync]);
  useFrame(() => sync(false));

  return (
    <group>
      <primitive object={edges.lines} />
      <primitive object={nodes.mesh} />
    </group>
  );
}
