import {
  GrowableBuffer
} from "./chunk-TLINECK3.js";
import {
  mat4,
  vec3
} from "./chunk-JGTIH2TR.js";
import {
  EdgeFlag,
  HEAT_MASK,
  HEAT_SHIFT,
  NodeFlag,
  PALETTE,
  PICK_EDGE_BIT,
  PICK_NONE,
  QUALITY_PRESETS,
  applyStyle,
  defaultSettings,
  packColor,
  parseColor
} from "./chunk-5Q6X5NOI.js";

// ../core/src/store/adjacency.ts
var DeltaAdjacency = class {
  constructor(s) {
    this.s = s;
  }
  s;
  version = 0;
  rebuildFraction = 0.05;
  base = { offsets: new Uint32Array(1), neighbors: new Uint32Array(0), edges: new Uint32Array(0) };
  baseValid = false;
  delta = /* @__PURE__ */ new Map();
  /** edge slots (re)added since the base build: base entries for them are stale */
  deltaEdges = /* @__PURE__ */ new Set();
  deltaAdds = 0;
  deltaRemoves = 0;
  rebuilds = 0;
  /* --------------------------------------------------------- store hooks */
  edgesAdded(slots) {
    if (!this.baseValid) {
      this.version++;
      return;
    }
    const E = this.s.edges;
    for (let i = 0; i < slots.length; i++) {
      const e = slots[i];
      if (this.deltaEdges.has(e)) {
        for (const [node, l] of this.delta) {
          const k = l.indexOf(e);
          if (k >= 0) l.splice(k, 1);
          if (!l.length) this.delta.delete(node);
        }
      }
      this.deltaEdges.add(e);
      const a = E.src[e], b = E.dst[e];
      this.push(a, e);
      if (b !== a) this.push(b, e);
    }
    this.deltaAdds += slots.length;
    this.version++;
  }
  edgesRemoved(count) {
    this.deltaRemoves += count;
    this.version++;
  }
  /** Node flags changed (deaths/revivals): entries are validated on read, just bump the version. */
  nodesChanged() {
    this.version++;
  }
  /** Slots were remapped (compaction, bulk restore): rebuild from scratch on next query. */
  invalidate() {
    this.baseValid = false;
    this.delta.clear();
    this.deltaEdges.clear();
    this.deltaAdds = this.deltaRemoves = 0;
    this.version++;
  }
  push(node, e) {
    let l = this.delta.get(node);
    if (!l) this.delta.set(node, l = []);
    l.push(e);
  }
  /* ---------------------------------------------------------------- build */
  ensure() {
    const over = this.deltaAdds + this.deltaRemoves > Math.max(64, this.s.edgeCount * this.rebuildFraction);
    if (this.baseValid && !over) return;
    this.build();
  }
  build() {
    const n = this.s.nodeHighWater, m = this.s.edgeHighWater;
    const NF = this.s.nodes.flags, E = this.s.edges;
    const deg = new Uint32Array(n + 1);
    const DEADN = NodeFlag.DEAD;
    for (let e = 0; e < m; e++) {
      if (E.flags[e] & EdgeFlag.DEAD) continue;
      const a = E.src[e], b = E.dst[e];
      if (a >= n || b >= n || NF[a] & DEADN || NF[b] & DEADN) continue;
      deg[a]++;
      if (b !== a) deg[b]++;
    }
    const offsets = new Uint32Array(n + 1);
    for (let i = 0; i < n; i++) offsets[i + 1] = offsets[i] + deg[i];
    const neighbors = new Uint32Array(offsets[n]);
    const edges = new Uint32Array(offsets[n]);
    const cur = offsets.slice(0, n);
    for (let e = 0; e < m; e++) {
      if (E.flags[e] & EdgeFlag.DEAD) continue;
      const a = E.src[e], b = E.dst[e];
      if (a >= n || b >= n || NF[a] & DEADN || NF[b] & DEADN) continue;
      let p = cur[a]++;
      neighbors[p] = b;
      edges[p] = e;
      if (b !== a) {
        p = cur[b]++;
        neighbors[p] = a;
        edges[p] = e;
      }
    }
    this.base = { offsets, neighbors, edges };
    this.baseValid = true;
    this.delta.clear();
    this.deltaEdges.clear();
    this.deltaAdds = this.deltaRemoves = 0;
    this.rebuilds++;
  }
  /** Is (slot -> nb via edge e) still a live adjacency? */
  valid(slot, nb, e) {
    const E = this.s.edges, NF = this.s.nodes.flags;
    if (e >= this.s.edgeHighWater || E.flags[e] & EdgeFlag.DEAD) return false;
    const a = E.src[e], b = E.dst[e];
    if (!(a === slot && b === nb || b === slot && a === nb)) return false;
    return !(NF[nb] & NodeFlag.DEAD) && !(NF[slot] & NodeFlag.DEAD);
  }
  /* -------------------------------------------------------------- queries */
  forEachNeighbor(slot, fn) {
    this.ensure();
    if (slot < 0 || slot >= this.s.nodeHighWater) return;
    const B = this.base;
    if (slot + 1 < B.offsets.length) {
      for (let k = B.offsets[slot], end = B.offsets[slot + 1]; k < end; k++) {
        const nb = B.neighbors[k], e = B.edges[k];
        if (!this.deltaEdges.has(e) && this.valid(slot, nb, e)) fn(nb, e);
      }
    }
    const d = this.delta.get(slot);
    if (d) {
      const E = this.s.edges;
      for (const e of d) {
        const nb = E.src[e] === slot ? E.dst[e] : E.src[e];
        if (this.valid(slot, nb, e)) fn(nb, e);
      }
    }
  }
  degree(slot) {
    let c = 0;
    this.forEachNeighbor(slot, () => c++);
    return c;
  }
  kHop(seeds, k) {
    const n = this.s.nodeHighWater, NF = this.s.nodes.flags;
    const seen = new Uint8Array(n);
    let frontier = [];
    const out = [];
    for (let i = 0; i < seeds.length; i++) {
      const x = seeds[i];
      if (x < 0 || x >= n || seen[x] || NF[x] & NodeFlag.DEAD) continue;
      seen[x] = 1;
      frontier.push(x);
      out.push(x);
    }
    for (let h = 0; h < k && frontier.length; h++) {
      const next = [];
      for (const x of frontier) {
        this.forEachNeighbor(x, (nb) => {
          if (seen[nb]) return;
          seen[nb] = 1;
          next.push(nb);
          out.push(nb);
        });
      }
      frontier = next;
    }
    return Uint32Array.from(out);
  }
  baseCSR() {
    if (!this.baseValid) this.build();
    return this.base;
  }
  csr() {
    if (!this.baseValid || this.deltaAdds + this.deltaRemoves > 0 || this.base.offsets.length - 1 < this.s.nodeHighWater) this.build();
    return this.base;
  }
  deltaSize() {
    return this.deltaAdds + this.deltaRemoves;
  }
};

// ../core/src/store/ids.ts
var IdIndex = class {
  constructor(capacity, alive, highWater) {
    this.alive = alive;
    this.highWater = highWater;
    this.explicit = new Uint8Array(Math.max(1, capacity));
  }
  alive;
  highWater;
  /** 1 = slot holds an explicit (non-identity) id */
  explicit;
  idToSlot = /* @__PURE__ */ new Map();
  slotToId = /* @__PURE__ */ new Map();
  grow(capacity) {
    if (capacity <= this.explicit.length) return;
    const e = new Uint8Array(capacity);
    e.set(this.explicit);
    this.explicit = e;
  }
  get(id) {
    if (typeof id === "number" && Number.isInteger(id) && id >= 0 && id < this.highWater() && !this.explicit[id] && this.alive(id)) return id;
    const s = this.idToSlot.get(id);
    return s === void 0 ? -1 : s;
  }
  has(id) {
    return this.get(id) >= 0;
  }
  /** id of a slot (live or dead: dead slots keep their last id for undo bookkeeping) */
  idOf(slot) {
    if (slot < 0 || slot >= this.highWater()) return void 0;
    if (this.explicit[slot]) return this.slotToId.get(slot);
    return slot;
  }
  /** Bind id to slot (slot must be live after the call). */
  set(id, slot) {
    this.clearSlot(slot);
    if (typeof id === "number" && id === slot) {
      this.explicit[slot] = 0;
      const other = this.idToSlot.get(id);
      if (other !== void 0 && other !== slot) this.idToSlot.delete(id);
      return;
    }
    this.explicit[slot] = 1;
    this.idToSlot.set(id, slot);
    this.slotToId.set(slot, id);
  }
  /** Forget the mapping of a slot (on node death the id becomes free; slot keeps nothing). */
  clearSlot(slot) {
    if (!this.explicit[slot]) return;
    const id = this.slotToId.get(slot);
    if (id !== void 0 && this.idToSlot.get(id) === slot) this.idToSlot.delete(id);
    this.slotToId.delete(slot);
    this.explicit[slot] = 0;
  }
  /** Bulk: identity for [0, n) (no-op) — used after compaction / init with 0..n-1 ids. */
  resetIdentity(n) {
    this.explicit.fill(0, 0, n);
    this.idToSlot.clear();
    this.slotToId.clear();
  }
  get exceptions() {
    return this.idToSlot.size;
  }
};

// ../core/src/store/generators.ts
function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = 1664525 * state + 1013904223 >>> 0;
    return state / 4294967296;
  };
}
function nodeIds(n) {
  const out = new Uint32Array(n);
  for (let i = 0; i < n; i++) out[i] = i;
  return out;
}
function cubePositions(n, random) {
  const out = new Float32Array(n * 3), side = Math.max(1, Math.sqrt(n));
  for (let i = 0; i < out.length; i++) out[i] = (random() - 0.5) * side;
  return out;
}
function barabasiAlbert(nodeCount, m = 2, seed = 1) {
  const n = Math.max(0, Math.floor(nodeCount)), links = [], endpoints = [], random = rng(seed), degree = Math.min(Math.max(1, Math.floor(m)), Math.max(0, n - 1));
  for (let i = 1; i < n; i++) {
    const selected = /* @__PURE__ */ new Set();
    while (selected.size < Math.min(degree, i)) {
      const t = endpoints.length ? endpoints[Math.floor(random() * endpoints.length)] : Math.floor(random() * i);
      selected.add(t);
    }
    for (const t of selected) {
      links.push(t, i);
      endpoints.push(t, i);
    }
  }
  const p = cubePositions(n, random), source = new Uint32Array(links.length / 2), target = new Uint32Array(links.length / 2);
  for (let i = 0; i < source.length; i++) {
    source[i] = links[i * 2];
    target[i] = links[i * 2 + 1];
  }
  return { nodes: p, edges: Uint32Array.from(links), init: { nodes: { ids: nodeIds(n), position: p }, edges: { source, target, bySlot: true } } };
}
function grid3d(width, height = width, depth = width) {
  const w = Math.max(0, Math.floor(width)), h = Math.max(0, Math.floor(height)), d = Math.max(0, Math.floor(depth)), n = w * h * d, source = [], target = [], p = new Float32Array(n * 3), side = Math.max(w, h, d, 1), id = (x, y, z) => x + y * w + z * w * h;
  let slot = 0;
  for (let z = 0; z < d; z++) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++, slot++) {
    p[slot * 3] = x - side / 2;
    p[slot * 3 + 1] = y - side / 2;
    p[slot * 3 + 2] = z - side / 2;
    if (x + 1 < w) {
      source.push(slot);
      target.push(id(x + 1, y, z));
    }
    if (y + 1 < h) {
      source.push(slot);
      target.push(id(x, y + 1, z));
    }
    if (z + 1 < d) {
      source.push(slot);
      target.push(id(x, y, z + 1));
    }
  }
  return { nodes: p, edges: Uint32Array.from(source.flatMap((s, i) => [s, target[i]])), init: { nodes: { ids: nodeIds(n), position: p }, edges: { source: Uint32Array.from(source), target: Uint32Array.from(target), bySlot: true } } };
}
function randomGeometric(nodeCount, radius = 0.1, seed = 1) {
  const n = Math.max(0, Math.floor(nodeCount)), r = Math.max(radius, Number.EPSILON), p = new Float32Array(n * 3), random = rng(seed), cells = /* @__PURE__ */ new Map(), cell = (x) => Math.floor(x / r), key = (x, y, z) => `${x},${y},${z}`;
  for (let i = 0; i < n; i++) {
    p[i * 3] = random();
    p[i * 3 + 1] = random();
    p[i * 3 + 2] = random();
    const k = key(cell(p[i * 3]), cell(p[i * 3 + 1]), cell(p[i * 3 + 2])), bucket = cells.get(k);
    if (bucket) bucket.push(i);
    else cells.set(k, [i]);
  }
  const source = [], target = [], r2 = r * r;
  for (let a = 0; a < n; a++) {
    const cx = cell(p[a * 3]), cy = cell(p[a * 3 + 1]), cz = cell(p[a * 3 + 2]);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const bucket = cells.get(key(cx + dx, cy + dy, cz + dz));
      if (!bucket) continue;
      for (const b of bucket) {
        if (b <= a) continue;
        const ux = p[a * 3] - p[b * 3], uy = p[a * 3 + 1] - p[b * 3 + 1], uz = p[a * 3 + 2] - p[b * 3 + 2];
        if (ux * ux + uy * uy + uz * uz <= r2) {
          source.push(a);
          target.push(b);
        }
      }
    }
  }
  return { nodes: p, edges: Uint32Array.from(source.flatMap((s, i) => [s, target[i]])), init: { nodes: { ids: nodeIds(n), position: p }, edges: { source: Uint32Array.from(source), target: Uint32Array.from(target), bySlot: true } } };
}
function rmat(scale, edgeCount, seed = 1, a = 0.57, b = 0.19, c = 0.19) {
  const s = Math.max(0, Math.floor(scale)), n = 2 ** s, m = Math.max(0, Math.floor(edgeCount)), random = rng(seed), source = new Uint32Array(m), target = new Uint32Array(m), d = 1 - a - b - c;
  for (let e = 0; e < m; e++) {
    let u = 0, v = 0, aa = a, bb = b, cc = c, dd = d;
    for (let bit = 1 << Math.max(0, s - 1); bit > 0; bit >>>= 1) {
      const x = random(), cut1 = aa, cut2 = aa + bb, cut3 = aa + bb + cc;
      if (x < cut1) {
        u |= 0;
        v |= 0;
      } else if (x < cut2) {
        v |= bit;
      } else if (x < cut3) {
        u |= bit;
      } else {
        u |= bit;
        v |= bit;
      }
      const sum = aa + bb + cc + dd;
      aa = aa / sum;
      bb = bb / sum;
      cc = cc / sum;
      dd = dd / sum;
    }
    source[e] = u;
    target[e] = v;
  }
  const p = cubePositions(n, random), flat = new Uint32Array(m * 2);
  for (let i = 0; i < m; i++) {
    flat[i * 2] = source[i];
    flat[i * 2 + 1] = target[i];
  }
  return { nodes: p, edges: flat, init: { nodes: { ids: nodeIds(n), position: p }, edges: { source, target, bySlot: true } } };
}
var rgg = randomGeometric;

