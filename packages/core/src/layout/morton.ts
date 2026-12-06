/** Morton (Z-order) keys and an LSD radix sort over uint32 keys. */

function part1by1(x: number) {
  x &= 0xffff;
  x = (x | (x << 8)) & 0x00ff00ff;
  x = (x | (x << 4)) & 0x0f0f0f0f;
  x = (x | (x << 2)) & 0x33333333;
  x = (x | (x << 1)) & 0x55555555;
  return x >>> 0;
}

function part1by2(x: number) {
  x &= 0x3ff;
  x = (x | (x << 16)) & 0x030000ff;
  x = (x | (x << 8)) & 0x0300f00f;
  x = (x | (x << 4)) & 0x030c30c3;
  x = (x | (x << 2)) & 0x09249249;
  return x >>> 0;
}

/** 2D: 16 bits per axis. Inputs normalized to [0,1). */
export function morton2(x: number, y: number): number {
  const q = (v: number) => Math.max(0, Math.min(65535, Math.floor(v * 65536)));
  return (part1by1(q(x)) | (part1by1(q(y)) << 1)) >>> 0;
}

/** 3D: 10 bits per axis. Inputs normalized to [0,1). */
export function morton3(x: number, y: number, z: number): number {
  const q = (v: number) => Math.max(0, Math.min(1023, Math.floor(v * 1024)));
  return (part1by2(q(x)) | (part1by2(q(y)) << 1) | (part1by2(q(z)) << 2)) >>> 0;
}

/**
 * Sort `values` by `keys` (both length n) with a 4-pass 8-bit LSD radix sort. Stable. O(n).
 * Returns the sorted values (a new array); keys are sorted alongside into `keysOut` if given.
 */
export function radixSortPairs(keys: Uint32Array, values: Uint32Array, n = keys.length, keysOut?: Uint32Array): Uint32Array<ArrayBuffer> {
  let k0 = new Uint32Array(keys.subarray(0, n)), v0 = new Uint32Array(values.subarray(0, n));
  let k1 = new Uint32Array(n), v1 = new Uint32Array(n);
  const count = new Uint32Array(256);
  for (let shift = 0; shift < 32; shift += 8) {
    count.fill(0);
    for (let i = 0; i < n; i++) count[(k0[i] >>> shift) & 255]++;
    let sum = 0;
    for (let b = 0; b < 256; b++) {
      const c = count[b];
      count[b] = sum;
      sum += c;
    }
    for (let i = 0; i < n; i++) {
      const b = (k0[i] >>> shift) & 255;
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

/**
 * Morton order of live slots. `pos` is stride 4. Returns slots sorted along the Z-curve
 * (dead / excluded slots dropped).
 */
export function mortonOrder(pos: Float32Array, n: number, dims: 2 | 3, include: (slot: number) => boolean): Uint32Array<ArrayBuffer> {
  return mortonSort(pos, n, dims, include).order;
}

/** Morton-sorted live slots plus their sorted codes (for octree topology). */
export function mortonSort(pos: Float32Array, n: number, dims: 2 | 3, include: (slot: number) => boolean): { order: Uint32Array<ArrayBuffer>; codes: Uint32Array<ArrayBuffer> } {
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
