import { LEAF } from './params';

/**
 * Linear octree (quadtree in 2D) over Morton-sorted bodies.
 *
 * Topology is built on the CPU from sorted Morton codes by prefix splitting (each cell = a run of
 * bodies sharing a code prefix, so cells are compact and nested like a real octree). It is refreshed
 * whenever the Morton order is refreshed. Centers of mass and bounding boxes are recomputed from the
 * current positions every iteration (bottom-up by depth), so forces stay exact while the order ages.
 *
 * Cells are numbered depth by depth (root = 0); children of a cell are contiguous at depth d+1.
 * info (4 x u32 per cell): isLeaf, start, end, depth — start/end index the order array for leaves,
 * the cell array for internal cells.
 * data (CELL floats per cell): comX, comY, comZ, mass, minX, minY, minZ, maxX, maxY, maxZ.
 */
export const CELL = 10;

export interface Topology {
  info: Uint32Array;
  count: number;
  depthOffset: number[];
  depthCount: number[];
  depths: number;
}

export interface Hierarchy {
  topo: Topology;
  cells: Float32Array;
}

/** Build tree topology from sorted Morton codes (bitsPerLevel 3 in 3D, 2 in 2D). */
export function buildTopology(codes: Uint32Array, m: number, dims: 2 | 3): Topology {
  const bpl = dims === 3 ? 3 : 2;
  const maxDepth = dims === 3 ? 10 : 16;
  const topBit = bpl * maxDepth; // 30 or 32
  // BFS by depth: each depth holds ranges [start, end) of the order array
  let cur: number[] = m > 0 ? [0, m] : [0, 0];
  const levels: { ranges: number[]; leaf: boolean[]; childStart: number[]; childEnd: number[] }[] = [];
  for (let d = 0; d <= maxDepth && cur.length; d++) {
    const ranges = cur;
    const leaf: boolean[] = [];
    const childStart: number[] = [];
    const childEnd: number[] = [];
    const next: number[] = [];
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
      // split by the next bpl bits (codes are sorted, so groups are contiguous)
      let a = s;
      while (a < e) {
        const key = (codes[a] >>> shift) & ((1 << bpl) - 1);
        let b = a + 1;
        while (b < e && ((codes[b] >>> shift) & ((1 << bpl) - 1)) === key) b++;
        next.push(a, b);
        a = b;
      }
      childEnd.push(next.length / 2);
    }
    levels.push({ ranges, leaf, childStart, childEnd });
    cur = next;
  }
  const depthOffset: number[] = [];
  const depthCount: number[] = [];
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

/** Recompute mass / center of mass / bounds bottom-up (CPU reference of the WGSL kernel). */
export function buildHierarchy(topo: Topology, order: Uint32Array, pos: Float32Array, mass: Float32Array, out?: Float32Array): Hierarchy {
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
          mx += x * w; my += y * w; mz += z * w; ms += w;
          if (x < x0) x0 = x; if (y < y0) y0 = y; if (z < z0) z0 = z;
          if (x > x1) x1 = x; if (y > y1) y1 = y; if (z > z1) z1 = z;
        }
      } else {
        for (let k = s; k < e; k++) {
          const o = k * CELL;
          const w = cells[o + 3];
          if (w <= 0) continue;
          mx += cells[o] * w; my += cells[o + 1] * w; mz += cells[o + 2] * w; ms += w;
          x0 = Math.min(x0, cells[o + 4]); y0 = Math.min(y0, cells[o + 5]); z0 = Math.min(z0, cells[o + 6]);
          x1 = Math.max(x1, cells[o + 7]); y1 = Math.max(y1, cells[o + 8]); z1 = Math.max(z1, cells[o + 9]);
        }
      }
      const o = c * CELL;
      cells[o] = ms > 0 ? mx / ms : 0;
      cells[o + 1] = ms > 0 ? my / ms : 0;
      cells[o + 2] = ms > 0 ? mz / ms : 0;
      cells[o + 3] = ms;
      cells[o + 4] = x0; cells[o + 5] = y0; cells[o + 6] = z0;
      cells[o + 7] = x1; cells[o + 8] = y1; cells[o + 9] = z1;
    }
  }
  return { topo, cells };
}

/**
 * Barnes-Hut many-body force on body i (d3 semantics: v += d * strength * alpha * m / |d|^2),
 * plus soft collision against exact neighbours. Result in out[0..2].
 */
export function manyBody(
  h: Hierarchy,
  order: Uint32Array,
  pos: Float32Array,
  mass: Float32Array,
  size: Float32Array,
  i: number,
  strengthAlpha: number,
  theta2: number,
  distMin2: number,
  collide: number,
  out: Float64Array,
  stack: Int32Array,
) {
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
      const k = (strengthAlpha * w) / Math.max(d2, distMin2);
      fx += dx * k; fy += dy * k; fz += dz * k;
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
          ex = ((i * 7919 + j) % 13) * 1e-3 - 6e-3;
          ey = ((i * 104729 + j) % 17) * 1e-3 - 8e-3;
          e2 = ex * ex + ey * ey;
        }
        const k = (strengthAlpha * (mass[j] || 1)) / Math.max(e2, distMin2);
        fx += ex * k; fy += ey * k; fz += ez * k;
        if (collide > 0) {
          const rr = (ri + size[j]) * 1.05;
          if (e2 < rr * rr) {
            const d = Math.sqrt(e2) || 1e-6;
            const push = ((rr - d) / d) * 0.5 * collide;
            fx -= ex * push; fy -= ey * push; fz -= ez * push;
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