// ../core/src/store/index.ts
var NODE_PERSIST = NodeFlag.DEAD | NodeFlag.PINNED | NodeFlag.HIDDEN;
var EDGE_PERSIST = EdgeFlag.DEAD | EdgeFlag.DIRECTED | EdgeFlag.HIDDEN;
var NO_SLOT = -1;
var len = (a) => a ? a.length : 0;
var rowBytes = (r) => r.slots.length * (r.kind === "n" ? 56 : 40) + 64;
var Store = class {
  dims;
  nodes;
  edges;
  nodeCapacity;
  edgeCapacity;
  nodeHighWater = 0;
  edgeHighWater = 0;
  nodeCount = 0;
  edgeCount = 0;
  version = 0;
  adjacency;
  history;
  nodeIds;
  edgeIds;
  freeNodes = [];
  freeEdges = [];
  nextAutoEdgeId = 0;
  nodeAttrs = /* @__PURE__ */ new Map();
  edgeAttrs = /* @__PURE__ */ new Map();
  listeners = /* @__PURE__ */ new Set();
  dirty = emptyDirty();
  defaults;
  /** set while a command batch is recording */
  rec = null;
  constructor(init) {
    this.dims = init.dims ?? 3;
    this.defaults = { nodeColor: 4294954086, nodeSize: 1, edgeColor: 4289366118, edgeWidth: 1, ...init.defaults };
    const n0 = len(init.nodes?.ids);
    const e0 = init.edges?.source.length ?? 0;
    this.nodeCapacity = Math.max(16, init.capacity?.nodes ?? 0, Math.ceil(n0 * 1.25));
    this.edgeCapacity = Math.max(16, init.capacity?.edges ?? 0, Math.ceil(e0 * 1.25));
    this.nodes = makeNodeColumns(this.nodeCapacity);
    this.edges = makeEdgeColumns(this.edgeCapacity);
    this.nodeIds = new IdIndex(this.nodeCapacity, (s) => !(this.nodes.flags[s] & NodeFlag.DEAD), () => this.nodeHighWater);
    this.edgeIds = new IdIndex(this.edgeCapacity, (s) => !(this.edges.flags[s] & EdgeFlag.DEAD), () => this.edgeHighWater);
    this.adjacency = new DeltaAdjacency(this);
    this.history = new Hist(this, init.history?.maxSteps ?? 200, init.history?.maxBytes ?? 256 * 1024 * 1024);
    if (init.nodes) this.bulkNodes(init.nodes);
    if (init.edges) this.bulkEdges(init.edges);
  }
  /* ----------------------------------------------------------- bulk init */
  bulkNodes(n) {
    const ids = n.ids;
    const m = ids.length;
    const N = this.nodes;
    let identity = true;
    for (let i = 0; i < m; i++) {
      if (ids[i] !== i) {
        identity = false;
        break;
      }
    }
    this.nodeHighWater = m;
    if (!identity) {
      for (let i = 0; i < m; i++) {
        const id = ids[i];
        if (this.nodeIds.has(id)) throw new Error(`topo-graph: duplicate node id ${String(id)}`);
        this.nodeIds.set(id, i);
      }
    }
    if (n.position) {
      const P = n.position;
      for (let i = 0; i < m; i++) {
        N.position[i * 4] = P[i * 3];
        N.position[i * 4 + 1] = P[i * 3 + 1];
        N.position[i * 4 + 2] = this.dims === 3 ? P[i * 3 + 2] : 0;
      }
    } else {
      this.scatter(0, m);
    }
    const color = toU32Colors(n.color);
    if (color) N.color.set(color.subarray(0, m));
    else N.color.fill(this.defaults.nodeColor, 0, m);
    if (n.size) N.size.set(n.size.subarray(0, m));
    else N.size.fill(this.defaults.nodeSize, 0, m);
    N.mass.fill(1, 0, m);
    N.flags.fill(0, 0, m);
    for (const [k, v] of Object.entries(n.attrs ?? {})) this.nodeAttrs.set(k, v);
    this.nodeCount = m;
    this.markDirty("node", "position", 0, m);
    this.markDirty("node", "color", 0, m);
    this.markDirty("node", "size", 0, m);
    this.markDirty("node", "flags", 0, m);
  }
  bulkEdges(e) {
    const m = e.source.length;
    const src = new Uint32Array(m), dst = new Uint32Array(m);
    let k = 0;
    const keep = new Uint32Array(m);
    for (let i = 0; i < m; i++) {
      const a = e.bySlot ? Number(e.source[i]) : this.slotOf(e.source[i]);
      const b = e.bySlot ? Number(e.target[i]) : this.slotOf(e.target[i]);
      if (a < 0 || b < 0 || a >= this.nodeHighWater || b >= this.nodeHighWater) continue;
      src[k] = a;
      dst[k] = b;
      keep[k] = i;
      k++;
    }
    let order;
    if (e.preserveOrder) {
      order = new Uint32Array(k);
      for (let i = 0; i < k; i++) order[i] = i;
    } else {
      const count = new Uint32Array(this.nodeHighWater + 1);
      for (let i = 0; i < k; i++) count[src[i] + 1]++;
      for (let i = 0; i < this.nodeHighWater; i++) count[i + 1] += count[i];
      order = new Uint32Array(k);
      for (let i = 0; i < k; i++) order[count[src[i]]++] = i;
    }
    const E = this.edges;
    const color = toU32Colors(e.color);
    const dirFlag = e.directed ? EdgeFlag.DIRECTED : 0;
    for (let j = 0; j < k; j++) {
      const i = order[j];
      const inIdx = keep[i];
      E.src[j] = src[i];
      E.dst[j] = dst[i];
      E.color[j] = color ? color[inIdx] : this.defaults.edgeColor;
      E.width[j] = e.width ? e.width[inIdx] : this.defaults.edgeWidth;
      E.curvature[j] = e.curvature ? e.curvature[inIdx] : 0;
      E.flags[j] = dirFlag;
    }
    this.edgeHighWater = k;
    if (e.ids) {
      for (let j = 0; j < k; j++) {
        const id = e.ids[keep[order[j]]];
        if (this.edgeIds.has(id)) throw new Error(`topo-graph: duplicate edge id ${String(id)}`);
        this.edgeIds.set(id, j);
      }
      this.nextAutoEdgeId = k;
    } else {
      this.nextAutoEdgeId = k;
    }
    this.edgeCount = k;
    this.adjacency.invalidate();
    for (const c of ["src", "dst", "color", "width", "curvature", "flags"]) this.markDirty("edge", c, 0, k);
    this.dirty.topologyChanged = true;
  }
  scatter(from, to) {
    const R = Math.cbrt(Math.max(1, to)) * 10;
    for (let i = from; i < to; i++) {
      this.nodes.position[i * 4] = (Math.random() - 0.5) * R;
      this.nodes.position[i * 4 + 1] = (Math.random() - 0.5) * R;
      this.nodes.position[i * 4 + 2] = this.dims === 3 ? (Math.random() - 0.5) * R : 0;
    }
  }
  /* -------------------------------------------------------------- capacity */
  growNodes(need) {
    if (need <= this.nodeCapacity) return;
    const cap = Math.max(need, this.nodeCapacity * 2);
    const o = this.nodes, x = makeNodeColumns(cap);
    x.position.set(o.position);
    x.color.set(o.color);
    x.size.set(o.size);
    x.flags.set(o.flags);
    x.mass.set(o.mass);
    this.nodes = x;
    this.nodeCapacity = cap;
    this.nodeIds.grow(cap);
    this.dirty.nodesGrown = true;
  }
  growEdges(need) {
    if (need <= this.edgeCapacity) return;
    const cap = Math.max(need, this.edgeCapacity * 2);
    const o = this.edges, x = makeEdgeColumns(cap);
    x.src.set(o.src);
    x.dst.set(o.dst);
    x.color.set(o.color);
    x.width.set(o.width);
    x.curvature.set(o.curvature);
    x.flags.set(o.flags);
    this.edges = x;
    this.edgeCapacity = cap;
    this.edgeIds.grow(cap);
    this.dirty.edgesGrown = true;
  }
  takeNodeSlot() {
    while (this.freeNodes.length) {
      const s = this.freeNodes.pop();
      if (this.nodes.flags[s] & NodeFlag.DEAD) return s;
    }
    this.growNodes(this.nodeHighWater + 1);
    return this.nodeHighWater++;
  }
  takeEdgeSlot() {
    while (this.freeEdges.length) {
      const s = this.freeEdges.pop();
      if (this.edges.flags[s] & EdgeFlag.DEAD) return s;
    }
    this.growEdges(this.edgeHighWater + 1);
    return this.edgeHighWater++;
  }
  /* --------------------------------------------------------------- lookups */
  slotOf(id) {
    return this.nodeIds.get(id);
  }
  idOf(slot) {
    if (slot < 0 || slot >= this.nodeHighWater || this.nodes.flags[slot] & NodeFlag.DEAD) return void 0;
    return this.nodeIds.idOf(slot);
  }
  edgeSlotOf(id) {
    return this.edgeIds.get(id);
  }
  edgeIdOf(slot) {
    if (slot < 0 || slot >= this.edgeHighWater || this.edges.flags[slot] & EdgeFlag.DEAD) return void 0;
    return this.edgeIds.idOf(slot);
  }
  attr(target, name) {
    return (target === "node" ? this.nodeAttrs : this.edgeAttrs).get(name);
  }
  /* --------------------------------------------------------------- dirty */
  markDirty(target, column, start, end) {
    if (end <= start) return;
    const x = target === "node" ? this.dirty.nodes : this.dirty.edges;
    const r = x[column]?.[0];
    x[column] = [r ? { start: Math.min(r.start, start), end: Math.max(r.end, end) } : { start, end }];
  }
  takeDirty() {
    const d = this.dirty;
    this.dirty = emptyDirty();
    return d;
  }
  setNodeFlag(slots, flag, on) {
    const F = this.nodes.flags;
    let lo = Infinity, hi = -1;
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (s < 0 || s >= this.nodeHighWater) continue;
      F[s] = on ? F[s] | flag : F[s] & ~flag;
      if (s < lo) lo = s;
      if (s > hi) hi = s;
    }
    if (hi >= lo) this.markDirty("node", "flags", lo, hi + 1);
  }
  setEdgeFlag(slots, flag, on) {
    const F = this.edges.flags;
    let lo = Infinity, hi = -1;
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (s < 0 || s >= this.edgeHighWater) continue;
      F[s] = on ? F[s] | flag : F[s] & ~flag;
      if (s < lo) lo = s;
      if (s > hi) hi = s;
    }
    if (hi >= lo) this.markDirty("edge", "flags", lo, hi + 1);
  }
  clearNodeFlag(flag) {
    const F = this.nodes.flags, n = this.nodeHighWater;
    let lo = Infinity, hi = -1;
    for (let i = 0; i < n; i++) {
      if (F[i] & flag) {
        F[i] &= ~flag;
        if (i < lo) lo = i;
        hi = i;
      }
    }
    if (hi >= lo) this.markDirty("node", "flags", lo, hi + 1);
  }
  clearEdgeFlag(flag) {
    const F = this.edges.flags, n = this.edgeHighWater;
    let lo = Infinity, hi = -1;
    for (let i = 0; i < n; i++) {
      if (F[i] & flag) {
        F[i] &= ~flag;
        if (i < lo) lo = i;
        hi = i;
      }
    }
    if (hi >= lo) this.markDirty("edge", "flags", lo, hi + 1);
  }
  onChange(fn) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
  emit(ops, source) {
    this.version++;
    const b = { ops, source, version: this.version };
    for (const fn of [...this.listeners]) fn(b);
  }
  estimateGpuBytes() {
    return this.nodeCapacity * (16 + 16 + 16 + 8) + this.edgeCapacity * (8 + 16 + 4);
  }
  /* ------------------------------------------------------------- row images */
  captureNodes(slots) {
    const k = slots.length, N = this.nodes;
    const r = {
      kind: "n",
      slots: Uint32Array.from(slots),
      ids: new Array(k),
      position: new Float32Array(k * 4),
      color: new Uint32Array(k),
      size: new Float32Array(k),
      flags: new Uint32Array(k),
      mass: new Float32Array(k),
      attrs: /* @__PURE__ */ new Map()
    };
    for (let i = 0; i < k; i++) {
      const s = slots[i];
      const inRange = s < this.nodeHighWater;
      r.ids[i] = inRange && !(N.flags[s] & NodeFlag.DEAD) ? this.nodeIds.idOf(s) : void 0;
      r.position.set(N.position.subarray(s * 4, s * 4 + 4), i * 4);
      r.color[i] = N.color[s];
      r.size[i] = N.size[s];
      r.flags[i] = inRange ? N.flags[s] : NodeFlag.DEAD;
      r.mass[i] = N.mass[s];
    }
    for (const [name, col2] of this.nodeAttrs) {
      const vals = new Array(k);
      for (let i = 0; i < k; i++) vals[i] = col2[slots[i]];
      r.attrs.set(name, vals);
    }
    return r;
  }
  captureEdges(slots) {
    const k = slots.length, E = this.edges;
    const r = {
      kind: "e",
      slots: Uint32Array.from(slots),
      ids: new Array(k),
      src: new Uint32Array(k),
      dst: new Uint32Array(k),
      color: new Uint32Array(k),
      width: new Float32Array(k),
      curvature: new Float32Array(k),
      flags: new Uint32Array(k),
      attrs: /* @__PURE__ */ new Map()
    };
    for (let i = 0; i < k; i++) {
      const s = slots[i];
      const inRange = s < this.edgeHighWater;
      r.ids[i] = inRange && !(E.flags[s] & EdgeFlag.DEAD) ? this.edgeIds.idOf(s) : void 0;
      r.src[i] = E.src[s];
      r.dst[i] = E.dst[s];
      r.color[i] = E.color[s];
      r.width[i] = E.width[s];
      r.curvature[i] = E.curvature[s];
      r.flags[i] = inRange ? E.flags[s] : EdgeFlag.DEAD;
    }
    for (const [name, col2] of this.edgeAttrs) {
      const vals = new Array(k);
      for (let i = 0; i < k; i++) vals[i] = col2[slots[i]];
      r.attrs.set(name, vals);
    }
    return r;
  }
  /** Write a row image back (undo / redo). Returns change ops describing the transition. */
  restoreRows(r, ops) {
    if (r.kind === "n") this.restoreNodes(r, ops);
    else this.restoreEdges(r, ops);
  }
  restoreNodes(r, ops) {
    const N = this.nodes;
    const added = [], removed = [], moved = [];
    let lo = Infinity, hi = -1;
    for (let i = 0; i < r.slots.length; i++) {
      const s = r.slots[i];
      if (s >= this.nodeHighWater) {
        this.growNodes(s + 1);
        this.nodeHighWater = s + 1;
      }
      const wasAlive = !(N.flags[s] & NodeFlag.DEAD) && s < this.nodeHighWater;
      const willAlive = !(r.flags[i] & NodeFlag.DEAD);
      const oldId = wasAlive ? this.nodeIds.idOf(s) : void 0;
      const px = N.position[s * 4], py = N.position[s * 4 + 1], pz = N.position[s * 4 + 2];
      N.position.set(r.position.subarray(i * 4, i * 4 + 4), s * 4);
      N.color[s] = r.color[i];
      N.size[s] = r.size[i];
      N.mass[s] = r.mass[i];
      N.flags[s] = N.flags[s] & ~NODE_PERSIST | r.flags[i] & NODE_PERSIST;
      if (wasAlive && !willAlive) {
        this.nodeIds.clearSlot(s);
        this.freeNodes.push(s);
        this.nodeCount--;
        removed.push(oldId);
      } else if (!wasAlive && willAlive) {
        this.nodeIds.set(r.ids[i], s);
        this.nodeCount++;
        added.push(r.ids[i]);
      } else if (willAlive) {
        if (oldId !== r.ids[i]) this.nodeIds.set(r.ids[i], s);
        if (px !== N.position[s * 4] || py !== N.position[s * 4 + 1] || pz !== N.position[s * 4 + 2]) moved.push(r.ids[i]);
      }
      for (const [name, vals] of r.attrs) this.attrColumn("node", name)[s] = vals[i];
      if (s < lo) lo = s;
      if (s > hi) hi = s;
    }
    if (hi >= lo) for (const c of ["position", "color", "size", "flags"]) this.markDirty("node", c, lo, hi + 1);
    if (removed.length) ops.push({ type: "remove", nodeIds: removed, edgeIds: [] });
    if (added.length) ops.push({ type: "addNodes", ids: added });
    if (moved.length) ops.push({ type: "move", ids: moved });
    if (removed.length || added.length) this.adjacency.nodesChanged();
  }
  restoreEdges(r, ops) {
    const E = this.edges;
    const added = [], removed = [], addedSlots = [];
    let lo = Infinity, hi = -1;
    for (let i = 0; i < r.slots.length; i++) {
      const s = r.slots[i];
      if (s >= this.edgeHighWater) {
        this.growEdges(s + 1);
        this.edgeHighWater = s + 1;
      }
      const wasAlive = !(E.flags[s] & EdgeFlag.DEAD);
      const willAlive = !(r.flags[i] & EdgeFlag.DEAD);
      const oldId = wasAlive ? this.edgeIds.idOf(s) : void 0;
      E.src[s] = r.src[i];
      E.dst[s] = r.dst[i];
      E.color[s] = r.color[i];
      E.width[s] = r.width[i];
      E.curvature[s] = r.curvature[i];
      E.flags[s] = E.flags[s] & ~EDGE_PERSIST | r.flags[i] & EDGE_PERSIST;
      if (wasAlive && !willAlive) {
        this.edgeIds.clearSlot(s);
        this.freeEdges.push(s);
        this.edgeCount--;
        removed.push(oldId);
      } else if (!wasAlive && willAlive) {
        this.edgeIds.set(r.ids[i], s);
        this.edgeCount++;
        added.push(r.ids[i]);
        addedSlots.push(s);
      }
      for (const [name, vals] of r.attrs) this.attrColumn("edge", name)[s] = vals[i];
      if (s < lo) lo = s;
      if (s > hi) hi = s;
    }
    if (hi >= lo) for (const c of ["src", "dst", "color", "width", "curvature", "flags"]) this.markDirty("edge", c, lo, hi + 1);
    if (removed.length) {
      this.adjacency.edgesRemoved(removed.length);
      ops.push({ type: "remove", nodeIds: [], edgeIds: removed });
    }
    if (addedSlots.length) {
      this.adjacency.edgesAdded(addedSlots);
      ops.push({ type: "addEdges", ids: added });
    }
    if (removed.length || added.length) this.dirty.topologyChanged = true;
  }
  attrColumn(target, name) {
    const map = target === "node" ? this.nodeAttrs : this.edgeAttrs;
    let col2 = map.get(name);
    if (!col2) {
      col2 = [];
      map.set(name, col2);
    } else if (!Array.isArray(col2)) {
      col2 = Array.from(col2);
      map.set(name, col2);
    }
    return col2;
  }
  /* ------------------------------------------------------------ commands */
  apply(cmds) {
    const list = Array.isArray(cmds) ? cmds : [cmds];
    const ops = [];
    const rec = { before: [], after: [] };
    this.rec = rec;
    try {
      for (const c of list) {
        const op = this.exec(c);
        if (op) ops.push(op);
      }
    } finally {
      this.rec = null;
    }
    if (!ops.length) return;
    const after = rec.after.map((f) => f());
    this.history.record({ before: rec.before, after, bytes: [...rec.before, ...after].reduce((s, r) => s + rowBytes(r), 0) });
    this.emit(ops, "apply");
  }
  /** Record before-images now and after-images at the end of the batch. */
  touchNodes(slots) {
    if (!this.rec || !slots.length) return;
    const snap = Uint32Array.from(slots);
    this.rec.before.push(this.captureNodes(snap));
    this.rec.after.push(() => this.captureNodes(snap));
  }
  touchEdges(slots) {
    if (!this.rec || !slots.length) return;
    const snap = Uint32Array.from(slots);
    this.rec.before.push(this.captureEdges(snap));
    this.rec.after.push(() => this.captureEdges(snap));
  }
  exec(c) {
    switch (c.type) {
      case "addNodes":
        return this.addNodes(c);
      case "addEdges":
        return this.addEdges(c);
      case "remove":
        return this.remove(c);
      case "setAttrs":
        return this.setAttrs(c);
      case "move":
        return this.move(c);
      case "pin":
        return this.pin(c);
    }
  }
  addNodes(c) {
    const ids = c.ids;
    const slots = [], out = [], unplaced = [], idx = [];
    const seen = /* @__PURE__ */ new Set();
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      if (seen.has(id) || this.nodeIds.has(id)) continue;
      seen.add(id);
      slots.push(this.reserveNodeSlot());
      out.push(id);
      idx.push(i);
    }
    if (!slots.length) return null;
    this.touchNodes(slots);
    const N = this.nodes;
    for (let k = 0; k < slots.length; k++) {
      const s = slots[k], i = idx[k], id = out[k];
      N.flags[s] = NodeFlag.NEW;
      this.nodeIds.set(id, s);
      N.color[s] = c.color ? c.color[i] : this.defaults.nodeColor;
      N.size[s] = c.size ? c.size[i] : this.defaults.nodeSize;
      N.mass[s] = 1;
      if (c.position) {
        N.position[s * 4] = c.position[i * 3];
        N.position[s * 4 + 1] = c.position[i * 3 + 1];
        N.position[s * 4 + 2] = this.dims === 3 ? c.position[i * 3 + 2] : 0;
      } else {
        const j = 1 + Math.random();
        N.position[s * 4] = (Math.random() - 0.5) * j;
        N.position[s * 4 + 1] = (Math.random() - 0.5) * j;
        N.position[s * 4 + 2] = this.dims === 3 ? (Math.random() - 0.5) * j : 0;
        unplaced.push(id);
      }
      N.position[s * 4 + 3] = 0;
      for (const name of this.nodeAttrs.keys()) this.attrColumn("node", name)[s] = void 0;
      for (const [name, vals] of Object.entries(c.attrs ?? {})) this.attrColumn("node", name)[s] = vals[i];
      this.nodeCount++;
    }
    this.markSlots("node", slots, ["position", "color", "size", "flags"]);
    this.adjacency.nodesChanged();
    return { type: "addNodes", ids: out, ...unplaced.length ? { unplaced } : {} };
  }
  /** Pick a slot for a new node without committing it (it is DEAD until written). */
  reserveNodeSlot() {
    const s = this.takeNodeSlot();
    this.nodes.flags[s] = NodeFlag.DEAD;
    return s;
  }
  reserveEdgeSlot() {
    const s = this.takeEdgeSlot();
    this.edges.flags[s] = EdgeFlag.DEAD;
    return s;
  }
  addEdges(c) {
    const n = Math.min(c.source.length, c.target.length);
    const slots = [], out = [], ends = [], idx = [];
    const seenIds = /* @__PURE__ */ new Set();
    for (let i = 0; i < n; i++) {
      const a = this.slotOf(c.source[i]), b = this.slotOf(c.target[i]);
      if (a < 0 || b < 0) continue;
      const given = c.ids?.[i];
      if (given !== void 0 && (seenIds.has(given) || this.edgeIds.has(given))) continue;
      if (given !== void 0) seenIds.add(given);
      const s = this.reserveEdgeSlot();
      slots.push(s);
      ends.push(a, b);
      idx.push(i);
      out.push(given);
    }
    if (!slots.length) return null;
    this.touchEdges(slots);
    const E = this.edges;
    for (let k = 0; k < slots.length; k++) {
      const s = slots[k], i = idx[k];
      let id = out[k];
      if (id === void 0) {
        id = s === this.nextAutoEdgeId && !this.edgeIds.has(s) ? s : this.nextFreeAutoId();
        if (id === s) this.nextAutoEdgeId = Math.max(this.nextAutoEdgeId, s + 1);
        out[k] = id;
      }
      E.src[s] = ends[k * 2];
      E.dst[s] = ends[k * 2 + 1];
      E.color[s] = c.color ? c.color[i] : this.defaults.edgeColor;
      E.width[s] = c.width ? c.width[i] : this.defaults.edgeWidth;
      E.curvature[s] = c.curvature ? c.curvature[i] : 0;
      E.flags[s] = (c.directed ? EdgeFlag.DIRECTED : 0) | EdgeFlag.NEW;
      this.edgeIds.set(id, s);
      for (const name of this.edgeAttrs.keys()) this.attrColumn("edge", name)[s] = void 0;
      this.edgeCount++;
    }
    this.markSlots("edge", slots, ["src", "dst", "color", "width", "curvature", "flags"]);
    this.adjacency.edgesAdded(slots);
    this.dirty.topologyChanged = true;
    return { type: "addEdges", ids: out };
  }
  nextFreeAutoId() {
    let id = Math.max(this.nextAutoEdgeId, this.edgeHighWater);
    while (this.edgeIds.has(id)) id++;
    this.nextAutoEdgeId = id + 1;
    return id;
  }
  remove(c) {
    const nodeSlots = [];
    const nodeSet = /* @__PURE__ */ new Set();
    for (const id of Array.from(c.nodeIds ?? [])) {
      const s = this.slotOf(id);
      if (s >= 0 && !nodeSet.has(s)) {
        nodeSet.add(s);
        nodeSlots.push(s);
      }
    }
    const edgeSet = /* @__PURE__ */ new Set();
    for (const s of nodeSlots) this.adjacency.forEachNeighbor(s, (_n, e) => edgeSet.add(e));
    for (const id of Array.from(c.edgeIds ?? [])) {
      const e = this.edgeSlotOf(id);
      if (e >= 0) edgeSet.add(e);
    }
    const edgeSlots = [...edgeSet];
    if (!nodeSlots.length && !edgeSlots.length) return null;
    this.touchEdges(edgeSlots);
    this.touchNodes(nodeSlots);
    const nodeIds2 = [], edgeIds = [];
    for (const e of edgeSlots) {
      edgeIds.push(this.edgeIds.idOf(e));
      this.edges.flags[e] |= EdgeFlag.DEAD;
      this.edgeIds.clearSlot(e);
      this.freeEdges.push(e);
      this.edgeCount--;
    }
    for (const s of nodeSlots) {
      nodeIds2.push(this.nodeIds.idOf(s));
      this.nodes.flags[s] |= NodeFlag.DEAD;
      this.nodeIds.clearSlot(s);
      this.freeNodes.push(s);
      this.nodeCount--;
    }
    this.markSlots("edge", edgeSlots, ["flags"]);
    this.markSlots("node", nodeSlots, ["flags"]);
    if (edgeSlots.length) this.adjacency.edgesRemoved(edgeSlots.length);
    if (nodeSlots.length) this.adjacency.nodesChanged();
    this.dirty.topologyChanged = true;
    return { type: "remove", nodeIds: nodeIds2, edgeIds };
  }
  setAttrs(c) {
    const node = c.target === "node";
    const slots = [], ids = [], vi = [];
    for (let i = 0; i < c.ids.length; i++) {
      const id = c.ids[i];
      const s = node ? this.slotOf(id) : this.edgeSlotOf(id);
      if (s < 0) continue;
      slots.push(s);
      ids.push(id);
      vi.push(i);
    }
    if (!slots.length) return null;
    const builtin = node ? ["color", "size", "mass"].includes(c.column) : ["color", "width", "curvature"].includes(c.column);
    if (!builtin) this.attrColumn(c.target, c.column);
    if (node) this.touchNodes(slots);
    else this.touchEdges(slots);
    if (builtin) {
      const col2 = (node ? this.nodes : this.edges)[c.column];
      for (let k = 0; k < slots.length; k++) col2[slots[k]] = Number(c.values[vi[k]]);
      this.markSlots(c.target, slots, [c.column]);
    } else {
      const col2 = this.attrColumn(c.target, c.column);
      for (let k = 0; k < slots.length; k++) col2[slots[k]] = c.values[vi[k]];
    }
    return { type: "setAttrs", target: c.target, column: c.column, ids };
  }
  move(c) {
    const slots = [], ids = [], vi = [];
    for (let i = 0; i < c.ids.length; i++) {
      const s = this.slotOf(c.ids[i]);
      if (s < 0) continue;
      slots.push(s);
      ids.push(c.ids[i]);
      vi.push(i);
    }
    if (!slots.length) return null;
    this.touchNodes(slots);
    const P = this.nodes.position;
    for (let k = 0; k < slots.length; k++) {
      const s = slots[k], i = vi[k];
      P[s * 4] = c.positions[i * 3];
      P[s * 4 + 1] = c.positions[i * 3 + 1];
      P[s * 4 + 2] = this.dims === 3 ? c.positions[i * 3 + 2] : 0;
    }
    this.markSlots("node", slots, ["position"]);
    return { type: "move", ids };
  }
  pin(c) {
    const slots = [], ids = [];
    for (let i = 0; i < c.ids.length; i++) {
      const s = this.slotOf(c.ids[i]);
      if (s < 0) continue;
      slots.push(s);
      ids.push(c.ids[i]);
    }
    if (!slots.length) return null;
    this.touchNodes(slots);
    const F = this.nodes.flags;
    for (const s of slots) F[s] = c.pinned ? F[s] | NodeFlag.PINNED : F[s] & ~NodeFlag.PINNED;
    this.markSlots("node", slots, ["flags"]);
    return { type: "pin", ids, pinned: c.pinned };
  }
  markSlots(target, slots, cols) {
    if (!slots.length) return;
    let lo = Infinity, hi = -1;
    for (const s of slots) {
      if (s < lo) lo = s;
      if (s > hi) hi = s;
    }
    for (const c of cols) this.markDirty(target, c, lo, hi + 1);
  }
  /** Apply a recorded step in one direction and emit the resulting change batch. */
  replay(rows, source) {
    const ops = [];
    const list = source === "undo" ? [...rows].reverse() : rows;
    for (const r of list) this.restoreRows(r, ops);
    this.emit(mergeOps(ops), source);
  }
  /* ------------------------------------------------------------ compaction */
  /**
   * Drop dead slots when they exceed `threshold` of capacity in use. Live nodes keep their order;
   * live edges are re-emitted in source order (GPU locality). User ids stay valid; history is cleared
   * because it refers to slots.
   */
  compact(threshold = 0.25) {
    const deadN = this.nodeHighWater - this.nodeCount, deadE = this.edgeHighWater - this.edgeCount;
    if (deadN <= this.nodeHighWater * threshold && deadE <= this.edgeHighWater * threshold) return false;
    const N = this.nodes, E = this.edges;
    const remap = new Int32Array(this.nodeHighWater).fill(NO_SLOT);
    const nn = makeNodeColumns(this.nodeCapacity);
    const nodeIds2 = new IdIndex(this.nodeCapacity, (s) => !(this.nodes.flags[s] & NodeFlag.DEAD), () => this.nodeHighWater);
    const nAttrs = /* @__PURE__ */ new Map();
    for (const k2 of this.nodeAttrs.keys()) nAttrs.set(k2, []);
    let k = 0;
    const pendingIds = [];
    for (let s = 0; s < this.nodeHighWater; s++) {
      if (N.flags[s] & NodeFlag.DEAD) continue;
      remap[s] = k;
      nn.position.set(N.position.subarray(s * 4, s * 4 + 4), k * 4);
      nn.color[k] = N.color[s];
      nn.size[k] = N.size[s];
      nn.flags[k] = N.flags[s];
      nn.mass[k] = N.mass[s];
      pendingIds.push([this.nodeIds.idOf(s), k]);
      for (const [name, col2] of this.nodeAttrs) nAttrs.get(name)[k] = col2[s];
      k++;
    }
    const live = [];
    for (let e = 0; e < this.edgeHighWater; e++) if (!(E.flags[e] & EdgeFlag.DEAD) && remap[E.src[e]] >= 0 && remap[E.dst[e]] >= 0) live.push(e);
    live.sort((a, b) => remap[E.src[a]] - remap[E.src[b]] || a - b);
    const ne = makeEdgeColumns(this.edgeCapacity);
    const eAttrs = /* @__PURE__ */ new Map();
    for (const name of this.edgeAttrs.keys()) eAttrs.set(name, []);
    const pendingEdgeIds = [];
    live.forEach((e, j) => {
      ne.src[j] = remap[E.src[e]];
      ne.dst[j] = remap[E.dst[e]];
      ne.color[j] = E.color[e];
      ne.width[j] = E.width[e];
      ne.curvature[j] = E.curvature[e];
      ne.flags[j] = E.flags[e];
      pendingEdgeIds.push([this.edgeIds.idOf(e), j]);
      for (const [name, col2] of this.edgeAttrs) eAttrs.get(name)[j] = col2[e];
    });
    this.nodes = nn;
    this.edges = ne;
    this.nodeHighWater = this.nodeCount = k;
    this.edgeHighWater = this.edgeCount = live.length;
    this.nodeIds = nodeIds2;
    for (const [id, s] of pendingIds) this.nodeIds.set(id, s);
    this.edgeIds = new IdIndex(this.edgeCapacity, (s) => !(this.edges.flags[s] & EdgeFlag.DEAD), () => this.edgeHighWater);
    for (const [id, s] of pendingEdgeIds) this.edgeIds.set(id, s);
    this.nodeAttrs = nAttrs;
    this.edgeAttrs = eAttrs;
    this.freeNodes = [];
    this.freeEdges = [];
    this.adjacency.invalidate();
    this.history.clear();
    this.dirty.nodesGrown = this.dirty.edgesGrown = this.dirty.topologyChanged = true;
    this.version++;
    return true;
  }
};
var Hist = class {
  constructor(s, maxSteps, maxBytes) {
    this.s = s;
    this.maxSteps = maxSteps;
    this.maxBytes = maxBytes;
  }
  s;
  maxSteps;
  maxBytes;
  undoStack = [];
  redoStack = [];
  bytes = 0;
  depth = 0;
  pending = null;
  subs = /* @__PURE__ */ new Set();
  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }
  record(step) {
    if (this.depth > 0) {
      if (!this.pending) this.pending = { before: [], after: [], bytes: 0 };
      this.pending.before.push(...step.before);
      this.pending.after.push(...step.after);
      this.pending.bytes += step.bytes;
      return;
    }
    this.push(step);
  }
  push(step) {
    this.undoStack.push(step);
    this.bytes += step.bytes;
    for (const r of this.redoStack) this.bytes -= r.bytes;
    this.redoStack = [];
    while (this.undoStack.length > this.maxSteps || this.bytes > this.maxBytes && this.undoStack.length > 1) {
      this.bytes -= this.undoStack.shift().bytes;
    }
    this.notify();
  }
  undo() {
    const st = this.undoStack.pop();
    if (!st) return false;
    this.s.replay(st.before, "undo");
    this.redoStack.push(st);
    this.notify();
    return true;
  }
  redo() {
    const st = this.redoStack.pop();
    if (!st) return false;
    this.s.replay(st.after, "redo");
    this.undoStack.push(st);
    this.notify();
    return true;
  }
  clear() {
    this.undoStack = [];
    this.redoStack = [];
    this.bytes = 0;
    this.notify();
  }
  transaction(fn) {
    this.depth++;
    try {
      return fn();
    } finally {
      if (--this.depth === 0 && this.pending) {
        const p = this.pending;
        this.pending = null;
        this.push(p);
      }
    }
  }
  subscribe(fn) {
    this.subs.add(fn);
    return () => {
      this.subs.delete(fn);
    };
  }
  notify() {
    for (const f of [...this.subs]) f();
  }
};
function makeNodeColumns(n) {
  const flags = new Uint32Array(n).fill(NodeFlag.DEAD);
  return { position: new Float32Array(n * 4), color: new Uint32Array(n), size: new Float32Array(n), flags, mass: new Float32Array(n) };
}
function makeEdgeColumns(n) {
  const flags = new Uint32Array(n).fill(EdgeFlag.DEAD);
  return { src: new Uint32Array(n), dst: new Uint32Array(n), color: new Uint32Array(n), width: new Float32Array(n), curvature: new Float32Array(n), flags };
}
function emptyDirty() {
  return { nodes: {}, edges: {}, nodesGrown: false, edgesGrown: false, topologyChanged: false };
}
function toU32Colors(c) {
  if (!c) return void 0;
  if (c instanceof Uint32Array) return c;
  return new Uint32Array(c.buffer, c.byteOffset, c.byteLength >> 2);
}
function mergeOps(ops) {
  const addN = [], addE = [], remN = [], remE = [], moved = [];
  for (const o of ops) {
    if (o.type === "addNodes") addN.push(...o.ids);
    else if (o.type === "addEdges") addE.push(...o.ids);
    else if (o.type === "remove") {
      remN.push(...o.nodeIds);
      remE.push(...o.edgeIds);
    } else if (o.type === "move") moved.push(...o.ids);
  }
  const out = [];
  if (remN.length || remE.length) out.push({ type: "remove", nodeIds: remN, edgeIds: remE });
  if (addN.length) out.push({ type: "addNodes", ids: addN });
  if (addE.length) out.push({ type: "addEdges", ids: addE });
  if (moved.length) out.push({ type: "move", ids: moved });
  return out;
}
function createGraphStore(init = {}) {
  return new Store(init);
}

