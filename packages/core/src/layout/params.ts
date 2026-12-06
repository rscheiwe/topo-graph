import type { ForceParams, LayoutOptions } from '../types';

/** d3-force semantics; charge/link defaults tuned for graphs with node radius ~1 and edge length ~30. */
export const DEFAULT_FORCE: ForceParams = {
  dims: 3,
  alpha: 1,
  alphaMin: 0.001,
  alphaDecay: 0.0228,
  alphaTarget: 0,
  velocityDecay: 0.4,
  theta: 0.8,
  charge: -30,
  linkDistance: 30,
  linkStrength: 1,
  centerStrength: 1,
  gravity: 0.004,
  collide: 1,
};

export function resolveParams(o: LayoutOptions): ForceParams {
  const p: ForceParams = { ...DEFAULT_FORCE };
  for (const k of Object.keys(DEFAULT_FORCE) as (keyof ForceParams)[]) {
    const v = (o as unknown as Record<string, unknown>)[k];
    if (typeof v === 'number') (p as unknown as Record<string, number>)[k] = v;
  }
  if (o.dims) p.dims = o.dims;
  return p;
}

/** Bodies per BVH leaf and branching factor of internal levels. */
export const LEAF = 8;
export const BRANCH = 8;
/** Min squared distance for many-body (avoids singularities). */
export const DIST_MIN2 = 1;
