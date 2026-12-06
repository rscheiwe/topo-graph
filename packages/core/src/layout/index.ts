import type { RenderBackend } from '../render/backend';
import type { GraphStore, LayoutEngine, LayoutOptions } from '../types';
import type { WebGPUBackend } from '../gpu/webgpu/backend';
import { ForceCPU } from './cpu';
import { ForceGPU } from './gpu';

export { ForceCPU } from './cpu';
export { ForceGPU } from './gpu';
export { Incremental } from './incremental';
export { buildHierarchy, buildTopology, manyBody, CELL, type Topology, type Hierarchy } from './bvh';
export { morton2, morton3, mortonOrder, mortonSort, radixSortPairs } from './morton';
export { DEFAULT_FORCE, resolveParams } from './params';

/**
 * Pick the layout engine: WebGPU compute when the renderer runs on WebGPU (and backend != 'cpu'),
 * otherwise the CPU Barnes-Hut engine (time-sliced, capped at 100k nodes).
 */
export function createLayout(store: GraphStore, options: LayoutOptions, gpu?: { backend: RenderBackend }): LayoutEngine {
  const want = options.backend ?? 'auto';
  const b = gpu?.backend;
  if (want !== 'cpu' && b && b.kind === 'webgpu') return new ForceGPU(store, b as WebGPUBackend, options);
  if (want === 'gpu') console.warn('[topo-graph] GPU layout needs WebGPU; falling back to CPU layout');
  return new ForceCPU(store, options);
}