// ../core/src/export/svg.ts
var hex = (c) => {
  const r = c & 255, g = c >>> 8 & 255, b = c >>> 16 & 255;
  return `#${(1 << 24 | r << 16 | g << 8 | b).toString(16).slice(1)}`;
};
var esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
function exportSVG(view, opts = {}) {
  const store = view.store, cam = view.camera;
  const m = cam.matrices();
  const P = store.nodes.position, F = store.nodes.flags, S = store.nodes.size, C = store.nodes.color;
  const max = opts.maxElements ?? 1e4;
  const selOnly = opts.selectionOnly ?? view.selectedNodes.size > 0;
  const nodes = [];
  const inSel = /* @__PURE__ */ new Set();
  if (selOnly) for (const s of view.selectedNodes) {
    nodes.push(s);
    inSel.add(s);
  }
  else for (let i = 0; i < store.nodeHighWater; i++) if (!(F[i] & (NodeFlag.DEAD | NodeFlag.HIDDEN))) {
    nodes.push(i);
    inSel.add(i);
  }
  const edges = [];
  for (let e = 0; e < store.edgeHighWater; e++) {
    if (store.edges.flags[e] & (EdgeFlag.DEAD | EdgeFlag.HIDDEN)) continue;
    if (inSel.has(store.edges.src[e]) && inSel.has(store.edges.dst[e])) edges.push(e);
  }
  if (nodes.length + edges.length > max) throw new Error(`SVG export is capped at ${max} elements (${nodes.length + edges.length} requested); select a smaller subgraph.`);
  const proj = /* @__PURE__ */ new Map();
  const wpp = cam.worldPerPixel();
  for (const i of nodes) {
    const p = cam.project([P[i * 4], P[i * 4 + 1], P[i * 4 + 2]], m);
    const r = S[i] * view.settings.sizeScale / wpp / (m.ortho ? 1 : Math.max(p[3], 1e-6) / cam.state.distance);
    proj.set(i, [p[0], p[1], Math.max(r, 0.5)]);
  }
  const bg = view.settings.background.map((v) => Math.round(v * 255));
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${cam.width}" height="${cam.height}" viewBox="0 0 ${cam.width} ${cam.height}">`,
    `<rect width="100%" height="100%" fill="rgb(${bg.join(",")})"/>`,
    `<g stroke-linecap="round" fill="none">`
  ];
  const op = view.settings.edgeOpacity;
  for (const e of edges) {
    const a = proj.get(store.edges.src[e]), b = proj.get(store.edges.dst[e]);
    const c = store.edges.color[e];
    out.push(`<line x1="${a[0].toFixed(1)}" y1="${a[1].toFixed(1)}" x2="${b[0].toFixed(1)}" y2="${b[1].toFixed(1)}" stroke="${hex(c)}" stroke-opacity="${((c >>> 24) / 255 * op).toFixed(3)}" stroke-width="${Math.max(0.5, store.edges.width[e]).toFixed(2)}"/>`);
  }
  out.push('</g><g stroke="rgba(0,0,0,0.45)" stroke-width="1">');
  const order = [...nodes].sort((x, y) => m.ortho ? 0 : cam.project([P[y * 4], P[y * 4 + 1], P[y * 4 + 2]], m)[3] - cam.project([P[x * 4], P[x * 4 + 1], P[x * 4 + 2]], m)[3]);
  for (const i of order) {
    const [x, y, r] = proj.get(i);
    out.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(2)}" fill="${hex(C[i])}"/>`);
  }
  out.push("</g>");
  if (opts.labels !== false) {
    const lab = store.attr("node", "label");
    out.push('<g font-family="system-ui, sans-serif" font-size="11" fill="#e8ebf2" text-anchor="middle">');
    for (const i of nodes.slice(0, 2e3)) {
      const t = lab?.[i] ?? store.idOf(i);
      if (t === void 0 || t === null || t === "") continue;
      const [x, y, r] = proj.get(i);
      out.push(`<text x="${x.toFixed(1)}" y="${(y - r - 4).toFixed(1)}">${esc(String(t))}</text>`);
    }
    out.push("</g>");
  }
  out.push("</svg>");
  return out.join("\n");
}

// ../core/src/api.ts
var f32 = (a) => a === void 0 ? void 0 : a instanceof Float32Array ? a : Float32Array.from(a);
var u32 = (a) => a === void 0 ? void 0 : a instanceof Uint32Array ? a : Uint32Array.from(a, (x) => x >>> 0);
function createGraphApi(view) {
  let v = view ?? null;
  const need = () => {
    if (!v) throw new Error("topo-graph: api is not bound to a mounted graph yet");
    return v;
  };
  const api = {
    get store() {
      return v?.store ?? null;
    },
    get view() {
      return v;
    },
    _bind(x) {
      v = x;
    },
    addNodes(a) {
      need().store.apply({ type: "addNodes", ids: a.ids, position: f32(a.position), color: u32(a.color), size: f32(a.size), attrs: a.attrs });
    },
    addEdges(a) {
      need().store.apply({ type: "addEdges", source: a.source, target: a.target, ids: a.ids, color: u32(a.color), width: f32(a.width), directed: a.directed });
    },
    remove(a) {
      need().store.apply({ type: "remove", nodeIds: a.nodeIds, edgeIds: a.edgeIds });
    },
    connect(src, dst) {
      need().store.apply({ type: "addEdges", source: [src], target: [dst] });
    },
    setAttrs(column, ids, values, target = "node") {
      need().store.apply({ type: "setAttrs", target, column, ids, values });
    },
    move(ids, positions) {
      need().store.apply({ type: "move", ids, positions: f32(positions) });
    },
    pin(ids, pinned = true) {
      need().store.apply({ type: "pin", ids, pinned });
    },
    relayout(opts = { scope: "all" }) {
      const view2 = need();
      if (!view2.layout) return;
      if (opts.scope === "all") view2.layout.relayout("all");
      else view2.layout.relayout(opts.scope.map((id) => view2.store.slotOf(id)).filter((s) => s >= 0));
    },
    undo: () => need().store.history.undo(),
    redo: () => need().store.history.redo(),
    transaction: (fn) => need().store.history.transaction(fn),
    setFilter(filter) {
      const view2 = need();
      const s = view2.store;
      const n = s.nodeHighWater;
      if (filter === null) {
        s.clearNodeFlag(NodeFlag.HIDDEN);
      } else if (typeof filter === "function") {
        const hide = [], show = [];
        for (let i = 0; i < n; i++) {
          if (s.nodes.flags[i] & NodeFlag.DEAD) continue;
          (filter(s.idOf(i), i) ? show : hide).push(i);
        }
        s.setNodeFlag(show, NodeFlag.HIDDEN, false);
        s.setNodeFlag(hide, NodeFlag.HIDDEN, true);
      } else {
        const slots = filter.ids.map((id) => s.slotOf(id)).filter((x) => x >= 0);
        s.setNodeFlag(slots, NodeFlag.HIDDEN, !filter.visible);
      }
      view2.invalidate();
    },
    select: (n, e = [], mode = "replace") => need().selectIds(n, e, mode),
    selection: () => need().selection(),
    focus(id) {
      need().fit([id]);
    },
    setMode: (m) => need().setMode(m),
    camera: {
      fit(ids, duration) {
        const view2 = need();
        if (ids && ids.length) view2.fit(ids, duration);
        else view2.fitAll(duration);
      },
      get: () => v?.camera.serialize() ?? null,
      set: (s, duration = 0) => need().camera.animateTo(s, duration)
    },
    screenshot: (o) => need().screenshot(o?.scale ?? 1),
    exportSVG: (o) => exportSVG(need(), o)
  };
  return api;
}

// ../core/src/camera/camera.ts
var easeInOut = (t) => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
var Camera = class {
  state = { mode: "3d", target: [0, 0, 0], distance: 100, yaw: 0.6, pitch: 0.35, zoom: 1, fov: Math.PI / 4 };
  width = 1;
  height = 1;
  controller = "orbit";
  /** inertia velocities */
  vYaw = 0;
  vPitch = 0;
  vPan = [0, 0];
  tween = null;
  listeners = /* @__PURE__ */ new Set();
  damping = 0.88;
  setViewport(w, h) {
    this.width = Math.max(1, w);
    this.height = Math.max(1, h);
  }
  get mode() {
    return this.state.mode;
  }
  setMode(mode) {
    if (mode === this.state.mode) return;
    const s = { ...this.state, mode };
    const worldPerPx3d = 2 * this.state.distance * Math.tan(this.state.fov / 2) / this.height;
    if (mode === "2d") s.zoom = 1 / worldPerPx3d;
    else s.distance = 1 / this.state.zoom * this.height / (2 * Math.tan(this.state.fov / 2));
    this.state = s;
    this.emit();
  }
  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit() {
    for (const l of this.listeners) l();
  }
  serialize() {
    return { ...this.state, target: [...this.state.target] };
  }
  restore(s) {
    this.state = { ...this.state, ...s };
    this.emit();
  }
  /* ---------------------------------------------------------- interaction */
  rotate(dxPx, dyPx) {
    if (this.state.mode === "2d") return this.pan(dxPx, dyPx);
    this.vYaw = -dxPx * 5e-3;
    this.vPitch = dyPx * 5e-3;
    this.applyRotate(this.vYaw, this.vPitch);
  }
  applyRotate(dy, dp) {
    this.state.yaw += dy;
    const lim = this.controller === "trackball" ? Math.PI : Math.PI / 2 - 0.01;
    this.state.pitch = Math.max(-lim, Math.min(lim, this.state.pitch + dp));
    this.emit();
  }
  pan(dxPx, dyPx) {
    const wpp = this.worldPerPixel();
    this.vPan = [dxPx * wpp, dyPx * wpp];
    this.applyPan(this.vPan[0], this.vPan[1]);
  }
  applyPan(dx, dy) {
    if (this.state.mode === "2d") {
      this.state.target[0] -= dx;
      this.state.target[1] += dy;
    } else {
      const { right, up } = this.basis();
      this.state.target = vec3.add(this.state.target, vec3.add(vec3.scale(right, -dx), vec3.scale(up, dy)));
    }
    this.emit();
  }
  /** Zoom toward a screen point (px from top-left). factor > 1 zooms in. */
  zoomAt(factor, sx, sy) {
    this.tween = null;
    if (this.state.mode === "2d") {
      const before = sx !== void 0 ? this.screenToWorld2D(sx, sy) : null;
      this.state.zoom = Math.max(1e-6, Math.min(1e6, this.state.zoom * factor));
      if (before) {
        const after = this.screenToWorld2D(sx, sy);
        this.state.target[0] += before[0] - after[0];
        this.state.target[1] += before[1] - after[1];
      }
    } else {
      const old = this.state.distance;
      this.state.distance = Math.max(1e-3, old / factor);
      if (sx !== void 0) {
        const p = this.screenToWorldOnFocalPlane(sx, sy);
        const k = 1 - 1 / factor;
        this.state.target = vec3.lerp(this.state.target, p, k);
      }
    }
    this.emit();
  }
  /** Called every frame. Returns true while the camera is moving. */
  update(now2) {
    let moving = false;
    if (this.tween) {
      const { from, to, t0, dur } = this.tween;
      const t = Math.min(1, (now2 - t0) / dur);
      const e = easeInOut(t);
      this.state = {
        ...to,
        target: vec3.lerp(from.target, to.target, e),
        distance: from.distance * Math.pow(to.distance / from.distance, e),
        zoom: from.zoom * Math.pow(to.zoom / from.zoom, e),
        yaw: from.yaw + (to.yaw - from.yaw) * e,
        pitch: from.pitch + (to.pitch - from.pitch) * e
      };
      if (t >= 1) this.tween = null;
      moving = true;
      this.emit();
    }
    if (this.dragging) return true;
    if (Math.abs(this.vYaw) + Math.abs(this.vPitch) > 1e-5) {
      this.vYaw *= this.damping;
      this.vPitch *= this.damping;
      this.applyRotate(this.vYaw, this.vPitch);
      moving = true;
    }
    if (Math.abs(this.vPan[0]) + Math.abs(this.vPan[1]) > 1e-6 * this.worldPerPixel()) {
      this.vPan = [this.vPan[0] * this.damping, this.vPan[1] * this.damping];
      this.applyPan(this.vPan[0], this.vPan[1]);
      moving = true;
    }
    return moving;
  }
  dragging = false;
  stopInertia() {
    this.vYaw = this.vPitch = 0;
    this.vPan = [0, 0];
  }
  /** Fit an axis-aligned box (or sphere). */
  fit(min, max, opts = {}) {
    const center = vec3.scale(vec3.add(min, max), 0.5);
    const pad = opts.padding ?? 1.15;
    const to = { ...this.state, target: center };
    if (this.state.mode === "2d") {
      const w = Math.max(max[0] - min[0], 1e-6), h = Math.max(max[1] - min[1], 1e-6);
      to.zoom = Math.min(this.width / (w * pad), this.height / (h * pad));
    } else {
      const radius = Math.max(vec3.len(vec3.sub(max, min)) / 2, 1e-3);
      const aspect = this.width / this.height;
      const fov = Math.min(this.state.fov, 2 * Math.atan(Math.tan(this.state.fov / 2) * aspect));
      to.distance = radius * pad / Math.sin(fov / 2);
    }
    this.animateTo(to, opts.duration ?? 600);
  }
  animateTo(to, duration = 600) {
    const target = { ...this.state, ...to };
    if (duration <= 0) {
      this.state = target;
      this.emit();
      return;
    }
    this.tween = { from: this.serialize(), to: target, t0: performance.now(), dur: duration };
  }
  /* --------------------------------------------------------------- matrices */
  basis() {
    const { yaw, pitch } = this.state;
    const fwd = [-Math.cos(pitch) * Math.sin(yaw), -Math.sin(pitch), -Math.cos(pitch) * Math.cos(yaw)];
    const worldUp = Math.cos(pitch) >= 0 ? [0, 1, 0] : [0, -1, 0];
    const right = vec3.norm(vec3.cross(fwd, worldUp));
    const up = vec3.cross(right, fwd);
    return { fwd, right, up };
  }
  eye() {
    if (this.state.mode === "2d") return [this.state.target[0], this.state.target[1], 1e3];
    const { fwd } = this.basis();
    return vec3.sub(this.state.target, vec3.scale(fwd, this.state.distance));
  }
  worldPerPixel() {
    if (this.state.mode === "2d") return 1 / this.state.zoom;
    return 2 * this.state.distance * Math.tan(this.state.fov / 2) / this.height;
  }
  matrices(sceneRadius = 1e4) {
    const view = mat4.create(), proj = mat4.create();
    const eye = this.eye();
    let near, far;
    if (this.state.mode === "2d") {
      const hw = this.width / 2 / this.state.zoom, hh = this.height / 2 / this.state.zoom;
      mat4.lookAt(view, eye, [eye[0], eye[1], 0], [0, 1, 0]);
      near = 1;
      far = 2e3 + sceneRadius * 2;
      mat4.ortho(proj, -hw, hw, -hh, hh, near, far);
    } else {
      const { up } = this.basis();
      mat4.lookAt(view, eye, this.state.target, up);
      near = Math.max(this.state.distance * 1e-3, 1e-3);
      far = this.state.distance + sceneRadius * 2 + 10;
      mat4.perspective(proj, this.state.fov, this.width / this.height, near, far);
    }
    const viewProj = mat4.multiply(mat4.create(), proj, view);
    const invViewProj = mat4.invert(mat4.create(), viewProj) ?? mat4.create();
    return { view, proj, viewProj, invViewProj, eye, ortho: this.state.mode === "2d", near, far };
  }
  screenToWorld2D(sx, sy) {
    const z = this.state.zoom;
    return [this.state.target[0] + (sx - this.width / 2) / z, this.state.target[1] - (sy - this.height / 2) / z, 0];
  }
  /** Point under the cursor on the camera-facing plane through `through` (default: orbit target). */
  screenToWorldOnFocalPlane(sx, sy, through) {
    if (this.state.mode === "2d") return this.screenToWorld2D(sx, sy);
    const p0 = through ?? this.state.target;
    const { fwd } = this.basis();
    const m = this.matrices();
    const nx = sx / this.width * 2 - 1, ny = 1 - sy / this.height * 2;
    const a = mat4.transformPoint(m.invViewProj, [nx, ny, 0]);
    const b = mat4.transformPoint(m.invViewProj, [nx, ny, 1]);
    const A = [a[0] / a[3], a[1] / a[3], a[2] / a[3]];
    const B = [b[0] / b[3], b[1] / b[3], b[2] / b[3]];
    const d = vec3.sub(B, A);
    const denom = vec3.dot(d, fwd);
    if (Math.abs(denom) < 1e-12) return p0;
    const t = vec3.dot(vec3.sub(p0, A), fwd) / denom;
    return vec3.add(A, vec3.scale(d, t));
  }
  /** Project a world point to screen px. Returns [x, y, depth01, w]. */
  project(p, m = this.matrices()) {
    const c = mat4.transformPoint(m.viewProj, p);
    return [(c[0] / c[3] * 0.5 + 0.5) * this.width, (0.5 - c[1] / c[3] * 0.5) * this.height, c[2] / c[3], c[3]];
  }
};

// ../core/src/util/emitter.ts
var Emitter = class {
  map = /* @__PURE__ */ new Map();
  on(type, fn) {
    let s = this.map.get(type);
    if (!s) this.map.set(type, s = /* @__PURE__ */ new Set());
    s.add(fn);
    return () => s.delete(fn);
  }
  emit(type, e) {
    const s = this.map.get(type);
    if (s) for (const fn of [...s]) fn(e);
  }
  clear() {
    this.map.clear();
  }
};

