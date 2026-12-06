# Layouts and data ingest

## Precomputed positions (first-class)

```ts
const store = createGraphStore({ nodes: { ids, position /* stride 3 */ }, edges: { source, target, bySlot: true } });
<GraphCanvas store={store} layout={{ type: 'none' }} />
```

Positions from UMAP, t-SNE, Graphviz `sfdp` or any offline tool render immediately. Switch to `{ type: 'force' }` later to refine them.

## Arrow

```ts
import { tableFromIPC } from 'apache-arrow';
const store = graphStoreFromArrow({ nodes: tableFromIPC(nodesBuf), edges: tableFromIPC(edgesBuf) },
  { id: 'id', source: 'src', target: 'dst', x: 'x', y: 'y', z: 'z', label: 'name' });
```

`apache-arrow` is an optional peer. Any object with `numRows` and `getChild(name).toArray()` works. Numeric columns of the right type are used without copies.

## Force layout

`layout={{ type: 'force', dims: 3, multilevel: true, charge: -30, linkDistance: 30, theta: 0.8, alphaDecay: 0.0228, velocityDecay: 0.4, gravity: 0.004, collide: 1 }}` follows d3-force semantics.

- **WebGPU**: Barnes-Hut over a linear octree in WGSL, recorded into the frame's command encoder (`ForceGPU`).
- **WebGL2 / no WebGPU**: CPU Barnes-Hut, time-sliced on the main thread, capped at 100k nodes (`ForceCPU`). The CPU engine is also the reference implementation in the unit tests.
- **Multilevel** (`multilevel: true`, graphs over 5k nodes): coarsen by heavy-edge matching to about 2k nodes, lay out the coarsest level, then prolong with short refinements up to 30k nodes. The GPU engine finishes with alpha 0.35. This runs in yielded chunks.

## Layered layout

`@topo-graph/layout-elk` runs elkjs in a worker for directed graphs up to about 10k nodes. Results animate in through `view.animatePositions(target, ms, undoable)`.
