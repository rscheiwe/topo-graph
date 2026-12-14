# topo-graph

Render and edit million-node graphs in 2D and 3D in the browser. WebGPU first, WebGL2 fallback, zero runtime dependencies in the core, and 3D nodes drawn as ray-cast sphere impostors (exact silhouettes, per-pixel depth, SSAO, outlines).

Spec: [`GPU Graph Renderer — PRD & Tech Spec v2.md`](./GPU%20Graph%20Renderer%20—%20PRD%20&%20Tech%20Spec%20v2.md) · Build plan: [`BUILD_PLAN.md`](./BUILD_PLAN.md) · Status vs spec: [`docs/status.md`](./docs/status.md)

```bash
pnpm install
pnpm dev            # examples/vite → http://127.0.0.1:5173  (also /react.html, /r3f.html)
pnpm build && pnpm test && pnpm typecheck
pnpm size           # bundle budget (P12)
pnpm e2e            # interaction suite against the running dev server
```

## Packages

| Package | What |
| --- | --- |
| `@topo-graph/core` | Store, WebGPU + WebGL2 renderers, camera, picking, labels, editing, `mount()`, `<graph-canvas>` element. Subpath exports: `/store`, `/webgpu`, `/webgl2`, `/layout`, `/labels`, `/edit` |
| `@topo-graph/react` | `<GraphCanvas>`, hooks, controlled (React Flow–shaped) mode, HTML overlay |
| `@topo-graph/r3f` | `<GraphLayer>` for react-three-fiber scenes (≤ ~250k nodes) |
| `@topo-graph/layout-elk` | Layered layout plugin (elkjs in a worker, ≤ 10k nodes) |
| `@topo-graph/bench` | Private Playwright benchmark harness |
| `topo-graph` | Re-exports core + React |

## Quick start (React)

```tsx
import { GraphCanvas, createGraphStore, useGraphApi, useGraphChanges } from '@topo-graph/react';

const store = createGraphStore({
  nodes: { ids: new Uint32Array([0, 1, 2]), position: new Float32Array([0, 0, 0, 30, 0, 0, 0, 30, 0]) },
  edges: { source: new Uint32Array([0, 1]), target: new Uint32Array([1, 2]), bySlot: true },
});

export function App() {
  const api = useGraphApi();
  useGraphChanges(store, (batch) => console.log(batch.ops)); // persist edits here
  return (
    <GraphCanvas
      store={store}
      mode="3d"
      quality="auto"
      layout={{ type: 'force', multilevel: true, incremental: { hops: 2 } }}
      labels={{ column: 'label', maxVisible: 2000 }}
      highlight={{ onHover: 'neighbors', hops: 1, dimOthers: 0.15, hoverEdge: 'soft' }}
      editing={{ addNodeOn: 'dblclick-empty', connectModifier: 'alt' }}
      apiRef={api}
    />
  );
}
```

Framework-free: `const { api, view } = await mount(element, store, options)`, or `defineGraphCanvasElement()` and use `<graph-canvas mode="3d">`.

## Interaction

drag: orbit (3D) / pan (2D) · right- or ctrl-drag: pan · wheel/pinch: zoom · click: select (shift/cmd toggles) · shift-drag: lasso · drag a node: move it · alt-drag from a node: connect (drop on empty space creates a node) · double-click empty space: add a node · Delete/Backspace: delete selection · ⌘Z / ⇧⌘Z: undo / redo · F: fit. Keyboard shortcuts only act after a press inside the canvas.

## Docs

- [API reference](./docs/api.md)
- [Performance guide and measured numbers](./docs/performance.md)
- [Browser matrix and fallbacks](./docs/browsers.md)
- [Editing guide](./docs/editing.md)
- [Precomputed layouts and Arrow ingest](./docs/layouts.md)
- [Status vs spec, known gaps](./docs/status.md)