// ../core/src/edit/controller.ts
var DRAG_THRESHOLD = 4;
var autoId = 0;
var EditController = class {
  constructor(view) {
    this.view = view;
  }
  view;
  opts = {
    enabled: true,
    addNodeOn: "dblclick-empty",
    connectOn: "drag-from-node",
    connectModifier: "alt",
    connectToNew: true,
    deleteKeys: ["Backspace", "Delete"],
    keepPinOnRelease: false
  };
  state = { kind: "idle" };
  el = null;
  armedKeys = false;
  off = [];
  pointers = /* @__PURE__ */ new Map();
  pinchDist = 0;
  get active() {
    return this.state.kind !== "idle";
  }
  get dragging() {
    return this.state.kind === "drag";
  }
  setOptions(o) {
    this.opts = { ...this.opts, ...o };
  }
  attach(el) {
    this.el = el;
    if (!el.hasAttribute("tabindex")) el.tabIndex = 0;
    el.style.touchAction = "none";
    el.style.outline = "none";
    const on = (t, fn, opts) => {
      el.addEventListener(t, fn, opts);
      this.off.push(() => el.removeEventListener(t, fn, opts));
    };
    on("pointerdown", (e) => this.down(e));
    on("pointermove", (e) => this.move(e));
    on("pointerup", (e) => this.up(e));
    on("pointercancel", (e) => this.cancel(e));
    on("pointerleave", () => this.state.kind === "idle" && this.view.pointerLeft());
    on("dblclick", (e) => this.dblclick(e));
    on("contextmenu", (e) => this.contextmenu(e));
    on("wheel", (e) => this.wheel(e), { passive: false });
    on("keydown", (e) => this.key(e));
    on("blur", () => this.armedKeys = false);
  }
  detach() {
    for (const f of this.off) f();
    this.off = [];
    this.el = null;
  }
  xy(e) {
    const r = this.el.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }
  modifierHeld(e) {
    switch (this.opts.connectModifier) {
      case "alt":
        return e.altKey;
      case "shift":
        return e.shiftKey;
      case "meta":
        return e.metaKey;
      case "ctrl":
        return e.ctrlKey;
      default:
        return true;
    }
  }
  /* ------------------------------------------------------------- pointer */
  down(e) {
    this.el.focus({ preventScroll: true });
    this.armedKeys = true;
    this.el.setPointerCapture(e.pointerId);
    const [x, y] = this.xy(e);
    this.pointers.set(e.pointerId, { x, y });
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      this.state = { kind: "idle" };
      return;
    }
    this.view.camera.stopInertia();
    const hitP = this.view.pickAt(x, y, e.pointerType === "touch");
    const st = { kind: "pressing", x, y, hit: null, hitP, button: e.button, e };
    hitP.then((h) => {
      if (this.state === st) st.hit = h;
    });
    this.state = st;
  }
  async move(e) {
    const [x, y] = this.xy(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x, y });
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (this.pinchDist > 0) this.view.camera.zoomAt(d / this.pinchDist, (a.x + b.x) / 2, (a.y + b.y) / 2);
      this.pinchDist = d;
      return;
    }
    const s = this.state;
    switch (s.kind) {
      case "idle":
        this.view.pointerMoved(x, y, e.pointerType === "touch");
        return;
      case "pressing": {
        if (Math.hypot(x - s.x, y - s.y) < DRAG_THRESHOLD) return;
        const hit = s.hit ?? await s.hitP;
        if (this.state !== s) return;
        this.begin(s, hit, x, y);
        return;
      }
      case "orbit":
        this.view.camera.dragging = true;
        this.view.camera.rotate(x - s.lx, y - s.ly);
        s.lx = x;
        s.ly = y;
        return;
      case "pan":
        this.view.camera.dragging = true;
        this.view.camera.pan(x - s.lx, y - s.ly);
        s.lx = x;
        s.ly = y;
        return;
      case "drag":
        this.dragTo(s, x, y);
        return;
      case "connect": {
        s.x = x;
        s.y = y;
        this.view.pointerMoved(x, y);
        const h = this.view.hovered;
        const prevSnap = s.snap;
        s.snap = -1;
        if (h.kind === "node" && h.slot !== s.src) {
          const ok = this.opts.isValidConnection?.(this.view.store.idOf(s.src), this.view.store.idOf(h.slot)) ?? true;
          if (ok) s.snap = h.slot;
        }
        if (prevSnap !== s.snap) {
          if (prevSnap >= 0) this.view.store.setNodeFlag([prevSnap], NodeFlag.SNAP_TARGET, false);
          if (s.snap >= 0) this.view.store.setNodeFlag([s.snap], NodeFlag.SNAP_TARGET, true);
        }
        this.view.invalidate();
        return;
      }
      case "lasso":
        s.pts.push([x, y]);
        this.view.invalidate();
        return;
    }
  }
  begin(s, hit, x, y) {
    const e = s.e;
    const editing = this.opts.enabled;
    if (e.shiftKey && s.button === 0 && !(this.opts.connectModifier === "shift" && hit.kind === "node")) {
      this.state = { kind: "lasso", pts: [[s.x, s.y], [x, y]], add: e.metaKey || e.ctrlKey };
      return;
    }
    if (hit.kind === "node" && editing && this.opts.connectOn === "drag-from-node" && this.modifierHeld(e)) {
      this.state = { kind: "connect", src: hit.slot, x, y, snap: -1 };
      this.view.store.setNodeFlag([hit.slot], NodeFlag.DRAGGING, true);
      return;
    }
    if (hit.kind === "node" && editing && s.button === 0) {
      this.startDrag(hit.slot, s.x, s.y);
      this.dragTo(this.state, x, y);
      return;
    }
    const pan = s.button === 2 || s.button === 1 || e.ctrlKey || e.metaKey || this.view.camera.mode === "2d";
    this.state = { kind: pan ? "pan" : "orbit", lx: s.x, ly: s.y };
    this.move(e);
  }
  startDrag(slot, x, y) {
    const v = this.view, store = v.store;
    const slots = v.selectedNodes.has(slot) && v.selectedNodes.size <= 5e4 ? [...v.selectedNodes] : [slot];
    const P = store.nodes.position;
    const orig = new Float32Array(slots.length * 3);
    slots.forEach((s, i) => orig.set(P.subarray(s * 4, s * 4 + 3), i * 3));
    const plane = [P[slot * 4], P[slot * 4 + 1], P[slot * 4 + 2]];
    const grab = v.camera.screenToWorldOnFocalPlane(x, y, plane);
    const offsets = slots.map((s) => [P[s * 4] - grab[0], P[s * 4 + 1] - grab[1], P[s * 4 + 2] - grab[2]]);
    store.setNodeFlag(slots, NodeFlag.DRAGGING, true);
    this.state = { kind: "drag", slots, orig, plane, offsets, lx: x, ly: y };
    v.layout?.heat(slots, 0, 0);
  }
  dragTo(s, x, y) {
    const v = this.view, store = v.store;
    const p = v.camera.screenToWorldOnFocalPlane(x, y, s.plane);
    const P = store.nodes.position;
    const is2d = v.camera.mode === "2d";
    let lo = Infinity, hi = -1;
    s.slots.forEach((slot, i) => {
      const o = s.offsets[i];
      P[slot * 4] = p[0] + o[0];
      P[slot * 4 + 1] = p[1] + o[1];
      P[slot * 4 + 2] = is2d ? P[slot * 4 + 2] : p[2] + o[2];
      lo = Math.min(lo, slot);
      hi = Math.max(hi, slot);
    });
    store.markDirty("node", "position", lo, hi + 1);
    s.lx = x;
    s.ly = y;
    if (v.layout && s.slots.length <= 1e3) {
      const nb = [];
      for (const slot of s.slots) store.adjacency.forEachNeighbor(slot, (n) => nb.push(n));
      if (nb.length) v.layout.heat(nb, 0.6, 1);
    }
    v.invalidate();
  }
  up(e) {
    this.pointers.delete(e.pointerId);
    this.el?.releasePointerCapture?.(e.pointerId);
    this.view.camera.dragging = false;
    const s = this.state;
    this.state = { kind: "idle" };
    const [x, y] = this.xy(e);
    switch (s.kind) {
      case "pressing":
        (s.hit ? Promise.resolve(s.hit) : s.hitP).then((hit) => this.click(hit, e));
        return;
      case "drag":
        this.commitDrag(s);
        return;
      case "connect":
        this.commitConnect(s, x, y);
        return;
      case "lasso":
        if (s.pts.length > 2) this.view.lassoSelect(s.pts, s.add || e.metaKey || e.ctrlKey ? "add" : "replace");
        this.view.invalidate();
        return;
    }
  }
  cancel(e) {
    this.pointers.delete(e.pointerId);
    const s = this.state;
    if (s.kind === "drag") this.restoreDrag(s);
    if (s.kind === "connect") this.clearConnect(s);
    this.state = { kind: "idle" };
    this.view.camera.dragging = false;
  }
  click(hit, e) {
    const v = this.view;
    const ev = { ...hit, originalEvent: { button: e.button, shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey } };
    if (e.button === 2) return;
    const multi = e.shiftKey || e.metaKey || e.ctrlKey;
    if (hit.kind === "node") {
      v.select([hit.slot], [], multi ? "toggle" : "replace");
      v.events.emit("nodeClick", ev);
    } else if (hit.kind === "edge") {
      v.select([], [hit.slot], multi ? "toggle" : "replace");
      v.events.emit("edgeClick", ev);
    } else {
      if (!multi) v.select([], [], "replace");
      v.events.emit("backgroundClick", ev);
      if (this.opts.enabled && this.opts.addNodeOn === "click-empty") this.addNodeAt(hit.screen[0], hit.screen[1]);
    }
  }
  commitDrag(s) {
    const store = this.view.store;
    const P = store.nodes.position;
    const positions = new Float32Array(s.slots.length * 3);
    s.slots.forEach((slot, i) => positions.set(P.subarray(slot * 4, slot * 4 + 3), i * 3));
    s.slots.forEach((slot, i) => P.set(s.orig.subarray(i * 3, i * 3 + 3), slot * 4));
    store.setNodeFlag(s.slots, NodeFlag.DRAGGING, false);
    const ids = s.slots.map((x) => store.idOf(x));
    const moved = positions.some((v, i) => v !== s.orig[i]);
    if (!moved) return;
    store.history.transaction(() => {
      store.apply({ type: "move", ids, positions });
      if (this.opts.keepPinOnRelease) store.apply({ type: "pin", ids, pinned: true });
    });
    this.view.layout?.heat(s.slots, 1, 2);
  }
  restoreDrag(s) {
    const store = this.view.store;
    let lo = Infinity, hi = -1;
    s.slots.forEach((slot, i) => {
      store.nodes.position.set(s.orig.subarray(i * 3, i * 3 + 3), slot * 4);
      lo = Math.min(lo, slot);
      hi = Math.max(hi, slot);
    });
    store.markDirty("node", "position", lo, hi + 1);
    store.setNodeFlag(s.slots, NodeFlag.DRAGGING, false);
  }
  clearConnect(s) {
    const store = this.view.store;
    store.setNodeFlag([s.src], NodeFlag.DRAGGING, false);
    if (s.snap >= 0) store.setNodeFlag([s.snap], NodeFlag.SNAP_TARGET, false);
    this.view.invalidate();
  }
  commitConnect(s, x, y) {
    this.clearConnect(s);
    const store = this.view.store;
    const srcId = store.idOf(s.src);
    if (s.snap >= 0) {
      store.apply({ type: "addEdges", source: [srcId], target: [store.idOf(s.snap)] });
      return;
    }
    if (!this.opts.connectToNew) return;
    const P = store.nodes.position;
    const at = this.view.camera.screenToWorldOnFocalPlane(x, y, [P[s.src * 4], P[s.src * 4 + 1], P[s.src * 4 + 2]]);
    const node = this.makeNode(at);
    if (this.opts.isValidConnection && !this.opts.isValidConnection(srcId, node.id)) return;
    store.history.transaction(() => {
      store.apply([
        { type: "addNodes", ids: [node.id], position: new Float32Array(node.position), color: new Uint32Array([node.color]), size: new Float32Array([node.size]) },
        { type: "addEdges", source: [srcId], target: [node.id] }
      ]);
    });
  }
  /* ----------------------------------------------------------- add / dbl */
  makeNode(at) {
    const c = this.opts.createNode?.(at);
    const store = this.view.store;
    const id = c?.id ?? `n${Date.now().toString(36)}${(autoId++).toString(36)}`;
    let size = 1;
    if (store.nodeHighWater) {
      const S = store.nodes.size;
      const step = Math.max(1, Math.floor(store.nodeHighWater / 64));
      const arr = [];
      for (let i = 0; i < store.nodeHighWater; i += step) if (!(store.nodes.flags[i] & NodeFlag.DEAD)) arr.push(S[i]);
      arr.sort((a, b) => a - b);
      size = arr[arr.length >> 1] ?? 1;
    }
    return {
      id,
      position: c?.position ?? at,
      color: c?.color ?? PALETTE[autoId * 7 % PALETTE.length],
      size: c?.size ?? size
    };
  }
  addNodeAt(x, y) {
    const v = this.view;
    const at = v.camera.screenToWorldOnFocalPlane(x, y);
    if (v.camera.mode === "2d") at[2] = 0;
    const n = this.makeNode(at);
    v.store.apply({ type: "addNodes", ids: [n.id], position: new Float32Array(n.position), color: new Uint32Array([n.color]), size: new Float32Array([n.size]) });
    return n.id;
  }
  async dblclick(e) {
    const [x, y] = this.xy(e);
    const hit = await this.view.pickAt(x, y);
    if (hit.kind === "node") {
      this.view.events.emit("nodeDoubleClick", hit);
      return;
    }
    if (hit.kind === "none" && this.opts.enabled && this.opts.addNodeOn === "dblclick-empty") this.addNodeAt(x, y);
  }
  async contextmenu(e) {
    e.preventDefault();
    const [x, y] = this.xy(e);
    const hit = await this.view.pickAt(x, y);
    const ev = { ...hit, originalEvent: { button: 2, shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey } };
    this.view.events.emit(hit.kind === "node" ? "nodeContextMenu" : hit.kind === "edge" ? "edgeContextMenu" : "backgroundContextMenu", ev);
  }
  wheel(e) {
    e.preventDefault();
    const [x, y] = this.xy(e);
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    this.view.camera.zoomAt(Math.exp(-dy * 15e-4), x, y);
  }
  /* ------------------------------------------------------------ keyboard */
  key(e) {
    if (!this.armedKeys) return;
    const v = this.view;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) v.store.history.redo();
      else v.store.history.undo();
      return;
    }
    if (mod && e.key.toLowerCase() === "y") {
      e.preventDefault();
      v.store.history.redo();
      return;
    }
    if (mod && e.key.toLowerCase() === "a") {
      e.preventDefault();
      const all = [];
      for (let i = 0; i < v.store.nodeHighWater; i++) if (!(v.store.nodes.flags[i] & NodeFlag.DEAD)) all.push(i);
      v.select(all);
      return;
    }
    if (e.key === "Escape") {
      const s = this.state;
      if (s.kind === "drag") this.restoreDrag(s);
      if (s.kind === "connect") this.clearConnect(s);
      this.state = { kind: "idle" };
      v.select([], []);
      return;
    }
    if (e.key === "f" || e.key === "F") {
      const sel = v.selection().nodes;
      if (sel.length) v.fit(sel);
      else v.fitAll();
      return;
    }
    if (this.opts.enabled && this.opts.deleteKeys.includes(e.key)) {
      e.preventDefault();
      this.deleteSelection();
    }
  }
  async deleteSelection() {
    const v = this.view;
    const sel = v.selection();
    if (!sel.nodes.length && !sel.edges.length) return;
    if (this.opts.onBeforeDelete) {
      const ok = await this.opts.onBeforeDelete(sel);
      if (!ok) return;
    }
    const nb = [];
    for (const s of v.selectedNodes) v.store.adjacency.forEachNeighbor(s, (n) => nb.push(n));
    v.select([], []);
    v.store.apply({ type: "remove", nodeIds: sel.nodes, edgeIds: sel.edges });
    if (nb.length) v.layout?.heat(nb.filter((s) => !(v.store.nodes.flags[s] & NodeFlag.DEAD)), 0.5, 1);
  }
  /* ------------------------------------------------------------- overlay */
  drawOverlay() {
    const ctx = this.view.overlay?.ctx;
    if (!ctx) return;
    const s = this.state;
    const accent = this.view.settings.accent.map((c) => Math.round(c * 255)).join(",");
    if (s.kind === "lasso") {
      ctx.save();
      ctx.beginPath();
      s.pts.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
      ctx.closePath();
      ctx.fillStyle = `rgba(${accent},0.08)`;
      ctx.fill();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = `rgba(${accent},0.9)`;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    } else if (s.kind === "connect") {
      const P = this.view.store.nodes.position;
      const cam = this.view.camera;
      const m = cam.matrices();
      const a = cam.project([P[s.src * 4], P[s.src * 4 + 1], P[s.src * 4 + 2]], m);
      let bx = s.x, by = s.y;
      if (s.snap >= 0) {
        const b = cam.project([P[s.snap * 4], P[s.snap * 4 + 1], P[s.snap * 4 + 2]], m);
        bx = b[0];
        by = b[1];
      }
      ctx.save();
      ctx.setLineDash([7, 5]);
      ctx.lineCap = "round";
      ctx.strokeStyle = `rgba(${accent},0.95)`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = `rgba(${accent},${s.snap >= 0 ? 1 : 0.6})`;
      ctx.beginPath();
      ctx.arc(bx, by, s.snap >= 0 ? 5 : 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
};

// ../core/src/quality/governor.ts
var QualityGovernor = class {
  enabled = true;
  targetMs = 16.7;
  /** 0 = full quality, higher = more degraded */
  level = 0;
  maxLevel = 5;
  ema = 0;
  integral = 0;
  lastChange = 0;
  samples = 0;
  layoutBudgetMs = 6;
  sample(frameMs, dtMs) {
    if (!(frameMs > 0) || frameMs > 1e3) return;
    const m = Math.max(frameMs, Math.min(dtMs, 100));
    this.ema = this.samples++ === 0 ? m : this.ema * 0.9 + m * 0.1;
    this.layoutBudgetMs = 6;
    if (!this.enabled) return;
    const err = this.ema - this.targetMs;
    this.integral = Math.max(-200, Math.min(200, this.integral * 0.98 + err));
    const t = performance.now();
    if (t - this.lastChange < 500) return;
    if (err > 3 && this.integral > 40 && this.level < this.maxLevel) {
      this.level++;
      this.lastChange = t;
      this.integral = 0;
    } else if (err < -6 && this.integral < -80 && this.level > 0) {
      this.level--;
      this.lastChange = t;
      this.integral = 0;
    }
  }
  get frameMs() {
    return this.ema;
  }
  apply(s) {
    if (!this.enabled || this.level === 0) return s;
    const r = { ...s };
    if (this.level >= 1) r.ao = false;
    if (this.level >= 2) r.bloom = 0;
    if (this.level >= 3) r.outline = false;
    if (this.level >= 4) r.fog = false;
    if (this.level >= 5) r.renderScale = Math.min(r.renderScale, 0.75);
    return r;
  }
  /** labels budget multiplier */
  get labelScale() {
    return this.level >= 4 ? 0.5 : 1;
  }
};

// ../core/src/labels/collision.ts
var CollisionGrid = class {
  constructor(width, height, cell = 64) {
    this.width = width;
    this.height = height;
    this.cell = cell;
    this.cols = Math.max(1, Math.ceil(width / cell));
    this.rows = Math.max(1, Math.ceil(height / cell));
    this.cells = Array.from({ length: this.cols * this.rows }, () => []);
  }
  width;
  height;
  cell;
  cols;
  rows;
  cells;
  boxes = [];
  /** Returns false (and does not insert) if the box overlaps an existing one. */
  insert(x, y, w, h) {
    const c0 = Math.max(0, Math.floor(x / this.cell)), c1 = Math.min(this.cols - 1, Math.floor((x + w) / this.cell));
    const r0 = Math.max(0, Math.floor(y / this.cell)), r1 = Math.min(this.rows - 1, Math.floor((y + h) / this.cell));
    if (c0 > c1 || r0 > r1) return false;
    const B = this.boxes;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        for (const b of this.cells[r * this.cols + c]) {
          if (x < B[b + 2] && x + w > B[b] && y < B[b + 3] && y + h > B[b + 1]) return false;
        }
      }
    }
    const id = B.length;
    B.push(x, y, x + w, y + h);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) this.cells[r * this.cols + c].push(id);
    return true;
  }
  get count() {
    return this.boxes.length / 4;
  }
};

// ../core/src/labels/layer.ts
var IMPORTANT = NodeFlag.SELECTED | NodeFlag.HOVERED | NodeFlag.PINNED | NodeFlag.NEW | NodeFlag.SNAP_TARGET | NodeFlag.DRAGGING;
var LabelLayer = class {
  constructor(view, o) {
    this.view = view;
    this.opts = {
      maxVisible: 2e3,
      font: "500 12px system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
      sizePx: 12,
      color: "rgba(235,238,245,0.95)",
      halo: "rgba(10,12,16,0.85)",
      importantColor: "#ffd9a8",
      ...o
    };
  }
  view;
  opts;
  placed = /* @__PURE__ */ new Map();
  order = new Uint32Array(0);
  orderVersion = -1;
  lastCollide = 0;
  lastCamKey = "";
  widthCache = /* @__PURE__ */ new Map();
  lastT = performance.now();
  animating = false;
  w = 1;
  h = 1;
  dpr = 1;
  setOptions(o) {
    this.opts = { ...this.opts, ...o };
    this.orderVersion = -1;
    this.lastCollide = 0;
  }
  resize(w, h, dpr) {
    this.w = w;
    this.h = h;
    this.dpr = dpr;
  }
  text(slot) {
    const col2 = this.opts.column ? this.view.store.attr("node", this.opts.column) : void 0;
    const v = col2 ? col2[slot] : void 0;
    if (v !== void 0 && v !== null && v !== "") return String(v);
    if (this.opts.column) return "";
    const id = this.view.store.idOf(slot);
    return id === void 0 ? "" : String(id);
  }
  orderTime = 0;
  /**
   * Priority candidates (descending), rebuilt lazily: at most every 2 s after store changes, in O(n)
   * (sample a threshold for the top K, sort only the survivors) so edits at 1M never cause a long task.
   */
  ensureOrder() {
    const store = this.view.store;
    const now2 = performance.now();
    if (this.order.length && (this.orderVersion === store.version || now2 - this.orderTime < 2e3)) return;
    this.orderVersion = store.version;
    this.orderTime = now2;
    const n = store.nodeHighWater;
    const K = Math.min(n, Math.max(4e3, this.opts.maxVisible * 4));
    const pr = this.opts.priority ?? "size";
    const custom = pr !== "size" && pr !== "degree" ? store.attr("node", pr) : void 0;
    const F = store.nodes.flags, S = store.nodes.size;
    const key = (i) => pr === "degree" ? store.adjacency.degree(i) : custom ? Number(custom[i]) || 0 : S[i];
    let threshold = -Infinity;
    if (n > K * 2) {
      const sample = [];
      const step = Math.max(1, Math.floor(n / 4096));
      for (let i = 0; i < n; i += step) if (!(F[i] & NodeFlag.DEAD)) sample.push(key(i));
      sample.sort((x, y) => y - x);
      threshold = sample[Math.min(sample.length - 1, Math.floor(K * 1.5 * sample.length / n))] ?? -Infinity;
    }
    const cand = [];
    const keys = [];
    for (let i = 0; i < n; i++) {
      if (F[i] & NodeFlag.DEAD) continue;
      const k = key(i);
      if (k < threshold) continue;
      cand.push(i);
      keys.push(k);
    }
    const idx = cand.map((_, j) => j).sort((x, y) => keys[y] - keys[x] || cand[x] - cand[y]);
    this.order = Uint32Array.from(idx.slice(0, K), (j) => cand[j]);
  }
  measure(ctx, t) {
    let w = this.widthCache.get(t);
    if (w === void 0) {
      w = ctx.measureText(t).width;
      if (this.widthCache.size > 2e4) this.widthCache.clear();
      this.widthCache.set(t, w);
    }
    return w;
  }
  render(m, _s) {
    const ctx = this.view.overlay?.ctx;
    if (!ctx) return;
    const t = performance.now();
    const dt = t - this.lastT;
    this.lastT = t;
    const cam = this.view.camera;
    const camKey = JSON.stringify(cam.state) + this.view.store.version;
    const camStopped = camKey === this.lastCamKey;
    this.lastCamKey = camKey;
    ctx.font = this.opts.font;
    const maxVisible = Math.floor(this.opts.maxVisible * this.view.governor.labelScale);
    if (maxVisible > 0 && (t - this.lastCollide > 100 || camStopped && t - this.lastCollide > 30)) {
      this.lastCollide = t;
      this.collide(ctx, m, maxVisible);
    }
    const P = this.view.store.nodes.position;
    const S = this.view.store.nodes.size;
    const F = this.view.store.nodes.flags;
    const scale = this.view.settings.sizeScale;
    const k = Math.min(1, dt / 150);
    this.animating = false;
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    for (const [slot, p] of this.placed) {
      if (slot >= this.view.store.nodeHighWater || F[slot] & NodeFlag.DEAD) {
        this.placed.delete(slot);
        continue;
      }
      p.alpha += Math.sign(p.target - p.alpha) * Math.min(Math.abs(p.target - p.alpha), k);
      if (p.alpha !== p.target) this.animating = true;
      if (p.alpha <= 0 && p.target === 0) {
        this.placed.delete(slot);
        continue;
      }
      const pr = cam.project([P[slot * 4], P[slot * 4 + 1], P[slot * 4 + 2]], m);
      if (pr[3] <= 0) continue;
      const rpx = S[slot] * scale / cam.worldPerPixel() / (m.ortho ? 1 : Math.max(pr[3], 1e-6) / cam.state.distance);
      p.x = pr[0] - p.w / 2;
      p.y = pr[1] - rpx - p.h / 2 - 4;
      const important = (F[slot] & IMPORTANT) !== 0;
      const dimmed = this.view.settings.highlightActive && !(F[slot] & (IMPORTANT | NodeFlag.HIGHLIGHT | NodeFlag.PATH));
      ctx.globalAlpha = p.alpha * (dimmed ? 0.25 : 1);
      ctx.font = important ? this.opts.font.replace(/^\d+ /, "600 ") : this.opts.font;
      ctx.lineWidth = 3;
      ctx.strokeStyle = this.opts.halo;
      ctx.strokeText(p.text, p.x, p.y + p.h / 2);
      ctx.fillStyle = important ? this.opts.importantColor : this.opts.color;
      ctx.fillText(p.text, p.x, p.y + p.h / 2);
    }
    ctx.globalAlpha = 1;
  }
  collide(ctx, m, maxVisible) {
    this.ensureOrder();
    const store = this.view.store;
    const cam = this.view.camera;
    const P = store.nodes.position, S = store.nodes.size, F = store.nodes.flags;
    const grid = new CollisionGrid(this.w, this.h, 64);
    const h = this.opts.sizePx + 4;
    const scale = this.view.settings.sizeScale;
    const wpp = cam.worldPerPixel();
    const next = /* @__PURE__ */ new Set();
    const tryPlace = (slot, important, minRadiusPx, force = false) => {
      if (next.has(slot)) return;
      if (F[slot] & (NodeFlag.DEAD | NodeFlag.HIDDEN)) return;
      const pr = cam.project([P[slot * 4], P[slot * 4 + 1], P[slot * 4 + 2]], m);
      if (pr[3] <= 0 || pr[2] > 1 || pr[0] < -50 || pr[1] < -20 || pr[0] > this.w + 50 || pr[1] > this.h + 20) return;
      const rpx = S[slot] * scale / wpp / (m.ortho ? 1 : Math.max(pr[3], 1e-6) / cam.state.distance);
      if (!important && rpx < minRadiusPx) return;
      const text = this.text(slot);
      if (!text) return;
      const w = this.measure(ctx, text) + 6;
      const x = pr[0] - w / 2, y = pr[1] - rpx - h / 2 - 4;
      if (!grid.insert(x, y, w, h) && !force) return;
      next.add(slot);
      const ex = this.placed.get(slot);
      if (ex) {
        ex.target = 1;
        ex.w = w;
        ex.h = h;
        ex.text = text;
        ex.important = important;
      } else this.placed.set(slot, { slot, text, alpha: 0, target: 1, x, y, w, h, important });
    };
    const v = this.view;
    if (v.hovered.kind === "node") tryPlace(v.hovered.slot, true, 0, true);
    let c = 0;
    for (const s of v.selectedNodes) {
      if (c++ > 500) break;
      tryPlace(s, true, 0);
    }
    const minR = 2.5;
    for (let i = 0; i < this.order.length && next.size < maxVisible; i++) tryPlace(this.order[i], (F[this.order[i]] & IMPORTANT) !== 0, minR);
    for (const [slot, p] of this.placed) if (!next.has(slot)) p.target = 0;
  }
  /** For screenshots: draw current labels into another 2D context at a scale. */
  drawInto(ctx, scale) {
    ctx.save();
    ctx.scale(scale, scale);
    ctx.font = this.opts.font;
    ctx.textBaseline = "middle";
    for (const p of this.placed.values()) {
      if (p.alpha <= 0) continue;
      ctx.globalAlpha = p.alpha;
      ctx.lineWidth = 3;
      ctx.strokeStyle = this.opts.halo;
      ctx.strokeText(p.text, p.x, p.y + p.h / 2);
      ctx.fillStyle = this.opts.color;
      ctx.fillText(p.text, p.x, p.y + p.h / 2);
    }
    ctx.restore();
  }
  dispose() {
    this.placed.clear();
  }
};

