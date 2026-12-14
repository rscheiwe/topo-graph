# API reference

## Store (`createGraphStore`)

The store is the source of truth: struct-of-arrays columns indexed by internal slots, a user-ID map, adjacency (CSR), and a command log with undo/redo. React never holds node or edge arrays.

```ts
const store = createGraphStore({
  dims: 3,
  nodes: { ids, position /* Float32Array, stride 3 */, color /* Uint32Array RGBA8 */, size, attrs: { label } },
  edges: { source, target, bySlot: true /* indices into nodes.ids */, color, width, directed },
  capacity: { nodes: 2_000_000, edges: 8_000_000 },
});
graphStoreFromArrow({ nodes: nodeTable, edges: edgeTable }, { id: 'id', source: 'src', target: 'dst', x: 'x', y: 'y', z: 'z', label: 'name' });
```

Colors are packed RGBA8 little-endian (`packColor(r, g, b, a)` / `parseColor('#4C9AFF')`). Bulk-loaded edges are stored in source order for GPU memory locality (`edges.preserveOrder: true` opts out); IDs are unaffected.

Every mutation goes through `store.apply(command)`: `addNodes`, `addEdges`, `remove` (removes incident edges too), `setAttrs`, `move`, `pin`. Each call is one undo step; `store.history.transaction(fn)` groups several. `store.onChange(batch => …)` receives user-ID change ops (`source: 'apply' | 'undo' | 'redo'`).

## Imperative API (`useGraphApi` / `mount().api`)

`addNodes`, `addEdges`, `remove`, `connect(src, dst)`, `setAttrs(column, ids, values)`, `move`, `pin`, `relayout({ scope: 'all' | ids })`, `undo`, `redo`, `transaction`, `setFilter(fn | { ids, visible } | null)`, `select(ids, edgeIds?, mode)`, `selection()`, `focus(id)`, `setMode('2d' | '3d')` (animated), `camera.fit(ids?)`, `camera.get()/set()`, `screenshot({ scale })` → PNG Blob, `exportSVG({ selectionOnly })` (≤ 10k elements).

## `<GraphCanvas>` props

| Prop | Notes |
| --- | --- |
| `store` | from `createGraphStore` (or use controlled mode below) |
| `mode` | `'2d' \| '3d'`; switching animates the camera |
| `quality` | `low \| medium \| high \| ultra \| auto` (auto = frame-time governor) |
| `backend` | `auto \| webgpu \| webgl2` |
| `layout` | `{ type: 'force' \| 'none', dims, multilevel, incremental: { hops }, charge, linkDistance, theta, backend: 'auto' \| 'gpu' \| 'cpu', … }` (d3-force semantics) |
| `nodeStyle` | `{ shading: 'studio' \| 'flat', ao, outline: { width } \| false, rim, sizeScale, minPx }` |
| `edgeStyle` | `{ curve, arrows: 'auto' \| 'always' \| 'never', opacity, widthPx, gradient }` |
| `labels` | `{ column, maxVisible, priority: 'size' \| 'degree' \| column, font }` or `false` |
| `highlight` | `{ onHover, onSelect: 'neighbors' \| 'none', hops, dimOthers, hoverEdge: 'accent' \| 'soft' }`. `hoverEdge: 'soft'` draws a hovered edge in its own colour at a mid opacity and highlights nothing else; `hoverEdgeStrength` (0–1, default 0.8) sets how dark it gets. `paths: true`: with nodes selected, hovering another node draws its shortest paths to the selection in `pathColor` (default `#3b82f6`), up to `pathMaxHops` (default 6) |
| `editing` | `{ addNodeOn, connectOn, connectModifier, connectToNew, deleteKeys, isValidConnection, onBeforeDelete, createNode, keepPinOnRelease }` or `false` |
| `overlay` | `{ max = 200, minRadiusPx, render: (node) => ReactNode }` — real React components for a bounded set of nodes |
| events | `onNodeClick`, `onNodeDoubleClick`, `onNodeContextMenu`, `onEdgeClick`, `onBackgroundClick`, `onHover`, `onSelectionChange`, `onReady`, `onError`, `onFallback` |
| `apiRef` | a `useGraphApi()` object or a ref |

Hooks: `useGraphApi`, `useGraphChanges(store, cb)`, `useHistory(store)` → `{ canUndo, canRedo, undo, redo }`, `useSelection(api)`, `useHovered(api)`, `useCamera(api)`.

### Controlled mode (small graphs)

```tsx
<GraphCanvas nodes={nodes} edges={edges}
  onNodesChange={(c) => setNodes((n) => applyNodeChanges(c, n))}
  onEdgesChange={(c) => setEdges((e) => applyEdgeChanges(c, e))}
  onConnect={(c) => setEdges((e) => addEdge(c, e))} />
```

React Flow–shaped objects, diffed into an internal store. Above ~10k nodes it warns and recommends the store API.

## r3f

```tsx
<Canvas><GraphLayer store={store} sizeScale={1} edgeOpacity={0.2} /></Canvas>
```

A store should be rendered by one renderer at a time (renderers consume the store's dirty ranges).