// ../core/src/highlight/paths.ts
function shortestPathsTo(g, from, targets, maxHops = 6) {
  const n = g.nodeHighWater;
  const want = /* @__PURE__ */ new Set();
  for (const t of targets) if (t !== from && t >= 0 && t < n) want.add(t);
  if (from < 0 || from >= n || !want.size) return { nodes: [], edges: [] };
  const dist = new Int32Array(n).fill(-1);
  dist[from] = 0;
  let frontier = [from];
  const reached = [];
  let left = want.size;
  for (let h = 1; h <= maxHops && frontier.length && left > 0; h++) {
    const next = [];
    for (const x of frontier) {
      g.forEachNeighbor(x, (nb) => {
        if (dist[nb] !== -1) return;
        dist[nb] = h;
        next.push(nb);
        if (want.has(nb)) {
          reached.push(nb);
          left--;
        }
      });
    }
    frontier = next;
  }
  if (!reached.length) return { nodes: [], edges: [] };
  const onPath = new Uint8Array(n);
  const edges = /* @__PURE__ */ new Set();
  const nodes = [];
  const stack = [];
  for (const t of reached) {
    if (!onPath[t]) {
      onPath[t] = 1;
      nodes.push(t);
      stack.push(t);
    }
  }
  while (stack.length) {
    const x = stack.pop();
    const d = dist[x];
    if (d <= 0) continue;
    g.forEachNeighbor(x, (nb, e) => {
      if (dist[nb] !== d - 1) return;
      edges.add(e);
      if (!onPath[nb]) {
        onPath[nb] = 1;
        nodes.push(nb);
        stack.push(nb);
      }
    });
  }
  return { nodes, edges: [...edges] };
}

// ../core/src/view.ts
var now = () => typeof performance !== "undefined" ? performance.now() : Date.now();
var GraphView = class _GraphView {
  constructor(canvas, store, opts) {
    this.canvas = canvas;
    this.store = store;
    this.opts = opts;
    this.edit = new EditController(this);
  }
  canvas;
  store;
  opts;
  events = new Emitter();
  camera = new Camera();
  backend;
  layout = null;
  settings = defaultSettings();
  edit;
  governor = new QualityGovernor();
  labels = null;
  /** 2D canvas over the GPU canvas: labels, lasso, edit preview. */
  overlay = null;
  /** Selected slots (nodes / edges). */
  selectedNodes = /* @__PURE__ */ new Set();
  selectedEdges = /* @__PURE__ */ new Set();
  hovered = { kind: "none", slot: -1 };
  /** Renderer-owned per-slot birth time (sec) for pop-in animation. */
  birth = new Float32Array(0);
  raf = 0;
  running = false;
  lastT = 0;
  dirtyFrame = true;
  sceneBox = { min: [-1, -1, -1], max: [1, 1, 1], radius: 1 };
  sceneBoxVersion = -1;
  sceneBoxTime = 0;
  unsub = [];
  highlightSlots = null;
  pathSlots = null;
  newSlots = [];
  hoverPickPending = false;
  lastPointer = null;
  overrides = null;
  preview = null;
  resizeObs = null;
  startTime = now();
  disposed = false;
  positionReadbackT = 0;
  static async create(canvas, store, opts = {}) {
    const prev = initChain.get(canvas) ?? Promise.resolve();
    const v = new _GraphView(canvas, store, opts);
    const p = prev.catch(() => {
    }).then(() => v.init());
    initChain.set(canvas, p.then(() => {
    }, () => {
    }));
    await p;
    return v;
  }
  async init() {
    const o = this.opts;
    this.backend = await createBackend(this.canvas, o.backend ?? "auto");
    this.backend.onDeviceLost = (reason) => this.handleDeviceLost(reason);
    this.createOverlay();
    this.camera.controller = o.camera?.controller ?? (o.mode === "2d" ? "panzoom" : "orbit");
    this.camera.state.mode = o.mode ?? (this.store.dims === 2 ? "2d" : "3d");
    if (o.camera) this.camera.restore(o.camera);
    this.setOptions(o);
    this.resize();
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObs = new ResizeObserver(() => this.resize());
      this.resizeObs.observe(this.canvas);
    }
    this.unsub.push(this.store.onChange((b) => this.onStoreChange(b)));
    this.unsub.push(this.camera.subscribe(() => this.dirtyFrame = true));
    if (o.labels !== false) this.labels = new LabelLayer(this, o.labels ?? {});
    this.ensureBirth();
    this.store.clearNodeFlag(NodeFlag.NEW);
    this.store.clearEdgeFlag(EdgeFlag.NEW);
    this.updateSceneBox(true);
    if (!o.camera?.target) this.fitAll(0);
    this.edit.attach(this.canvas);
    if (o.layout && o.layout.type !== "none") this.setLayout(o.layout);
    this.events.emit("ready", { backend: this.backend.kind });
    this.start();
  }
  /* ------------------------------------------------------------- options */
  setOptions(o) {
    this.opts = { ...this.opts, ...o };
    const s = applyStyle(defaultSettings(), {
      nodeStyle: this.opts.nodeStyle,
      edgeStyle: this.opts.edgeStyle,
      highlight: this.opts.highlight,
      quality: this.opts.quality,
      mode: this.camera.state.mode
    });
    if (this.opts.background) s.background = cssToRgb(this.opts.background);
    if (this.opts.accent) s.accent = cssToRgb(this.opts.accent);
    if (this.opts.highlight?.pathColor) s.pathColor = cssToRgb(this.opts.highlight.pathColor);
    s.highlightActive = this.settings.highlightActive;
    this.settings = s;
    this.governor.enabled = (this.opts.quality ?? "auto") === "auto";
    if (o.mode && o.mode !== this.camera.mode) this.setMode(o.mode);
    if (o.labels !== void 0 && this.labels) this.labels.setOptions(o.labels || { maxVisible: 0 });
    this.edit.setOptions(this.opts.editing === false ? { enabled: false } : this.opts.editing ?? {});
    this.dirtyFrame = true;
  }
  setLayout(opts) {
    this.layout?.dispose();
    this.layout = null;
    this.opts.layout = opts;
    if (opts.type === "none" || !this.opts.createLayout) return;
    const dims = opts.dims ?? (this.camera.mode === "2d" ? 2 : 3);
    this.layout = this.opts.createLayout(this.store, { ...opts, dims }, { backend: this.backend });
    this.layout.start();
    this.dirtyFrame = true;
  }
  /**
   * Animated 2D <-> 3D switch (T25). The 3D camera at yaw=0, pitch=0 looks down -Z exactly like the
   * 2D ortho camera, so we tween to that pose, then swap projections (or the reverse).
   */
  setMode(mode, duration = 650) {
    if (mode === this.camera.mode) return;
    const finish = () => {
      this.camera.controller = mode === "2d" ? "panzoom" : this.camera.controller === "panzoom" ? "orbit" : this.camera.controller;
      this.settings = { ...this.settings, mode };
      this.layout?.setParams({ dims: mode === "2d" ? 2 : 3 });
      this.dirtyFrame = true;
    };
    if (duration <= 0) {
      this.camera.setMode(mode);
      finish();
      return;
    }
    if (mode === "2d") {
      this.camera.animateTo({ yaw: 0, pitch: 0 }, duration);
      this.modeSwitch = { at: performance.now() + duration, fn: () => {
        this.camera.setMode("2d");
        finish();
      } };
    } else {
      this.camera.setMode("3d");
      this.camera.state.yaw = 0;
      this.camera.state.pitch = 0;
      finish();
      this.camera.animateTo({ yaw: 0.6, pitch: 0.35 }, duration);
    }
    this.dirtyFrame = true;
  }
  modeSwitch = null;
  posAnim = null;
  /**
   * Animate node positions to `target` (stride 4, slot order, length >= 4*nodeHighWater) with easing.
   * Used for relayout results (layered plugin, precomputed swaps). Visual + store update; the final
   * positions are written without an undo step unless `undoable`.
   */
  animatePositions(target, duration = 600, undoable = false) {
    const n = this.store.nodeHighWater;
    const from = this.store.nodes.position.slice(0, n * 4);
    if (undoable) {
      const ids = [];
      const pos = new Float32Array(n * 3);
      let k = 0;
      for (let i = 0; i < n; i++) {
        if (this.store.nodes.flags[i] & NodeFlag.DEAD) continue;
        ids.push(this.store.idOf(i));
        pos[k * 3] = target[i * 4];
        pos[k * 3 + 1] = target[i * 4 + 1];
        pos[k * 3 + 2] = target[i * 4 + 2];
        k++;
      }
      this.store.apply({ type: "move", ids, positions: pos.subarray(0, k * 3) });
      this.store.nodes.position.set(from);
    }
    this.posAnim = { from, to: target.slice(0, n * 4), t0: performance.now(), dur: duration, n };
    this.dirtyFrame = true;
  }
  stepPosAnim(t) {
    const a = this.posAnim;
    if (!a) return false;
    const k = Math.min(1, (t - a.t0) / a.dur);
    const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    const P = this.store.nodes.position;
    const len2 = Math.min(a.n * 4, P.length);
    for (let i = 0; i < len2; i++) P[i] = a.from[i] + (a.to[i] - a.from[i]) * e;
    this.store.markDirty("node", "position", 0, a.n);
    if (k >= 1) this.posAnim = null;
    return true;
  }
  /* ---------------------------------------------------------------- loop */
  start() {
    if (this.running) return;
    this.running = true;
    this.lastT = now();
    const tick = () => {
      if (!this.running) return;
      this.frame();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }
  invalidate() {
    this.dirtyFrame = true;
  }
  frame() {
    const t0 = now();
    const dt = t0 - this.lastT;
    this.lastT = t0;
    const camMoving = this.camera.update(t0);
    if (this.modeSwitch && t0 >= this.modeSwitch.at) {
      const f = this.modeSwitch.fn;
      this.modeSwitch = null;
      f();
    }
    const posAnimating = this.stepPosAnim(t0);
    let layoutHot = false;
    if (this.layout && this.layout.running) {
      const budget = this.governor.layoutBudgetMs;
      this.layout.step(budget);
      layoutHot = this.layout.hot;
      if (t0 - this.positionReadbackT > 2e3) this.positionReadbackT = t0;
    }
    this.expireNew(t0);
    const dirty = this.store.takeDirty();
    const changed = dirty.nodesGrown || dirty.edgesGrown || dirty.topologyChanged || Object.keys(dirty.nodes).length > 0 || Object.keys(dirty.edges).length > 0;
    if (dirty.nodesGrown) this.ensureBirth();
    if (changed) this.backend.sync(this.store, dirty, this.birth);
    if (changed && dirty.nodes.position) this.updateSceneBox(false);
    const animating = this.newSlots.length > 0 || posAnimating || !!this.modeSwitch;
    if (!(this.opts.continuous || this.dirtyFrame || camMoving || changed || layoutHot || animating || this.edit.active || this.labels?.animating)) {
      this.events.emit("frame", { dt, frameMs: 0 });
      return;
    }
    this.dirtyFrame = false;
    const m = this.camera.matrices(this.sceneBox.radius + vecLen(this.sceneBox.min, this.sceneBox.max));
    const input = {
      matrices: m,
      settings: this.effectiveSettings(),
      timeSec: (t0 - this.startTime) / 1e3,
      sceneRadius: this.sceneBox.radius,
      preview: this.preview,
      overrides: this.overrides
    };
    this.backend.render(input);
    if (this.overlay) {
      const o = this.overlay;
      o.ctx.setTransform(o.dpr, 0, 0, o.dpr, 0, 0);
      o.ctx.clearRect(0, 0, o.canvas.width, o.canvas.height);
    }
    this.labels?.render(m, input.settings);
    this.edit.drawOverlay();
    const frameMs = now() - t0;
    this.governor.sample(this.backend.stats.gpuMs ?? frameMs, dt);
    this.events.emit("frame", { dt, frameMs });
  }
  /** Governor-adjusted settings; bloom only runs when something is emphasized. */
  effectiveSettings() {
    const s = this.governor.apply(this.settings);
    const emphasis = this.selectedNodes.size > 0 || this.hovered.kind !== "none" || this.newSlots.length > 0 || this.edit.active;
    return emphasis ? s : { ...s, bloom: 0 };
  }
  ensureBirth() {
    const cap = this.store.nodeCapacity;
    if (this.birth.length >= cap) return;
    const b = new Float32Array(cap).fill(-1e9);
    b.set(this.birth);
    this.birth = b;
  }
  onStoreChange(batch) {
    const t = (now() - this.startTime) / 1e3;
    this.ensureBirth();
    for (const op of batch.ops) {
      if (op.type === "addNodes" && batch.source === "apply") {
        for (const id of op.ids) {
          const s = this.store.slotOf(id);
          if (s < 0) continue;
          this.birth[s] = t;
          this.newSlots.push({ slot: s, edge: false, t: now() });
        }
        if (op.ids.length) this.store.markDirty("node", "flags", this.store.slotOf(op.ids[0]), this.store.slotOf(op.ids[op.ids.length - 1]) + 1);
      } else if (op.type === "addEdges" && batch.source === "apply") {
        for (const id of op.ids) {
          const s = this.store.edgeSlotOf(id);
          if (s >= 0) this.newSlots.push({ slot: s, edge: true, t: now() });
        }
      } else if (op.type === "remove") {
        for (const id of op.nodeIds) {
          const s = this.store.slotOf(id);
          if (s >= 0) this.selectedNodes.delete(s);
        }
      }
    }
    for (const s of this.selectedNodes) if (this.store.nodes.flags[s] & NodeFlag.DEAD) this.selectedNodes.delete(s);
    for (const s of this.selectedEdges) if (this.store.edges.flags[s] & EdgeFlag.DEAD) this.selectedEdges.delete(s);
    if (this.highlightSlots) this.refreshHighlight();
    if (this.layout && batch.source === "apply") {
      const touched = [];
      for (const op of batch.ops) {
        if (op.type === "addNodes") for (const id of op.ids) touched.push(this.store.slotOf(id));
        if (op.type === "addEdges")
          for (const id of op.ids) {
            const e = this.store.edgeSlotOf(id);
            if (e >= 0) touched.push(this.store.edges.src[e], this.store.edges.dst[e]);
          }
      }
      const live = touched.filter((s) => s >= 0);
      if (live.length) this.layout.heat(live, 1, this.opts.layout?.incremental?.hops ?? 2);
    }
    this.dirtyFrame = true;
  }
  expireNew(t) {
    if (!this.newSlots.length) return;
    const dur = this.settings.newDuration * 4e3;
    const keep = [];
    const nodes = [], edges = [];
    for (const n of this.newSlots) {
      if (t - n.t < dur) keep.push(n);
      else (n.edge ? edges : nodes).push(n.slot);
    }
    this.newSlots = keep;
    if (nodes.length) this.store.setNodeFlag(nodes, NodeFlag.NEW, false);
    if (edges.length) this.store.setEdgeFlag(edges, EdgeFlag.NEW, false);
  }
  /* --------------------------------------------------------------- sizing */
  resize() {
    const r = this.canvas.getBoundingClientRect();
    const w = Math.max(1, r.width || this.canvas.clientWidth || 300), h = Math.max(1, r.height || this.canvas.clientHeight || 150);
    const dpr = this.opts.pixelRatio ?? (typeof devicePixelRatio !== "undefined" ? devicePixelRatio : 1);
    this.camera.setViewport(w, h);
    this.backend.resize(w, h, dpr);
    this.labels?.resize(w, h, dpr);
    if (this.overlay) {
      const o = this.overlay;
      o.dpr = dpr;
      o.canvas.width = Math.round(w * dpr);
      o.canvas.height = Math.round(h * dpr);
      o.canvas.style.width = `${w}px`;
      o.canvas.style.height = `${h}px`;
      o.canvas.style.left = `${this.canvas.offsetLeft}px`;
      o.canvas.style.top = `${this.canvas.offsetTop}px`;
    }
    this.dirtyFrame = true;
  }
  createOverlay() {
    const parent = this.canvas.parentElement;
    if (!parent || typeof document === "undefined") return;
    const c = document.createElement("canvas");
    c.className = "topo-graph-overlay";
    c.style.position = "absolute";
    c.style.pointerEvents = "none";
    c.style.left = `${this.canvas.offsetLeft}px`;
    c.style.top = `${this.canvas.offsetTop}px`;
    if (getComputedStyle(parent).position === "static") parent.style.position = "relative";
    this.canvas.after(c);
    const ctx = c.getContext("2d");
    if (ctx) this.overlay = { canvas: c, ctx, dpr: 1 };
  }
  /** Bounding box from a strided sample of positions (cheap at 1M). */
  updateSceneBox(force) {
    const t = now();
    if (!force && this.sceneBoxVersion === this.store.version && t - this.sceneBoxTime < 500) return;
    this.sceneBoxVersion = this.store.version;
    this.sceneBoxTime = t;
    const P = this.store.nodes.position, F = this.store.nodes.flags, n = this.store.nodeHighWater;
    const step = Math.max(1, Math.floor(n / 5e4));
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    let any = false;
    for (let i = 0; i < n; i += step) {
      if (F[i] & NodeFlag.DEAD) continue;
      any = true;
      for (let k = 0; k < 3; k++) {
        const v = P[i * 4 + k];
        if (v < min[k]) min[k] = v;
        if (v > max[k]) max[k] = v;
      }
    }
    if (!any) {
      this.sceneBox = { min: [-10, -10, -10], max: [10, 10, 10], radius: 17 };
      return;
    }
    const radius = Math.max(1e-3, vecLen(min, max) / 2);
    this.sceneBox = { min, max, radius };
    this.settings.aoRadius = Math.max(this.avgNodeSize() * 1.2, radius * 2e-3);
  }
  avgNodeSize() {
    const S = this.store.nodes.size, n = this.store.nodeHighWater;
    if (!n) return 1;
    const step = Math.max(1, Math.floor(n / 2e3));
    let s = 0, c = 0;
    for (let i = 0; i < n; i += step) {
      s += S[i];
      c++;
    }
    return s / c * this.settings.sizeScale;
  }
  get bounds() {
    return this.sceneBox;
  }
  /* --------------------------------------------------------------- camera */
  fitAll(duration = 600) {
    this.updateSceneBox(true);
    const { min, max } = this.sceneBox;
    this.camera.fit(min, max, { duration });
  }
  fit(ids, duration = 600) {
    const P = this.store.nodes.position;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    let any = false;
    for (const id of ids) {
      const s = this.store.slotOf(id);
      if (s < 0) continue;
      any = true;
      const r = this.store.nodes.size[s] * this.settings.sizeScale;
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], P[s * 4 + k] - r);
        max[k] = Math.max(max[k], P[s * 4 + k] + r);
      }
    }
    if (any) this.camera.fit(min, max, { duration, padding: ids.length === 1 ? 6 : 1.3 });
  }
  /* -------------------------------------------------------------- picking */
  async pickAt(x, y, touch = false) {
    const raw = await this.backend.pick(x, y, touch ? 4 : 0);
    return this.hitFromRaw(raw, x, y);
  }
  hitFromRaw(raw, x, y) {
    const world = this.camera.screenToWorldOnFocalPlane(x, y);
    if (raw === PICK_NONE) return { kind: "none", world, screen: [x, y] };
    if (raw & PICK_EDGE_BIT) {
      const slot = raw & ~PICK_EDGE_BIT;
      if (slot >= this.store.edgeHighWater || this.store.edges.flags[slot] & EdgeFlag.DEAD) return { kind: "none", world, screen: [x, y] };
      return { kind: "edge", slot, id: this.store.edgeIdOf(slot), world, screen: [x, y] };
    }
    if (raw >= this.store.nodeHighWater || this.store.nodes.flags[raw] & NodeFlag.DEAD) return { kind: "none", world, screen: [x, y] };
    return { kind: "node", slot: raw, id: this.store.idOf(raw), world, screen: [x, y] };
  }
  /** Hover tracking: at most one pick in flight (1–2 frames latency, spec P7). */
  pointerMoved(x, y, touch = false) {
    this.lastPointer = { x, y };
    if (this.hoverPickPending) return;
    this.hoverPickPending = true;
    this.backend.pick(x, y, touch ? 4 : 0).then((raw) => {
      this.hoverPickPending = false;
      const p = this.lastPointer ?? { x, y };
      const hit = this.hitFromRaw(raw, p.x, p.y);
      this.setHovered(hit);
      if (this.lastPointer && (this.lastPointer.x !== x || this.lastPointer.y !== y)) {
        this.pointerMoved(this.lastPointer.x, this.lastPointer.y, touch);
      }
    }).catch(() => this.hoverPickPending = false);
  }
  pointerLeft() {
    this.lastPointer = null;
    this.setHovered({ kind: "none", world: [0, 0, 0], screen: [0, 0] });
  }
  setHovered(hit) {
    const prev = this.hovered;
    const slot = hit.slot ?? -1;
    if (prev.kind === hit.kind && prev.slot === slot) return;
    if (prev.kind === "node" && prev.slot >= 0 && prev.slot < this.store.nodeHighWater) this.store.setNodeFlag([prev.slot], NodeFlag.HOVERED, false);
    if (prev.kind === "edge" && prev.slot >= 0 && prev.slot < this.store.edgeHighWater) this.store.setEdgeFlag([prev.slot], EdgeFlag.HOVERED, false);
    this.hovered = { kind: hit.kind, slot };
    if (hit.kind === "node") this.store.setNodeFlag([slot], NodeFlag.HOVERED, true);
    if (hit.kind === "edge") this.store.setEdgeFlag([slot], EdgeFlag.HOVERED, true);
    this.canvas.style.cursor = hit.kind === "none" ? "" : "pointer";
    this.refreshHighlight();
    this.events.emit("hover", hit);
  }
  /* ------------------------------------------------------------ selection */
  select(nodeSlots, edgeSlots = [], mode = "replace") {
    const store = this.store;
    if (mode === "replace") {
      if (this.selectedNodes.size) store.setNodeFlag([...this.selectedNodes], NodeFlag.SELECTED, false);
      if (this.selectedEdges.size) store.setEdgeFlag([...this.selectedEdges], EdgeFlag.SELECTED, false);
      this.selectedNodes.clear();
      this.selectedEdges.clear();
    }
    const addN = [], remN = [], addE = [], remE = [];
    for (const s of nodeSlots) {
      if (mode === "toggle" && this.selectedNodes.has(s)) {
        this.selectedNodes.delete(s);
        remN.push(s);
      } else {
        this.selectedNodes.add(s);
        addN.push(s);
      }
    }
    for (const s of edgeSlots) {
      if (mode === "toggle" && this.selectedEdges.has(s)) {
        this.selectedEdges.delete(s);
        remE.push(s);
      } else {
        this.selectedEdges.add(s);
        addE.push(s);
      }
    }
    if (addN.length) store.setNodeFlag(addN, NodeFlag.SELECTED, true);
    if (remN.length) store.setNodeFlag(remN, NodeFlag.SELECTED, false);
    if (addE.length) store.setEdgeFlag(addE, EdgeFlag.SELECTED, true);
    if (remE.length) store.setEdgeFlag(remE, EdgeFlag.SELECTED, false);
    this.refreshHighlight();
    this.events.emit("selectionChange", this.selection());
    this.dirtyFrame = true;
  }
  selectIds(nodeIds2, edgeIds = [], mode = "replace") {
    this.select(
      nodeIds2.map((id) => this.store.slotOf(id)).filter((s) => s >= 0),
      edgeIds.map((id) => this.store.edgeSlotOf(id)).filter((s) => s >= 0),
      mode
    );
  }
  selection() {
    return {
      nodes: [...this.selectedNodes].map((s) => this.store.idOf(s)).filter((x) => x !== void 0),
      edges: [...this.selectedEdges].map((s) => this.store.edgeIdOf(s)).filter((x) => x !== void 0)
    };
  }
  async lassoSelect(polyCss, mode = "replace") {
    const poly = new Float32Array(polyCss.length * 2);
    polyCss.forEach((p, i) => {
      poly[i * 2] = p[0];
      poly[i * 2 + 1] = p[1];
    });
    const slots = await this.backend.lasso(poly, this.camera.matrices(this.sceneBox.radius * 2));
    this.select(slots, [], mode);
    return slots;
  }
  /* -------------------------------------------------- neighbor highlight */
  /** k-hop highlight from hovered/selected nodes (spec F13, P8). */
  refreshHighlight() {
    const h = this.opts.highlight ?? { onHover: "neighbors", onSelect: "neighbors", hops: 1 };
    const seeds = [];
    if ((h.onSelect ?? "neighbors") === "neighbors") seeds.push(...this.selectedNodes);
    if ((h.onHover ?? "neighbors") === "neighbors" && this.hovered.kind === "node" && !this.edit.dragging) seeds.push(this.hovered.slot);
    if (this.hovered.kind === "edge" && (h.onHover ?? "neighbors") !== "none" && h.hoverEdge !== "soft") {
      const e = this.hovered.slot;
      seeds.push(this.store.edges.src[e], this.store.edges.dst[e]);
    }
    this.refreshPaths(h);
    const prev = this.highlightSlots;
    if (prev && prev.length) this.store.setNodeFlag(prev, NodeFlag.HIGHLIGHT, false);
    if (!seeds.length) {
      this.highlightSlots = null;
      this.settings.highlightActive = false;
      this.dirtyFrame = true;
      return;
    }
    const slots = this.store.adjacency.kHop(seeds, h.hops ?? 1);
    this.store.setNodeFlag(slots, NodeFlag.HIGHLIGHT, true);
    this.highlightSlots = slots;
    this.settings.highlightActive = (h.dimOthers ?? 0.15) < 1;
    this.dirtyFrame = true;
  }
  /** Hover paths (highlight.paths): shortest paths from the hovered node to the selection. */
  refreshPaths(h) {
    const prev = this.pathSlots;
    if (prev) {
      this.store.setNodeFlag(prev.nodes, NodeFlag.PATH, false);
      this.store.setEdgeFlag(prev.edges, EdgeFlag.PATH, false);
      this.pathSlots = null;
    }
    const from = this.hovered.slot;
    if (!h.paths || this.hovered.kind !== "node" || this.edit.dragging || !this.selectedNodes.size || this.selectedNodes.has(from)) return;
    const r = shortestPathsTo(
      { nodeHighWater: this.store.nodeHighWater, forEachNeighbor: (s, fn) => this.store.adjacency.forEachNeighbor(s, fn) },
      from,
      this.selectedNodes,
      h.pathMaxHops ?? 6
    );
    if (!r.nodes.length) return;
    this.store.setNodeFlag(r.nodes, NodeFlag.PATH, true);
    this.store.setEdgeFlag(r.edges, EdgeFlag.PATH, true);
    this.pathSlots = r;
  }
  /* ------------------------------------------------- gesture visual state */
  setOverrides(ov) {
    this.overrides = ov;
    this.dirtyFrame = true;
  }
  setPreview(p) {
    this.preview = p;
    this.dirtyFrame = true;
  }
  /* -------------------------------------------------------------- export */
  async screenshot(scale = 1) {
    if (!this.backend.screenshot) return null;
    const m = this.camera.matrices(this.sceneBox.radius * 2);
    const img = await this.backend.screenshot(scale, {
      matrices: m,
      settings: this.governor.apply(this.settings),
      timeSec: (now() - this.startTime) / 1e3,
      sceneRadius: this.sceneBox.radius
    });
    const c = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(img.width, img.height) : null;
    if (!c) return null;
    const ctx = c.getContext("2d");
    ctx.putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
    if (this.labels) this.labels.drawInto(ctx, img.width / this.camera.width);
    return c.convertToBlob({ type: "image/png" });
  }
  /* ---------------------------------------------------- robustness */
  async handleDeviceLost(reason) {
    if (this.disposed) return;
    console.warn("[topo-graph] device lost:", reason);
    this.stop();
    const layoutOpts = this.opts.layout;
    this.layout?.dispose();
    this.layout = null;
    try {
      let b;
      try {
        b = await createBackend(this.canvas, this.backend.kind === "webgpu" ? "webgpu" : "webgl2");
      } catch {
        b = await createBackend(replaceCanvas(this), "webgl2");
        this.opts.onFallback?.(reason);
        this.events.emit("fallback", { reason });
      }
      this.backend = b;
      b.onDeviceLost = (r) => this.handleDeviceLost(r);
      this.resize();
      b.sync(this.store, { nodes: {}, edges: {}, nodesGrown: true, edgesGrown: true, topologyChanged: true }, this.birth);
      if (layoutOpts && layoutOpts.type !== "none") this.setLayout(layoutOpts);
      this.start();
    } catch (e) {
      this.opts.onError?.(e);
    }
  }
  dispose() {
    this.disposed = true;
    this.stop();
    this.edit.detach();
    this.resizeObs?.disconnect();
    for (const u of this.unsub) u();
    this.layout?.dispose();
    this.labels?.dispose();
    this.overlay?.canvas.remove();
    this.backend?.dispose();
    this.events.clear();
  }
};
var initChain = /* @__PURE__ */ new WeakMap();
async function createBackend(canvas, want) {
  const errors = [];
  if (want === "auto" || want === "webgpu") {
    try {
      const { WebGPUBackend } = await import("./backend-E4SI3ONL.js");
      return await WebGPUBackend.create({ canvas });
    } catch (e) {
      errors.push(`WebGPU: ${e.message}`);
      if (want === "webgpu") throw e;
    }
  }
  try {
    const { WebGL2Backend } = await import("./backend-F3EUPIJD.js");
    return WebGL2Backend.create({ canvas });
  } catch (e) {
    errors.push(`WebGL2: ${e.message}`);
  }
  throw new Error(`topo-graph: WebGPU or WebGL2 required (${errors.join("; ")})`);
}
function replaceCanvas(view) {
  const old = view.canvas;
  const c = old.cloneNode(false);
  old.replaceWith(c);
  view.canvas = c;
  view.edit.detach();
  view.edit.attach(c);
  return c;
}
function vecLen(a, b) {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}
function cssToRgb(css) {
  let s = css.trim();
  if (s.startsWith("#")) {
    s = s.slice(1);
    if (s.length === 3) s = s.split("").map((c) => c + c).join("");
    const v = parseInt(s.slice(0, 6), 16);
    return [(v >> 16 & 255) / 255, (v >> 8 & 255) / 255, (v & 255) / 255];
  }
  const m = s.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const p = m[1].split(",").map((x) => parseFloat(x) / 255);
    return [p[0], p[1], p[2]];
  }
  return [0.05, 0.06, 0.08];
}

// ../core/src/mount.ts
async function mount(element, store, options = {}) {
  const canvas = document.createElement("canvas");
  canvas.className = "topo-graph-canvas";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.display = "block";
  if (getComputedStyle(element).position === "static") element.style.position = "relative";
  element.appendChild(canvas);
  try {
    const view = await GraphView.create(canvas, store, options);
    const api = createGraphApi(view);
    return {
      view,
      api,
      canvas: view.canvas,
      dispose() {
        view.dispose();
        view.canvas.remove();
      }
    };
  } catch (e) {
    canvas.remove();
    const msg = document.createElement("div");
    msg.className = "topo-graph-error";
    msg.textContent = "This graph needs WebGPU or WebGL2, which this browser does not provide.";
    msg.style.cssText = "display:flex;align-items:center;justify-content:center;height:100%;font:14px system-ui;color:#888";
    element.appendChild(msg);
    options.onError?.(e);
    throw e;
  }
}

// ../core/src/arrow.ts
var col = (t, name) => name ? t.getChild(name)?.toArray() : void 0;
function graphStoreFromArrow(tables, m = {}, extra = {}) {
  const t = "getChild" in tables ? { edges: tables } : tables;
  const map = { id: "id", source: "source", target: "target", x: "x", y: "y", z: "z", ...m };
  const init = { ...extra };
  let src = t.edges ? col(t.edges, map.source) : void 0;
  let dst = t.edges ? col(t.edges, map.target) : void 0;
  if (t.nodes) {
    const n = t.nodes.numRows;
    const ids = col(t.nodes, map.id) ?? Uint32Array.from({ length: n }, (_, i) => i);
    const xs = col(t.nodes, map.x), ys = col(t.nodes, map.y), zs = col(t.nodes, map.z);
    let position;
    if (xs && ys) {
      position = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        position[i * 3] = Number(xs[i]);
        position[i * 3 + 1] = Number(ys[i]);
        position[i * 3 + 2] = zs ? Number(zs[i]) : 0;
      }
    }
    const colorCol = col(t.nodes, map.color);
    const sizeCol = col(t.nodes, map.size);
    const attrs = {};
    if (map.label) {
      const l = col(t.nodes, map.label);
      if (l) attrs.label = l;
    }
    for (const a of m.attrs ?? []) {
      const c = col(t.nodes, a);
      if (c) attrs[a] = c;
    }
    init.nodes = {
      ids: ids instanceof Uint32Array ? ids : Array.from(ids),
      position,
      color: colorCol instanceof Uint32Array ? colorCol : void 0,
      size: sizeCol instanceof Float32Array ? sizeCol : sizeCol ? Float32Array.from(sizeCol) : void 0,
      attrs
    };
  } else if (src && dst) {
    const seen = /* @__PURE__ */ new Map();
    const ids = [];
    for (const a of [src, dst]) for (let i = 0; i < a.length; i++) if (!seen.has(a[i])) {
      seen.set(a[i], ids.length);
      ids.push(a[i]);
    }
    init.nodes = { ids };
  }
  if (src && dst) {
    const asIds = (a) => a instanceof Uint32Array || a instanceof Int32Array || a instanceof Float64Array ? a : Array.from(a);
    init.edges = { source: asIds(src), target: asIds(dst) };
    src = dst = void 0;
  }
  return createGraphStore(init);
}

// ../core/src/element.ts
function defineGraphCanvasElement(tag = "graph-canvas") {
  if (typeof customElements === "undefined" || customElements.get(tag)) return;
  class GraphCanvasElement extends HTMLElement {
    static observedAttributes = ["mode", "quality"];
    _store = null;
    _options = {};
    mounted = null;
    pending = null;
    get store() {
      return this._store;
    }
    set store(s) {
      this._store = s;
      this.remount();
    }
    get options() {
      return this._options;
    }
    set options(o) {
      this._options = o;
      if (this.mounted) this.mounted.view.setOptions(o);
    }
    get view() {
      return this.mounted?.view ?? null;
    }
    get api() {
      return this.mounted?.api ?? null;
    }
    connectedCallback() {
      if (!this.style.display) this.style.display = "block";
      this.remount();
    }
    disconnectedCallback() {
      this.mounted?.dispose();
      this.mounted = null;
    }
    attributeChangedCallback(name, _old, value) {
      if (name === "mode" && value && this.mounted) this.mounted.view.setMode(value);
      if (name === "quality" && value && this.mounted) this.mounted.view.setOptions({ quality: value });
    }
    remount() {
      if (!this.isConnected || !this._store) return;
      const store = this._store;
      const run = async () => {
        this.mounted?.dispose();
        this.mounted = null;
        const mode = this.getAttribute("mode") ?? this._options.mode;
        const quality = this.getAttribute("quality") ?? this._options.quality;
        const r = await mount(this, store, { ...this._options, mode, quality });
        if (store !== this._store) {
          r.dispose();
          return;
        }
        this.mounted = r;
        const names = ["nodeClick", "nodeDoubleClick", "nodeContextMenu", "edgeClick", "edgeContextMenu", "backgroundClick", "hover", "selectionChange"];
        for (const n of names) r.view.events.on(n, (detail) => this.dispatchEvent(new CustomEvent(n, { detail })));
        this.dispatchEvent(new CustomEvent("ready", { detail: r }));
      };
      this.pending = (this.pending ?? Promise.resolve()).then(run, run);
    }
  }
  customElements.define(tag, GraphCanvasElement);
}

// ../react/src/GraphCanvas.tsx
import { useEffect as useEffect3, useLayoutEffect, useRef as useRef3, useState as useState3 } from "react";
import { createPortal } from "react-dom";

// ../core/src/layout/params.ts
var DEFAULT_FORCE = {
  dims: 3,
  alpha: 1,
  alphaMin: 1e-3,
  alphaDecay: 0.0228,
  alphaTarget: 0,
  velocityDecay: 0.4,
  theta: 0.8,
  charge: -30,
  linkDistance: 30,
  linkStrength: 1,
  centerStrength: 1,
  gravity: 4e-3,
  collide: 1
};
function resolveParams(o) {
  const p = { ...DEFAULT_FORCE };
  for (const k of Object.keys(DEFAULT_FORCE)) {
    const v = o[k];
    if (typeof v === "number") p[k] = v;
  }
  if (o.dims) p.dims = o.dims;
  return p;
}
var LEAF = 8;
var DIST_MIN2 = 1;

// ../core/src/layout/bvh.ts
var CELL = 10;
function buildTopology(codes, m, dims) {
  const bpl = dims === 3 ? 3 : 2;
  const maxDepth = dims === 3 ? 10 : 16;
  const topBit = bpl * maxDepth;
  let cur = m > 0 ? [0, m] : [0, 0];
  const levels = [];
  for (let d = 0; d <= maxDepth && cur.length; d++) {
    const ranges = cur;
    const leaf = [];
    const childStart = [];
    const childEnd = [];
    const next = [];
    const shift = topBit - bpl * (d + 1);
    for (let r = 0; r < ranges.length; r += 2) {
      const s = ranges[r], e = ranges[r + 1];
      if (e - s <= LEAF || d === maxDepth || shift < 0) {
        leaf.push(true);
        childStart.push(0);
        childEnd.push(0);
        continue;
      }
      leaf.push(false);
      childStart.push(next.length / 2);
      let a = s;
      while (a < e) {
        const key = codes[a] >>> shift & (1 << bpl) - 1;
        let b = a + 1;
        while (b < e && (codes[b] >>> shift & (1 << bpl) - 1) === key) b++;
        next.push(a, b);
        a = b;
      }
      childEnd.push(next.length / 2);
    }
    levels.push({ ranges, leaf, childStart, childEnd });
    cur = next;
  }
  const depthOffset = [];
  const depthCount = [];
  let total = 0;
  for (const l of levels) {
    depthOffset.push(total);
    depthCount.push(l.leaf.length);
    total += l.leaf.length;
  }
  depthOffset.push(total);
  const info = new Uint32Array(total * 4);
  levels.forEach((l, d) => {
    for (let c = 0; c < l.leaf.length; c++) {
      const o = (depthOffset[d] + c) * 4;
      info[o] = l.leaf[c] ? 1 : 0;
      if (l.leaf[c]) {
        info[o + 1] = l.ranges[c * 2];
        info[o + 2] = l.ranges[c * 2 + 1];
      } else {
        info[o + 1] = depthOffset[d + 1] + l.childStart[c];
        info[o + 2] = depthOffset[d + 1] + l.childEnd[c];
      }
      info[o + 3] = d;
    }
  });
  return { info, count: total, depthOffset, depthCount, depths: levels.length };
}
function buildHierarchy(topo, order, pos, mass, out) {
  const cells = out && out.length >= topo.count * CELL ? out : new Float32Array(topo.count * CELL);
  const I = topo.info;
  for (let d = topo.depths - 1; d >= 0; d--) {
    for (let c = topo.depthOffset[d]; c < topo.depthOffset[d] + topo.depthCount[d]; c++) {
      let mx = 0, my = 0, mz = 0, ms = 0;
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      const s = I[c * 4 + 1], e = I[c * 4 + 2];
      if (I[c * 4]) {
        for (let k = s; k < e; k++) {
          const i = order[k];
          const x = pos[i * 4], y = pos[i * 4 + 1], z = pos[i * 4 + 2], w = mass[i] || 1;
          mx += x * w;
          my += y * w;
          mz += z * w;
          ms += w;
          if (x < x0) x0 = x;
          if (y < y0) y0 = y;
          if (z < z0) z0 = z;
          if (x > x1) x1 = x;
          if (y > y1) y1 = y;
          if (z > z1) z1 = z;
        }
      } else {
        for (let k = s; k < e; k++) {
          const o2 = k * CELL;
          const w = cells[o2 + 3];
          if (w <= 0) continue;
          mx += cells[o2] * w;
          my += cells[o2 + 1] * w;
          mz += cells[o2 + 2] * w;
          ms += w;
          x0 = Math.min(x0, cells[o2 + 4]);
          y0 = Math.min(y0, cells[o2 + 5]);
          z0 = Math.min(z0, cells[o2 + 6]);
          x1 = Math.max(x1, cells[o2 + 7]);
          y1 = Math.max(y1, cells[o2 + 8]);
          z1 = Math.max(z1, cells[o2 + 9]);
        }
      }
      const o = c * CELL;
      cells[o] = ms > 0 ? mx / ms : 0;
      cells[o + 1] = ms > 0 ? my / ms : 0;
      cells[o + 2] = ms > 0 ? mz / ms : 0;
      cells[o + 3] = ms;
      cells[o + 4] = x0;
      cells[o + 5] = y0;
      cells[o + 6] = z0;
      cells[o + 7] = x1;
      cells[o + 8] = y1;
      cells[o + 9] = z1;
    }
  }
  return { topo, cells };
}
function manyBody(h, order, pos, mass, size, i, strengthAlpha, theta2, distMin2, collide, out, stack) {
  const px = pos[i * 4], py = pos[i * 4 + 1], pz = pos[i * 4 + 2];
  const ri = size[i];
  let fx = 0, fy = 0, fz = 0;
  const cells = h.cells, I = h.topo.info;
  let sp = 0;
  if (h.topo.count) stack[sp++] = 0;
  while (sp > 0) {
    const c = stack[--sp];
    const o = c * CELL;
    const w = cells[o + 3];
    if (w <= 0) continue;
    const dx = cells[o] - px, dy = cells[o + 1] - py, dz = cells[o + 2] - pz;
    const d2 = dx * dx + dy * dy + dz * dz;
    const ext = Math.max(cells[o + 7] - cells[o + 4], cells[o + 8] - cells[o + 5], cells[o + 9] - cells[o + 6]);
    const inside = px >= cells[o + 4] && px <= cells[o + 7] && py >= cells[o + 5] && py <= cells[o + 8] && pz >= cells[o + 6] && pz <= cells[o + 9];
    if (!inside && ext * ext < theta2 * d2) {
      const k = strengthAlpha * w / Math.max(d2, distMin2);
      fx += dx * k;
      fy += dy * k;
      fz += dz * k;
      continue;
    }
    const s = I[c * 4 + 1], e = I[c * 4 + 2];
    if (I[c * 4]) {
      for (let q = s; q < e; q++) {
        const j = order[q];
        if (j === i) continue;
        let ex = pos[j * 4] - px, ey = pos[j * 4 + 1] - py, ez = pos[j * 4 + 2] - pz;
        let e2 = ex * ex + ey * ey + ez * ez;
        if (e2 === 0) {
          ex = (i * 7919 + j) % 13 * 1e-3 - 6e-3;
          ey = (i * 104729 + j) % 17 * 1e-3 - 8e-3;
          e2 = ex * ex + ey * ey;
        }
        const k = strengthAlpha * (mass[j] || 1) / Math.max(e2, distMin2);
        fx += ex * k;
        fy += ey * k;
        fz += ez * k;
        if (collide > 0) {
          const rr = (ri + size[j]) * 1.05;
          if (e2 < rr * rr) {
            const d = Math.sqrt(e2) || 1e-6;
            const push = (rr - d) / d * 0.5 * collide;
            fx -= ex * push;
            fy -= ey * push;
            fz -= ez * push;
          }
        }
      }
      continue;
    }
    for (let k = s; k < e && sp < stack.length; k++) stack[sp++] = k;
  }
  out[0] = fx;
  out[1] = fy;
  out[2] = fz;
}

// ../core/src/layout/morton.ts
function part1by1(x) {
  x &= 65535;
  x = (x | x << 8) & 16711935;
  x = (x | x << 4) & 252645135;
  x = (x | x << 2) & 858993459;
  x = (x | x << 1) & 1431655765;
  return x >>> 0;
}
function part1by2(x) {
  x &= 1023;
  x = (x | x << 16) & 50331903;
  x = (x | x << 8) & 50393103;
  x = (x | x << 4) & 51130563;
  x = (x | x << 2) & 153391689;
  return x >>> 0;
}
function morton2(x, y) {
  const q = (v) => Math.max(0, Math.min(65535, Math.floor(v * 65536)));
  return (part1by1(q(x)) | part1by1(q(y)) << 1) >>> 0;
}
function morton3(x, y, z) {
  const q = (v) => Math.max(0, Math.min(1023, Math.floor(v * 1024)));
  return (part1by2(q(x)) | part1by2(q(y)) << 1 | part1by2(q(z)) << 2) >>> 0;
}
function radixSortPairs(keys, values, n = keys.length, keysOut) {
  let k0 = new Uint32Array(keys.subarray(0, n)), v0 = new Uint32Array(values.subarray(0, n));
  let k1 = new Uint32Array(n), v1 = new Uint32Array(n);
  const count = new Uint32Array(256);
  for (let shift = 0; shift < 32; shift += 8) {
    count.fill(0);
    for (let i = 0; i < n; i++) count[k0[i] >>> shift & 255]++;
    let sum = 0;
    for (let b = 0; b < 256; b++) {
      const c = count[b];
      count[b] = sum;
      sum += c;
    }
    for (let i = 0; i < n; i++) {
      const b = k0[i] >>> shift & 255;
      const o = count[b]++;
      k1[o] = k0[i];
      v1[o] = v0[i];
    }
    [k0, k1] = [k1, k0];
    [v0, v1] = [v1, v0];
  }
  if (keysOut) keysOut.set(k0);
  return v0;
}
function mortonSort(pos, n, dims, include) {
  let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const live = new Uint32Array(n);
  let m = 0;
  for (let i = 0; i < n; i++) {
    if (!include(i)) continue;
    live[m++] = i;
    for (let k = 0; k < 3; k++) {
      const v = pos[i * 4 + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  if (m === 0) return { order: new Uint32Array(0), codes: new Uint32Array(0) };
  const ext = Math.max(max[0] - min[0], max[1] - min[1], dims === 3 ? max[2] - min[2] : 0, 1e-9) * 1.0001;
  const keys = new Uint32Array(m);
  for (let j = 0; j < m; j++) {
    const i = live[j];
    const x = (pos[i * 4] - min[0]) / ext, y = (pos[i * 4 + 1] - min[1]) / ext;
    keys[j] = dims === 3 ? morton3(x, y, (pos[i * 4 + 2] - min[2]) / ext) : morton2(x, y);
  }
  const codes = new Uint32Array(m);
  const order = radixSortPairs(keys, live.subarray(0, m), m, codes);
  return { order, codes };
}

// ../core/src/layout/incremental.ts
var Incremental = class {
  constructor(store, opts, params) {
    this.store = store;
    this.params = params;
    this.hops = opts?.hops ?? 2;
    this.off = store.onChange((b) => this.onChange(b));
  }
  store;
  params;
  heatValues = new Float32Array(0);
  maxHeat = 0;
  /** slot range whose heat changed since the last takeDirty() (for GPU upload) */
  dLo = Infinity;
  dHi = -1;
  unplaced = /* @__PURE__ */ new Set();
  off;
  hops;
  ensure() {
    const cap = this.store.nodeCapacity;
    if (this.heatValues.length >= cap) return;
    const h = new Float32Array(cap);
    h.set(this.heatValues.subarray(0, Math.min(this.heatValues.length, cap)));
    this.heatValues = h;
  }
  /** Set heat on slots and spread it `hops` levels with decay 0.5/hop (max-combine). */
  heat(slots, value, hops = this.hops) {
    this.ensure();
    const s = this.store, H = this.heatValues, F = s.nodes.flags;
    let frontier = [];
    for (let i = 0; i < slots.length; i++) {
      const x = slots[i];
      if (x < 0 || x >= s.nodeHighWater || F[x] & NodeFlag.DEAD) continue;
      if (value === 0) H[x] = 0;
      else if (H[x] < value) H[x] = value;
      frontier.push(x);
      this.mark(x);
    }
    if (value <= 0) return;
    let v = value;
    const seen = new Set(frontier);
    for (let h = 0; h < hops && frontier.length; h++) {
      v *= 0.5;
      const next = [];
      for (const x of frontier) {
        s.adjacency.forEachNeighbor(x, (n) => {
          if (seen.has(n) || F[n] & NodeFlag.DEAD) return;
          seen.add(n);
          if (H[n] < v) H[n] = v;
          this.mark(n);
          next.push(n);
        });
      }
      frontier = next;
    }
    this.maxHeat = Math.max(this.maxHeat, value);
  }
  mark(i) {
    if (i < this.dLo) this.dLo = i;
    if (i > this.dHi) this.dHi = i;
  }
  takeDirty() {
    if (this.dHi < this.dLo) return null;
    const r = { start: this.dLo, end: this.dHi + 1 };
    this.dLo = Infinity;
    this.dHi = -1;
    return r;
  }
  /** CPU-side cooling bookkeeping (GPU engines cool on the GPU and only track maxHeat here). */
  cool(decay, cpu = true) {
    if (this.maxHeat <= 0) return;
    const k = 1 - decay;
    this.maxHeat *= k;
    if (cpu) {
      const H = this.heatValues, n = Math.min(H.length, this.store.nodeHighWater);
      for (let i = 0; i < n; i++) if (H[i] > 0) H[i] = H[i] * k < 1e-4 ? 0 : H[i] * k;
    }
    if (this.maxHeat < 1e-4) this.maxHeat = 0;
  }
  onChange(b) {
    if (b.source !== "apply") return;
    const s = this.store;
    for (const op of b.ops) {
      if (op.type === "addNodes") {
        const unplaced = op.unplaced;
        if (unplaced) for (const id of unplaced) {
          const slot = s.slotOf(id);
          if (slot >= 0) this.unplaced.add(slot);
        }
      }
    }
    if (this.unplaced.size) this.placePending();
  }
  placePending() {
    const s = this.store, P = s.nodes.position;
    const median = this.medianEdgeLength();
    const r = Math.max(1e-3, median * 0.3);
    const done = [];
    let lo = Infinity, hi = -1;
    for (const slot of this.unplaced) {
      if (s.nodes.flags[slot] & NodeFlag.DEAD) {
        done.push(slot);
        continue;
      }
      let cx = 0, cy = 0, cz = 0, c = 0;
      s.adjacency.forEachNeighbor(slot, (n) => {
        if (this.unplaced.has(n)) return;
        cx += P[n * 4];
        cy += P[n * 4 + 1];
        cz += P[n * 4 + 2];
        c++;
      });
      if (!c) continue;
      const dims = this.params().dims;
      const th = Math.random() * Math.PI * 2, ph = Math.acos(2 * Math.random() - 1);
      P[slot * 4] = cx / c + r * Math.sin(ph) * Math.cos(th);
      P[slot * 4 + 1] = cy / c + r * Math.sin(ph) * Math.sin(th);
      P[slot * 4 + 2] = dims === 3 ? cz / c + r * Math.cos(ph) : 0;
      lo = Math.min(lo, slot);
      hi = Math.max(hi, slot);
      done.push(slot);
    }
    for (const d of done) this.unplaced.delete(d);
    if (hi >= lo) s.markDirty("node", "position", lo, hi + 1);
    if (done.length) this.heat(done, 1, this.hops);
  }
  medianEdgeLength() {
    const s = this.store, P = s.nodes.position, E = s.edges;
    const n = s.edgeHighWater;
    if (!n) return this.params().linkDistance;
    const step = Math.max(1, Math.floor(n / 512));
    const ls = [];
    for (let e = 0; e < n; e += step) {
      const a = E.src[e], b = E.dst[e];
      ls.push(Math.hypot(P[a * 4] - P[b * 4], P[a * 4 + 1] - P[b * 4 + 1], P[a * 4 + 2] - P[b * 4 + 2]));
    }
    ls.sort((x, y) => x - y);
    return ls[ls.length >> 1] || this.params().linkDistance;
  }
  dispose() {
    this.off();
  }
};

// ../core/src/layout/multilevel.ts
var yieldTask = () => new Promise((r) => setTimeout(r, 0));
function coarsen(n, src, dst, seed = 1) {
  const deg = new Uint32Array(n + 1);
  for (let e = 0; e < src.length; e++) {
    deg[src[e]]++;
    deg[dst[e]]++;
  }
  const off = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) off[i + 1] = off[i] + deg[i];
  const nbr = new Uint32Array(off[n]);
  const cur = off.slice(0, n);
  for (let e = 0; e < src.length; e++) {
    nbr[cur[src[e]]++] = dst[e];
    nbr[cur[dst[e]]++] = src[e];
  }
  const match = new Int32Array(n).fill(-1);
  let s = seed >>> 0 || 1;
  const perm = new Uint32Array(n);
  for (let i = 0; i < n; i++) perm[i] = i;
  for (let i = n - 1; i > 0; i--) {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    const j = (s >>> 0) % (i + 1);
    const t = perm[i];
    perm[i] = perm[j];
    perm[j] = t;
  }
  for (let k = 0; k < n; k++) {
    const u = perm[k];
    if (match[u] >= 0) continue;
    let best = -1, bestScore = -Infinity;
    for (let q = off[u]; q < off[u + 1]; q++) {
      const v = nbr[q];
      if (v === u || match[v] >= 0) continue;
      const score = -(off[v + 1] - off[v]);
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    match[u] = best >= 0 ? best : u;
    if (best >= 0) match[best] = u;
  }
  const parent = new Uint32Array(n).fill(4294967295);
  let cn = 0;
  for (let u = 0; u < n; u++) {
    if (parent[u] !== 4294967295) continue;
    parent[u] = cn;
    const v = match[u];
    if (v >= 0 && v !== u) parent[v] = cn;
    cn++;
  }
  const tmpA = [], tmpB = [];
  for (let e = 0; e < src.length; e++) {
    let a = parent[src[e]], b = parent[dst[e]];
    if (a === b) continue;
    if (a > b) [a, b] = [b, a];
    tmpA.push(a);
    tmpB.push(b);
  }
  const m = tmpA.length;
  const A = Uint32Array.from(tmpA), B = Uint32Array.from(tmpB);
  const idx = new Uint32Array(m);
  for (let i = 0; i < m; i++) idx[i] = i;
  const byB = radixSortPairs(B, idx, m);
  const keysA = new Uint32Array(m);
  for (let i = 0; i < m; i++) keysA[i] = A[byB[i]];
  const sorted = radixSortPairs(keysA, byB, m);
  const cs = [], cd = [];
  let la = -1, lb = -1;
  for (let i = 0; i < m; i++) {
    const a = A[sorted[i]], b = B[sorted[i]];
    if (a === la && b === lb) continue;
    cs.push(a);
    cd.push(b);
    la = a;
    lb = b;
  }
  return { parent, cn, src: Uint32Array.from(cs), dst: Uint32Array.from(cd) };
}
async function multilevelInit(store, params, opts = {}) {
  const target = opts.targetNodes ?? 2e3;
  const refineMax = opts.refineMaxNodes ?? 3e4;
  const dims = params.dims;
  const N = store.nodeHighWater, F = store.nodes.flags;
  const toIdx = new Int32Array(N).fill(-1);
  const live = [];
  for (let i = 0; i < N; i++) if (!(F[i] & NodeFlag.DEAD)) {
    toIdx[i] = live.length;
    live.push(i);
  }
  const n0 = live.length;
  if (n0 <= target) return false;
  const es = [], ed = [];
  for (let e = 0; e < store.edgeHighWater; e++) {
    if (store.edges.flags[e] & NodeFlag.DEAD) continue;
    const a = toIdx[store.edges.src[e]], b = toIdx[store.edges.dst[e]];
    if (a < 0 || b < 0 || a === b) continue;
    es.push(a);
    ed.push(b);
  }
  const levels = [{ n: n0, src: Uint32Array.from(es), dst: Uint32Array.from(ed) }];
  while (levels[levels.length - 1].n > target && levels.length < 24) {
    if (opts.signal?.cancelled) return false;
    const L = levels[levels.length - 1];
    const c = coarsen(L.n, L.src, L.dst, levels.length);
    if (c.cn > L.n * 0.92) break;
    L.parent = c.parent;
    levels.push({ n: c.cn, src: c.src, dst: c.dst });
    await yieldTask();
  }
  let pos = randomBall(levels[levels.length - 1].n, Math.sqrt(levels[levels.length - 1].n) * params.linkDistance * 0.5, dims);
  pos = relax(levels[levels.length - 1], pos, params, opts.coarseIterations ?? 300);
  await yieldTask();
  for (let l = levels.length - 2; l >= 0; l--) {
    if (opts.signal?.cancelled) return false;
    const L = levels[l];
    const fine = new Float32Array(L.n * 4);
    const jitter = params.linkDistance * 0.35;
    let s = 12345 + l;
    const rnd = () => {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      return (s >>> 0) / 4294967296 - 0.5;
    };
    for (let i = 0; i < L.n; i++) {
      const p = L.parent[i];
      fine[i * 4] = pos[p * 4] + rnd() * jitter;
      fine[i * 4 + 1] = pos[p * 4 + 1] + rnd() * jitter;
      fine[i * 4 + 2] = dims === 3 ? pos[p * 4 + 2] + rnd() * jitter : 0;
    }
    pos = L.n <= refineMax ? relax(L, fine, { ...params, alpha: 0.3 }, 40) : fine;
    await yieldTask();
  }
  const P = store.nodes.position;
  for (let k = 0; k < n0; k++) {
    const i = live[k];
    P[i * 4] = pos[k * 4];
    P[i * 4 + 1] = pos[k * 4 + 1];
    P[i * 4 + 2] = dims === 3 ? pos[k * 4 + 2] : 0;
  }
  store.markDirty("node", "position", 0, N);
  return true;
}
function randomBall(n, r, dims) {
  const p = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    p[i * 4] = (Math.random() - 0.5) * 2 * r;
    p[i * 4 + 1] = (Math.random() - 0.5) * 2 * r;
    p[i * 4 + 2] = dims === 3 ? (Math.random() - 0.5) * 2 * r : 0;
  }
  return p;
}
function relax(L, pos, params, iterations) {
  return relaxImpl(L, pos, params, iterations);
}
function relaxImpl(L, pos, params, iterations) {
  const ids = new Uint32Array(L.n);
  for (let i = 0; i < L.n; i++) ids[i] = i;
  const p3 = new Float32Array(L.n * 3);
  for (let i = 0; i < L.n; i++) {
    p3[i * 3] = pos[i * 4];
    p3[i * 3 + 1] = pos[i * 4 + 1];
    p3[i * 3 + 2] = pos[i * 4 + 2];
  }
  const s = createGraphStore({ dims: params.dims, nodes: { ids, position: p3 }, edges: { source: L.src, target: L.dst, bySlot: true } });
  const f = new ForceCPU(s, { ...params, type: "force", maxNodes: Infinity });
  f.setParams({ alpha: params.alpha });
  f.start();
  for (let i = 0; i < iterations && f.hot; i++) f.tick();
  return s.nodes.position.slice(0, L.n * 4);
}

// ../core/src/layout/cpu.ts
var SKIP = NodeFlag.DEAD;
var FIXED = NodeFlag.PINNED | NodeFlag.DRAGGING;
var ForceCPU = class {
  constructor(store, opts) {
    this.store = store;
    this.opts = opts;
    this.params = resolveParams(opts);
    this.alpha = this.params.alpha;
    this.maxNodes = opts.maxNodes ?? 1e5;
    this.inc = new Incremental(store, opts.incremental, () => this.params);
  }
  store;
  opts;
  params;
  alpha;
  active = false;
  vel = new Float32Array(0);
  order = new Uint32Array(0);
  orderAge = Infinity;
  h = null;
  topo = null;
  stack = new Int32Array(512);
  tmp = new Float64Array(3);
  csrVersion = -1;
  csr = null;
  inc;
  iterations = 0;
  maxNodes;
  get running() {
    return this.active;
  }
  get hot() {
    return this.active && (this.alpha > this.params.alphaMin || this.inc.maxHeat > 1e-3);
  }
  get currentAlpha() {
    return this.alpha;
  }
  initializing = false;
  mlDone = false;
  mlSignal = { cancelled: false };
  start() {
    if (this.opts.multilevel && !this.mlDone && this.store.nodeCount > 5e3 && this.store.nodeHighWater <= this.maxNodes) {
      this.mlDone = true;
      this.initializing = true;
      multilevelInit(this.store, this.params, { signal: this.mlSignal }).then((ok) => {
        this.initializing = false;
        if (this.mlSignal.cancelled) return;
        if (ok) {
          this.alpha = 0.35;
          this.orderAge = Infinity;
          this.vel.fill(0);
        }
        this.active = true;
      });
      return;
    }
    if (this.store.nodeHighWater > this.maxNodes) {
      console.warn(`[topo-graph] CPU layout is capped at ${this.maxNodes} nodes (graph has ${this.store.nodeHighWater}); use WebGPU or precomputed positions.`);
      return;
    }
    this.active = true;
  }
  stop() {
    this.active = false;
  }
  heat(slots, value, hops = 2) {
    this.inc.heat(slots, value, hops);
    if (value > 0 && !this.active && this.store.nodeHighWater <= this.maxNodes) this.active = true;
  }
  relayout(scope) {
    if (scope === "all") {
      this.alpha = Math.max(this.params.alpha, 1);
      this.orderAge = Infinity;
      this.start();
    } else this.heat(scope, 1, 1);
  }
  setParams(p) {
    this.params = { ...this.params, ...p };
    if (p.alpha !== void 0) this.alpha = p.alpha;
  }
  step(budgetMs) {
    if (!this.active || !this.hot) return 0;
    const t0 = performance.now();
    let it = 0;
    do {
      this.tick();
      it++;
    } while (performance.now() - t0 < budgetMs * 0.8 && it < 16 && this.hot);
    return it;
  }
  /** One simulation iteration. */
  tick() {
    const s = this.store, p = this.params;
    const n = s.nodeHighWater;
    if (this.vel.length < s.nodeCapacity * 3) {
      const v = new Float32Array(s.nodeCapacity * 3);
      v.set(this.vel.subarray(0, Math.min(this.vel.length, v.length)));
      this.vel = v;
    }
    this.inc.ensure();
    const P = s.nodes.position, F = s.nodes.flags, M = s.nodes.mass, S = s.nodes.size;
    if (this.orderAge++ > 8 || this.order.length > n) {
      const sorted = mortonSort(P, n, p.dims, (i) => !(F[i] & SKIP));
      this.order = sorted.order;
      this.topo = buildTopology(sorted.codes, sorted.order.length, p.dims);
      this.orderAge = 0;
    }
    const order = this.order, m = order.length;
    if (m === 0) return;
    this.h = buildHierarchy(this.topo, order, P, M, this.h?.cells);
    if (this.csrVersion !== s.adjacency.version) {
      const c = s.adjacency.csr();
      this.csr = { offsets: c.offsets, neighbors: c.neighbors };
      this.csrVersion = s.adjacency.version;
    }
    const csr = this.csr;
    const heat = this.inc.heatValues;
    const theta2 = p.theta * p.theta;
    const V = this.vel;
    const out = this.tmp;
    const deg = (i) => i + 1 < csr.offsets.length ? csr.offsets[i + 1] - csr.offsets[i] : 0;
    for (let q = 0; q < m; q++) {
      const i = order[q];
      if (F[i] & FIXED) continue;
      const a = Math.max(heat[i], this.alpha);
      if (a < 1e-4) continue;
      manyBody(this.h, order, P, M, S, i, p.charge * a, theta2, DIST_MIN2, p.collide * Math.min(1, a * 10), out, this.stack);
      let vx = out[0], vy = out[1], vz = out[2];
      const di = deg(i);
      for (let k = csr.offsets[i], e = csr.offsets[i + 1] ?? k; k < e; k++) {
        const j = csr.neighbors[k];
        if (j === i) continue;
        const dj = deg(j);
        const dx = P[j * 4] - P[i * 4], dy = P[j * 4 + 1] - P[i * 4 + 1], dz = P[j * 4 + 2] - P[i * 4 + 2];
        const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
        const f = (l - p.linkDistance) / l * a * p.linkStrength / Math.max(1, Math.min(di, dj));
        const bias = dj / (di + dj);
        vx += dx * f * bias;
        vy += dy * f * bias;
        vz += dz * f * bias;
      }
      vx -= P[i * 4] * p.gravity * a;
      vy -= P[i * 4 + 1] * p.gravity * a;
      vz -= P[i * 4 + 2] * p.gravity * a;
      V[i * 3] += vx;
      V[i * 3 + 1] += vy;
      V[i * 3 + 2] += vz;
    }
    const decay = 1 - p.velocityDecay;
    const vmax = p.linkDistance * 2;
    let lo = Infinity, hi = -1;
    for (let q = 0; q < m; q++) {
      const i = order[q];
      if (F[i] & FIXED) {
        V[i * 3] = V[i * 3 + 1] = V[i * 3 + 2] = 0;
        continue;
      }
      let vx = V[i * 3] * decay, vy = V[i * 3 + 1] * decay, vz = p.dims === 3 ? V[i * 3 + 2] * decay : 0;
      const sp = Math.hypot(vx, vy, vz);
      if (sp > vmax) {
        vx *= vmax / sp;
        vy *= vmax / sp;
        vz *= vmax / sp;
      }
      V[i * 3] = vx;
      V[i * 3 + 1] = vy;
      V[i * 3 + 2] = vz;
      if (vx === 0 && vy === 0 && vz === 0) continue;
      P[i * 4] += vx;
      P[i * 4 + 1] += vy;
      if (p.dims === 3) P[i * 4 + 2] += vz;
      else P[i * 4 + 2] = 0;
      if (i < lo) lo = i;
      if (i > hi) hi = i;
    }
    if (hi >= lo) s.markDirty("node", "position", lo, hi + 1);
    this.alpha += (p.alphaTarget - this.alpha) * p.alphaDecay;
    if (this.alpha < p.alphaMin && p.alphaTarget < p.alphaMin) this.alpha = 0;
    this.inc.cool(p.alphaDecay);
    this.iterations++;
  }
  dispose() {
    this.active = false;
    this.mlSignal.cancelled = true;
    this.inc.dispose();
  }
};

// ../core/src/layout/wgsl.ts
var LAYOUT_WGSL = (
  /* wgsl */
  `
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
`
);

// ../core/src/layout/gpu.ts
var MAX_LEVELS = 20;
var ForceGPU = class {
  constructor(store, backend, opts) {
    this.store = store;
    this.backend = backend;
    this.opts = opts;
    this.params = resolveParams(opts);
    this.alpha = this.params.alpha;
    this.inc = new Incremental(store, opts.incremental, () => this.params);
    const d = this.device = backend.device;
    this.vel = new GrowableBuffer(d, "layout.vel", 16, Math.max(1, store.nodeCapacity));
    this.heatBuf = new GrowableBuffer(d, "layout.heat", 4, Math.max(1, store.nodeCapacity));
    this.orderBuf = new GrowableBuffer(d, "layout.order", 4, Math.max(1, store.nodeCapacity));
    this.cellBuf = new GrowableBuffer(d, "layout.cells", 48, Math.max(8, Math.ceil(store.nodeCapacity / 3)));
    this.csrOff = new GrowableBuffer(d, "layout.csrOff", 4, store.nodeCapacity + 1);
    this.csrNbr = new GrowableBuffer(d, "layout.csrNbr", 4, Math.max(1, store.edgeCapacity * 2));
    this.infoBuf = new GrowableBuffer(d, "layout.info", 16, Math.max(8, Math.ceil(store.nodeCapacity / 3)));
    this.uniform = d.createBuffer({ label: "layout.params", size: 224, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    for (let l = 0; l < MAX_LEVELS; l++) {
      const b = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(b, 0, new Uint32Array([l, 0, 0, 0]));
      this.levelUniforms.push(b);
    }
    this.createPipelines();
    backend.computeHook = (enc) => this.encode(enc);
  }
  store;
  backend;
  opts;
  params;
  inc;
  alpha;
  active = false;
  device;
  vel;
  heatBuf;
  orderBuf;
  cellBuf;
  csrOff;
  csrNbr;
  infoBuf;
  topo = { info: new Uint32Array(4), count: 1, depthOffset: [0, 1], depthCount: [1], depths: 1 };
  uniform;
  levelUniforms = [];
  pl;
  ready = false;
  bg = null;
  bgKey = "";
  orderLen = 0;
  orderSlots = /* @__PURE__ */ new Set();
  orderHW = 0;
  csrVersion = -1;
  lastReadback = 0;
  readbackBusy = false;
  lastOrderRefresh = 0;
  itersPerFrame = 1;
  pending = 0;
  frameSkip = 0;
  frameCounter = 0;
  storeVersionAtRead = -1;
  iterations = 0;
  async createPipelines() {
    const d = this.device;
    const module = d.createShaderModule({ code: LAYOUT_WGSL, label: "layout" });
    module.getCompilationInfo?.().then((info) => {
      for (const m of info.messages) if (m.type === "error") console.error(`[topo-graph] layout WGSL ${m.lineNum}:${m.linePos} ${m.message}`);
    });
    const mk = (entryPoint) => d.createComputePipelineAsync({ layout: "auto", compute: { module, entryPoint } });
    const [level, forces, integrate] = await Promise.all([mk("buildDepth"), mk("forces"), mk("integrate")]);
    this.pl = { level, forces, integrate };
    this.ready = true;
  }
  get running() {
    return this.active;
  }
  get hot() {
    return this.active && (this.alpha > this.params.alphaMin || this.inc.maxHeat > 1e-3);
  }
  get currentAlpha() {
    return this.alpha;
  }
  /** true while multilevel initialization runs (CPU, chunked) */
  initializing = false;
  mlDone = false;
  mlSignal = { cancelled: false };
  start() {
    if (this.opts.multilevel && !this.mlDone && this.store.nodeCount > 5e3) {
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
  resetVel = false;
  stop() {
    this.active = false;
    this.readback(true);
  }
  heat(slots, value, hops = 2) {
    this.inc.heat(slots, value, hops);
    this.pendingHeat.push(...Array.from(slots));
    this.active = true;
  }
  pendingHeat = [];
  relayout(scope) {
    if (scope === "all") {
      this.alpha = Math.max(this.params.alpha, 1);
      if (this.opts.multilevel) {
        this.mlDone = false;
        this.start();
      } else this.active = true;
    } else this.heat(scope, 1, 1);
  }
  setParams(p) {
    this.params = { ...this.params, ...p };
    if (p.alpha !== void 0) this.alpha = p.alpha;
  }
  /** Called by the view once per frame on the CPU: decide how many iterations to encode. */
  step(budgetMs) {
    if (!this.active || !this.ready || !this.hot) {
      this.pending = 0;
      return 0;
    }
    const ms = this.backend.stats.passMs.layout;
    if (ms !== void 0 && ms > 0) {
      const per = ms / Math.max(1, this.lastEncoded);
      if (per * (this.itersPerFrame + 1) < budgetMs * 0.8 && this.itersPerFrame < 12) this.itersPerFrame++;
      else if (ms > budgetMs && this.itersPerFrame > 1) this.itersPerFrame--;
      this.frameSkip = per > budgetMs * 2 ? Math.min(4, Math.floor(per / budgetMs) - 1) : 0;
    }
    this.frameCounter++;
    this.pending = this.frameSkip && this.frameCounter % (this.frameSkip + 1) !== 0 ? 0 : this.itersPerFrame;
    this.maybeReadback();
    return this.pending;
  }
  lastEncoded = 1;
  /* ---------------------------------------------------------------- sync */
  syncBuffers() {
    const s = this.store, d = this.device;
    const n = s.nodeHighWater;
    let grew = false;
    grew = this.vel.ensure(s.nodeCapacity) || grew;
    grew = this.heatBuf.ensure(s.nodeCapacity) || grew;
    grew = this.orderBuf.ensure(s.nodeCapacity) || grew;
    grew = this.csrOff.ensure(s.nodeCapacity + 1) || grew;
    const now2 = performance.now();
    const F = s.nodes.flags;
    const refreshMs = n > 2e5 ? 2e3 : 400;
    if (this.orderLen === 0 || now2 - this.lastOrderRefresh > refreshMs || n < this.orderHW) {
      const sorted = mortonSort(s.nodes.position, n, this.params.dims, (i) => !(F[i] & NodeFlag.DEAD));
      this.orderBuf.ensure(sorted.order.length);
      if (sorted.order.length) d.queue.writeBuffer(this.orderBuf.buffer, 0, sorted.order);
      this.orderLen = sorted.order.length;
      this.topo = buildTopology(sorted.codes, sorted.order.length, this.params.dims);
      grew = this.infoBuf.ensure(this.topo.count) || grew;
      grew = this.cellBuf.ensure(this.topo.count) || grew;
      d.queue.writeBuffer(this.infoBuf.buffer, 0, this.topo.info);
      this.orderHW = n;
      this.lastOrderRefresh = now2;
    } else if (n > this.orderHW) {
      const extra = [];
      for (let i = this.orderHW; i < n; i++) if (!(F[i] & NodeFlag.DEAD)) extra.push(i);
      if (extra.length) {
        grew = this.orderBuf.ensure(this.orderLen + extra.length) || grew;
        d.queue.writeBuffer(this.orderBuf.buffer, this.orderLen * 4, new Uint32Array(extra));
        this.orderLen += extra.length;
        this.lastOrderRefresh = Math.min(this.lastOrderRefresh, now2 - refreshMs + 100);
      }
      this.orderHW = n;
    }
    if (this.resetVel) {
      d.queue.writeBuffer(this.vel.buffer, 0, new Float32Array(Math.min(this.vel.capacity, s.nodeCapacity) * 4));
      this.resetVel = false;
    }
    if (this.csrVersion !== s.adjacency.version) {
      const c = s.adjacency.csr();
      this.csrOff.ensure(c.offsets.length);
      grew = this.csrNbr.ensure(Math.max(1, c.neighbors.length)) || grew;
      const off = new Uint32Array(Math.max(n + 1, c.offsets.length));
      off.set(c.offsets);
      for (let i = c.offsets.length; i < off.length; i++) off[i] = c.offsets[c.offsets.length - 1] ?? 0;
      d.queue.writeBuffer(this.csrOff.buffer, 0, off);
      if (c.neighbors.length) d.queue.writeBuffer(this.csrNbr.buffer, 0, c.neighbors);
      this.csrVersion = s.adjacency.version;
    }
    if (this.pendingHeat.length) {
      const H = this.inc.heatValues;
      const touched = /* @__PURE__ */ new Set();
      for (const x of this.pendingHeat) touched.add(x);
      const r = this.inc.takeDirty();
      if (r && r.end - r.start < 2e5) {
        for (let i = r.start; i < r.end; i++) if (H[i] > 0) touched.add(i);
      }
      for (const x of touched) if (x >= 0 && x < H.length) d.queue.writeBuffer(this.heatBuf.buffer, x * 4, H, x, 1);
      this.pendingHeat = [];
    }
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
  bindGroups() {
    const g = this.backend.gpuBuffers;
    const key = [g.generation, this.vel.generation, this.heatBuf.generation, this.orderBuf.generation, this.cellBuf.generation, this.csrOff.generation, this.csrNbr.generation, this.infoBuf.generation].join(",");
    if (this.bg && key === this.bgKey) return this.bg;
    const d = this.device;
    const all = {
      0: this.uniform,
      1: g.pos,
      2: g.nattr,
      3: this.vel.buffer,
      4: this.heatBuf.buffer,
      5: this.orderBuf.buffer,
      6: this.cellBuf.buffer,
      7: this.csrOff.buffer,
      8: this.csrNbr.buffer,
      9: this.infoBuf.buffer
    };
    const used = { level: [0, 1, 2, 5, 6, 9], forces: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], integrate: [0, 1, 2, 3, 4] };
    const main = /* @__PURE__ */ new Map();
    for (const [name, pl] of Object.entries(this.pl)) {
      main.set(
        pl,
        d.createBindGroup({ layout: pl.getBindGroupLayout(0), entries: used[name].map((b) => ({ binding: b, resource: { buffer: all[b] } })) })
      );
    }
    const level = this.levelUniforms.map((b) => d.createBindGroup({ layout: this.pl.level.getBindGroupLayout(1), entries: [{ binding: 0, resource: { buffer: b } }] }));
    this.bg = { main, level };
    this.bgKey = key;
    return this.bg;
  }
  /* --------------------------------------------------------------- encode */
  encode(enc) {
    if (!this.ready || this.pending <= 0 || !this.active) return;
    this.syncBuffers();
    const bg = this.bindGroups();
    const T = this.topo;
    const groups = (n) => {
      const g = Math.ceil(n / 64);
      return [Math.min(g, 65535), Math.ceil(g / 65535)];
    };
    const pass = enc.beginComputePass({ label: "layout", ...this.backend.layoutTimestampWrites() });
    const iters = this.pending;
    for (let it = 0; it < iters; it++) {
      pass.setPipeline(this.pl.level);
      pass.setBindGroup(0, bg.main.get(this.pl.level));
      for (let l = Math.min(MAX_LEVELS, T.depths) - 1; l >= 0; l--) {
        pass.setBindGroup(1, bg.level[l]);
        pass.dispatchWorkgroups(...groups(T.depthCount[l]));
      }
      pass.setPipeline(this.pl.forces);
      pass.setBindGroup(0, bg.main.get(this.pl.forces));
      pass.dispatchWorkgroups(...groups(this.orderLen));
      pass.setPipeline(this.pl.integrate);
      pass.setBindGroup(0, bg.main.get(this.pl.integrate));
      pass.dispatchWorkgroups(...groups(this.store.nodeHighWater));
      const p = this.params;
      this.alpha += (p.alphaTarget - this.alpha) * p.alphaDecay;
      if (this.alpha < p.alphaMin && p.alphaTarget < p.alphaMin) this.alpha = 0;
      this.inc.cool(p.alphaDecay, false);
      this.iterations++;
    }
    pass.end();
    this.lastEncoded = iters;
    this.pending = 0;
  }
  /* ------------------------------------------------------------ readback */
  maybeReadback() {
    const interval = this.store.nodeHighWater > 2e5 ? 2e3 : 500;
    if (performance.now() - this.lastReadback > interval) this.readback(false);
  }
  /** Mirror GPU positions into the CPU store (no dirty marks: GPU is already up to date). */
  readback(force) {
    if (this.readbackBusy && !force) return;
    this.readbackBusy = true;
    this.lastReadback = performance.now();
    this.storeVersionAtRead = this.store.version;
    this.backend.readPositions().then((p) => {
      this.readbackBusy = false;
      if (!p) return;
      if (this.store.version !== this.storeVersionAtRead) return;
      const P = this.store.nodes.position, F = this.store.nodes.flags;
      const n = Math.min(p.length / 4, this.store.nodeHighWater);
      for (let i = 0; i < n; i++) {
        if (F[i] & (NodeFlag.DRAGGING | NodeFlag.DEAD)) continue;
        P[i * 4] = p[i * 4];
        P[i * 4 + 1] = p[i * 4 + 1];
        P[i * 4 + 2] = p[i * 4 + 2];
      }
    }).catch(() => this.readbackBusy = false);
  }
  dispose() {
    this.active = false;
    this.mlSignal.cancelled = true;
    if (this.backend.computeHook) this.backend.computeHook = void 0;
    this.inc.dispose();
    for (const b of [this.vel, this.heatBuf, this.orderBuf, this.cellBuf, this.csrOff, this.csrNbr, this.infoBuf]) b.destroy();
    this.uniform.destroy();
    for (const b of this.levelUniforms) b.destroy();
  }
};

// ../core/src/layout/index.ts
function createLayout(store, options, gpu) {
  const want = options.backend ?? "auto";
  const b = gpu?.backend;
  if (want !== "cpu" && b && b.kind === "webgpu") return new ForceGPU(store, b, options);
  if (want === "gpu") console.warn("[topo-graph] GPU layout needs WebGPU; falling back to CPU layout");
  return new ForceCPU(store, options);
}

// ../react/src/controlled.ts
import { useEffect, useRef, useState } from "react";
function applyNodeChanges(changes, nodes) {
  let out = nodes;
  const byId = new Map(nodes.map((n, i) => [n.id, i]));
  for (const c of changes) {
    if (c.type === "add") {
      if (!byId.has(c.item.id)) {
        out = out === nodes ? [...nodes] : out;
        byId.set(c.item.id, out.length);
        out.push(c.item);
      }
    } else if (c.type === "remove") {
      out = out.filter((n) => n.id !== c.id);
      byId.clear();
      out.forEach((n, i) => byId.set(n.id, i));
    } else {
      const i = byId.get(c.id);
      if (i === void 0) continue;
      out = out === nodes ? [...nodes] : out;
      out[i] = c.type === "position" ? { ...out[i], position: c.position } : { ...out[i], selected: c.selected };
    }
  }
  return out;
}
function applyEdgeChanges(changes, edges) {
  let out = edges;
  for (const c of changes) {
    if (c.type === "add") out = out.some((e) => e.id === c.item.id) ? out : [...out, c.item];
    else out = out.filter((e) => e.id !== c.id);
  }
  return out;
}
var edgeSeq = 0;
function addEdge(c, edges) {
  const id = "id" in c && c.id ? c.id : `e-${c.source}-${c.target}-${edgeSeq++}`;
  if (edges.some((e) => e.source === c.source && e.target === c.target)) return edges;
  return [...edges, { ...c, id }];
}
var DEFAULT_EDGE_COLOR = 4289366118;
var pos3 = (n) => [n.position.x, n.position.y, n.position.z ?? 0];
function controlledCommands(store, pn, pe, nodes, edges) {
  const nextN = new Map(nodes.map((n) => [n.id, n]));
  const nextE = new Map(edges.map((e) => [e.id, e]));
  const addN = nodes.filter((n) => !pn.has(n.id) && store.slotOf(n.id) < 0);
  const remN = [...pn.keys()].filter((id) => !nextN.has(id) && store.slotOf(id) >= 0);
  const moved = nodes.filter((n) => {
    const o = pn.get(n.id);
    if (!o || o === n) return false;
    const [ox, oy, oz] = pos3(o), [nx, ny, nz] = pos3(n);
    if (ox === nx && oy === ny && oz === nz) return false;
    const s = store.slotOf(n.id);
    if (s < 0) return false;
    const P = store.nodes.position;
    const [x, y, z] = pos3(n);
    return P[s * 4] !== x || P[s * 4 + 1] !== y || P[s * 4 + 2] !== z;
  });
  const nodeAttr = (col2) => {
    const ids = [], values = [];
    for (const n of nodes) {
      const o = pn.get(n.id);
      if (!o || o === n || store.slotOf(n.id) < 0) continue;
      const a = col2 === "label" ? o.data?.label : o[col2], b = col2 === "label" ? n.data?.label : n[col2];
      if (a === b) continue;
      ids.push(n.id);
      values.push(col2 === "color" ? parseColor(n.color ?? "#4C9AFF") : col2 === "size" ? n.size ?? 1 : n.data?.label ?? n.id);
    }
    return ids.length ? [{ type: "setAttrs", target: "node", column: col2, ids, values }] : [];
  };
  const edgeAttr = (col2) => {
    const ids = [], values = [];
    for (const e of edges) {
      const o = pe.get(e.id);
      if (!o || o === e || o[col2] === e[col2] || e[col2] === void 0 || store.edgeSlotOf(e.id) < 0) continue;
      ids.push(e.id);
      values.push(col2 === "color" ? parseColor(e.color) : e.width);
    }
    return ids.length ? [{ type: "setAttrs", target: "edge", column: col2, ids, values }] : [];
  };
  const addE = edges.filter((e) => !pe.has(e.id) && store.edgeSlotOf(e.id) < 0);
  const remE = [...pe.keys()].filter((id) => !nextE.has(id) && store.edgeSlotOf(id) >= 0);
  const cmds = [];
  if (remE.length || remN.length) cmds.push({ type: "remove", nodeIds: remN, edgeIds: remE });
  if (addN.length)
    cmds.push({
      type: "addNodes",
      ids: addN.map((n) => n.id),
      position: Float32Array.from(addN.flatMap((n) => pos3(n))),
      color: Uint32Array.from(addN.map((n) => parseColor(n.color ?? "#4C9AFF"))),
      size: Float32Array.from(addN.map((n) => n.size ?? 1)),
      attrs: { label: addN.map((n) => n.data?.label ?? n.id) }
    });
  if (moved.length) cmds.push({ type: "move", ids: moved.map((n) => n.id), positions: Float32Array.from(moved.flatMap((n) => pos3(n))) });
  if (addE.length)
    cmds.push({
      type: "addEdges",
      ids: addE.map((e) => e.id),
      source: addE.map((e) => e.source),
      target: addE.map((e) => e.target),
      directed: addE.some((e) => e.directed),
      ...addE.some((e) => e.color !== void 0) && {
        color: Uint32Array.from(addE.map((e) => e.color !== void 0 ? parseColor(e.color) : DEFAULT_EDGE_COLOR))
      },
      ...addE.some((e) => e.width !== void 0) && { width: Float32Array.from(addE.map((e) => e.width ?? 1)) }
    });
  cmds.push(...nodeAttr("color"), ...nodeAttr("size"), ...nodeAttr("label"), ...edgeAttr("color"), ...edgeAttr("width"));
  return cmds;
}
function useControlledStore(p) {
  const controlled = p.nodes !== void 0;
  const [store] = useState(() => controlled ? createGraphStore({ dims: 3 }) : void 0);
  const prev = useRef({ nodes: /* @__PURE__ */ new Map(), edges: /* @__PURE__ */ new Map() });
  const cb = useRef(p);
  cb.current = p;
  const applying = useRef(false);
  if (controlled && p.nodes.length > 1e4 && typeof console !== "undefined") {
    console.warn("[topo-graph] controlled mode with > 10k nodes copies arrays on every edit; use createGraphStore + useGraphChanges instead.");
  }
  useEffect(() => {
    if (!store || !p.nodes) return;
    const nodes = p.nodes, edges = p.edges ?? [];
    const pn = prev.current.nodes, pe = prev.current.edges;
    const nextN = new Map(nodes.map((n) => [n.id, n]));
    const nextE = new Map(edges.map((e) => [e.id, e]));
    applying.current = true;
    try {
      const cmds = controlledCommands(store, pn, pe, nodes, edges);
      if (cmds.length) {
        store.apply(cmds);
        if (pn.size === 0) store.history.clear();
      }
    } finally {
      applying.current = false;
    }
    prev.current = { nodes: nextN, edges: nextE };
  }, [store, p.nodes, p.edges]);
  useEffect(() => {
    if (!store) return;
    return store.onChange((batch) => {
      if (applying.current) return;
      const nc = [], ec = [];
      const P = store.nodes.position;
      for (const op of batch.ops) {
        if (op.type === "addNodes")
          for (const id of op.ids) {
            const s = store.slotOf(id);
            nc.push({ type: "add", item: { id: String(id), position: { x: P[s * 4], y: P[s * 4 + 1], z: P[s * 4 + 2] } } });
          }
        else if (op.type === "move")
          for (const id of op.ids) {
            const s = store.slotOf(id);
            nc.push({ type: "position", id: String(id), position: { x: P[s * 4], y: P[s * 4 + 1], z: P[s * 4 + 2] } });
          }
        else if (op.type === "remove") {
          for (const id of op.nodeIds) nc.push({ type: "remove", id: String(id) });
          for (const id of op.edgeIds) ec.push({ type: "remove", id: String(id) });
        } else if (op.type === "addEdges")
          for (const id of op.ids) {
            const e = store.edgeSlotOf(id);
            const source = String(store.idOf(store.edges.src[e])), target = String(store.idOf(store.edges.dst[e]));
            if (cb.current.onConnect) cb.current.onConnect({ source, target });
            else ec.push({ type: "add", item: { id: String(id), source, target } });
          }
      }
      for (const c of nc) {
        if (c.type === "add") prev.current.nodes.set(c.item.id, c.item);
        if (c.type === "remove") prev.current.nodes.delete(c.id);
      }
      for (const c of ec) {
        if (c.type === "add") prev.current.edges.set(c.item.id, c.item);
        if (c.type === "remove") prev.current.edges.delete(c.id);
      }
      if (nc.length) cb.current.onNodesChange?.(nc);
      if (ec.length) cb.current.onEdgesChange?.(ec);
    });
  }, [store]);
  return store;
}

// ../react/src/overlay.tsx
import { useEffect as useEffect2, useRef as useRef2, useState as useState2 } from "react";
import { jsx } from "react/jsx-runtime";
function OverlayLayer({ view, options }) {
  const [members, setMembers] = useState2([]);
  const els = useRef2(/* @__PURE__ */ new Map());
  const optsRef = useRef2(options);
  optsRef.current = options;
  useEffect2(() => {
    let last = 0;
    let key = "";
    const off = view.events.on("frame", () => {
      const o = optsRef.current;
      const max = o.max ?? 200;
      const minR = o.minRadiusPx ?? 18;
      const store = view.store;
      const cam = view.camera;
      const m = cam.matrices();
      const P = store.nodes.position, S = store.nodes.size, F = store.nodes.flags;
      const wpp = cam.worldPerPixel();
      const scale = view.settings.sizeScale;
      const proj = (slot) => {
        const p = cam.project([P[slot * 4], P[slot * 4 + 1], P[slot * 4 + 2]], m);
        const r = S[slot] * scale / wpp / (m.ortho ? 1 : Math.max(p[3], 1e-6) / cam.state.distance);
        return { x: p[0], y: p[1], z: p[2], w: p[3], r };
      };
      const t = performance.now();
      if (t - last > 150) {
        last = t;
        const cand = [];
        const consider = (slot, pri) => {
          if (F[slot] & (NodeFlag.DEAD | NodeFlag.HIDDEN)) return;
          const p = proj(slot);
          if (p.w <= 0 || p.x < -p.r || p.y < -p.r || p.x > cam.width + p.r || p.y > cam.height + p.r) return;
          if (p.r < minR && pri === 0) return;
          cand.push({ slot, r: p.r, pri });
        };
        for (const s of view.selectedNodes) consider(s, 2);
        const n = store.nodeHighWater;
        const step = Math.max(1, Math.floor(n / 2e5));
        for (let i = 0; i < n; i += step) {
          if (F[i] & NodeFlag.PINNED) consider(i, 1);
          else if (!view.selectedNodes.has(i)) consider(i, 0);
        }
        cand.sort((a, b) => b.pri - a.pri || b.r - a.r);
        const chosen = cand.slice(0, max);
        const k = chosen.map((c) => c.slot).join(",");
        if (k !== key) {
          key = k;
          setMembers(chosen.map((c) => ({ id: store.idOf(c.slot), slot: c.slot, radiusPx: c.r })));
        }
      }
      for (const [slot, el] of els.current) {
        const p = proj(slot);
        const visible = p.w > 0 && p.r >= (optsRef.current.minRadiusPx ?? 18) * 0.6;
        el.style.opacity = visible ? "1" : "0";
        const s = Math.max(0.25, Math.min(3, p.r / 40));
        el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) translate(-50%, -50%) scale(${s})`;
        el.style.zIndex = String(Math.round((1 - p.z) * 1e6));
      }
    });
    return off;
  }, [view]);
  return /* @__PURE__ */ jsx("div", { style: { position: "absolute", inset: 0, pointerEvents: "none", overflow: "hidden" }, children: members.map((m) => /* @__PURE__ */ jsx(
    "div",
    {
      ref: (el) => {
        if (el) els.current.set(m.slot, el);
        else els.current.delete(m.slot);
      },
      style: { position: "absolute", left: 0, top: 0, willChange: "transform", transition: "opacity 150ms", pointerEvents: "auto" },
      children: options.render(m)
    },
    String(m.id)
  )) });
}

// ../react/src/GraphCanvas.tsx
import { jsx as jsx2, jsxs } from "react/jsx-runtime";
var isApi = (x) => !!x && typeof x._bind === "function";
function GraphCanvas(props) {
  const hostRef = useRef3(null);
  const canvasRef = useRef3(null);
  const [view, setView] = useState3(null);
  const [error, setError] = useState3(null);
  const propsRef = useRef3(props);
  propsRef.current = props;
  const controlledStore = useControlledStore(props);
  const store = props.store ?? controlledStore;
  useEffect3(() => {
    const canvas = canvasRef.current;
    if (!canvas || !store) return;
    let disposed = false;
    let v = null;
    const p = propsRef.current;
    if (p.renderInWorker && typeof console !== "undefined") console.info("[topo-graph] renderInWorker: running on the main thread with a time-sliced scheduler");
    GraphView.create(canvas, store, toOptions(p)).then((created) => {
      if (disposed) {
        created.dispose();
        return;
      }
      v = created;
      setView(created);
    }).catch((e) => {
      if (disposed) return;
      setError(e.message);
      propsRef.current.onError?.(e);
    });
    return () => {
      disposed = true;
      v?.dispose();
      setView(null);
    };
  }, [store, props.backend]);
  useEffect3(() => {
    if (!view) return;
    const p = propsRef.current;
    const api = isApi(p.apiRef) ? p.apiRef : createGraphApi(view);
    api._bind(view);
    if (p.apiRef && !isApi(p.apiRef)) p.apiRef.current = api;
    const ev = view.events;
    const fwd = (name) => (e) => propsRef.current[name]?.(e);
    const offs = [
      ev.on("nodeClick", fwd("onNodeClick")),
      ev.on("nodeDoubleClick", fwd("onNodeDoubleClick")),
      ev.on("nodeContextMenu", fwd("onNodeContextMenu")),
      ev.on("edgeClick", fwd("onEdgeClick")),
      ev.on("edgeContextMenu", fwd("onEdgeContextMenu")),
      ev.on("backgroundClick", fwd("onBackgroundClick")),
      ev.on("hover", fwd("onHover")),
      ev.on("selectionChange", fwd("onSelectionChange")),
      ev.on("fallback", (e) => propsRef.current.onFallback?.(e.reason))
    ];
    p.onReady?.(api);
    return () => {
      for (const o of offs) o();
      api._bind(null);
    };
  }, [view]);
  const { mode, quality, nodeStyle, edgeStyle, labels, highlight, editing, background, accent, layout } = props;
  useLayoutEffect(() => {
    if (!view) return;
    view.setOptions({ quality, nodeStyle, edgeStyle, labels, highlight, editing, background, accent });
  }, [view, quality, nodeStyle, edgeStyle, labels, highlight, editing, background, accent]);
  useLayoutEffect(() => {
    if (view && mode && view.camera.mode !== mode) view.setMode(mode);
  }, [view, mode]);
  const layoutKey = layout ? JSON.stringify(layout) : "none";
  useEffect3(() => {
    if (!view) return;
    if (layout && layout.type !== "none") view.setLayout(layout);
    else if (view.layout) view.setLayout({ type: "none" });
  }, [view, layoutKey]);
  return /* @__PURE__ */ jsxs("div", { ref: hostRef, className: props.className, style: { position: "relative", width: "100%", height: "100%", overflow: "hidden", ...props.style }, children: [
    /* @__PURE__ */ jsx2("canvas", { ref: canvasRef, style: { width: "100%", height: "100%", display: "block" } }),
    view && props.overlay && createPortal(/* @__PURE__ */ jsx2(OverlayLayer, { view, options: props.overlay }), hostRef.current),
    error && /* @__PURE__ */ jsx2("div", { style: { position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", font: "14px system-ui", color: "#888" }, children: "This graph needs WebGPU or WebGL2, which this browser does not provide." }),
    props.children
  ] });
}
function toOptions(p) {
  const createLayout2 = createLayout;
  return {
    mode: p.mode,
    quality: p.quality ?? "auto",
    backend: p.backend,
    nodeStyle: p.nodeStyle,
    edgeStyle: p.edgeStyle,
    labels: p.labels,
    highlight: p.highlight,
    editing: p.editing,
    background: p.background,
    accent: p.accent,
    layout: p.layout,
    createLayout: createLayout2,
    onError: (e) => p.onError?.(e),
    onFallback: (r) => p.onFallback?.(r)
  };
}

// ../react/src/hooks.ts
import { useEffect as useEffect4, useRef as useRef4, useState as useState4, useSyncExternalStore } from "react";
function useGraphApi() {
  const [api] = useState4(() => createGraphApi(null));
  return api;
}
function useGraphChanges(store, cb) {
  const ref = useRef4(cb);
  ref.current = cb;
  useEffect4(() => {
    if (!store) return;
    return store.onChange((b) => ref.current(b));
  }, [store]);
}
function useHistory(store) {
  const subscribe = (fn) => store ? store.history.subscribe(fn) : () => {
  };
  const canUndo = useSyncExternalStore(subscribe, () => !!store?.history.canUndo, () => false);
  const canRedo = useSyncExternalStore(subscribe, () => !!store?.history.canRedo, () => false);
  return { canUndo, canRedo, undo: () => store?.history.undo(), redo: () => store?.history.redo() };
}
function useViewEvent(api, event, get, initial) {
  const cache = useRef4(initial);
  const [, force] = useState4(0);
  useEffect4(() => {
    let off;
    let raf = 0;
    const attach = () => {
      const v = api.view;
      if (!v) {
        raf = requestAnimationFrame(attach);
        return;
      }
      cache.current = get();
      force((x) => x + 1);
      off = v.events.on(event, () => {
        cache.current = get();
        force((x) => x + 1);
      });
    };
    attach();
    return () => {
      cancelAnimationFrame(raf);
      off?.();
    };
  }, [api, event]);
  return cache.current;
}
function useSelection(api) {
  return useViewEvent(api, "selectionChange", () => api.view?.selection() ?? { nodes: [], edges: [] }, { nodes: [], edges: [] });
}
function useHovered(api) {
  const [h, setH] = useState4(null);
  useEffect4(() => {
    let off;
    let raf = 0;
    const attach = () => {
      if (!api.view) {
        raf = requestAnimationFrame(attach);
        return;
      }
      off = api.view.events.on("hover", (e) => setH(e.kind === "none" ? null : e));
    };
    attach();
    return () => {
      cancelAnimationFrame(raf);
      off?.();
    };
  }, [api]);
  return h;
}
function useCamera(api) {
  const [s, setS] = useState4(null);
  useEffect4(() => {
    let off;
    let raf = 0, pending = false;
    const attach = () => {
      const v = api.view;
      if (!v) {
        raf = requestAnimationFrame(attach);
        return;
      }
      setS(v.camera.serialize());
      off = v.camera.subscribe(() => {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => {
          pending = false;
          setS(v.camera.serialize());
        });
      });
    };
    attach();
    return () => {
      cancelAnimationFrame(raf);
      off?.();
    };
  }, [api]);
  return s;
}
export {
  Camera,
  DeltaAdjacency,
  EdgeFlag,
  GraphCanvas,
  GraphView,
  HEAT_MASK,
  HEAT_SHIFT,
  NodeFlag,
  OverlayLayer,
  PALETTE,
  PICK_EDGE_BIT,
  PICK_NONE,
  QUALITY_PRESETS,
  QualityGovernor,
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  applyStyle,
  barabasiAlbert,
  createBackend,
  createGraphApi,
  createGraphStore,
  defaultSettings,
  defineGraphCanvasElement,
  exportSVG,
  graphStoreFromArrow,
  grid3d,
  mat4,
  mount,
  packColor,
  parseColor,
  randomGeometric,
  rgg,
  rmat,
  useCamera,
  useGraphApi,
  useGraphChanges,
  useHistory,
  useHovered,
  useSelection,
  vec3
};
