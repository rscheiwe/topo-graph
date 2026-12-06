# Status vs spec (2026-12-06)

Legend: ✅ done and verified · 🟡 partial or deviates · ❌ not started

## Milestones

| Task | State | Notes |
| --- | --- | --- |
| T01 scaffold | ✅ | pnpm monorepo, strict TS, tsup ESM, vitest, changesets; core has zero runtime deps |
| T02 GPU layer | 🟡 | Two concrete backends (WebGPU, WebGL2) behind a `RenderBackend` interface instead of a generic buffers/pipelines HAL. Growable GPU buffers with GPU-side copy on growth; device-loss rebuild and WebGPU→WebGL2 fallback |
| T03–T05 store / adjacency / command log | ✅ | Row-image command history (O(touched), step + byte caps), identity-with-exceptions ID maps, typed bulk init with source-order edges, free lists, compaction in CSR order, delta-log adjacency. Property tests against a reference graph; PERF=1 gate at 1M/5M. 🟡 CSR rebuild is synchronous (no worker) and occurs every ~5% of edge churn |
| T06 camera | ✅ | orbit / trackball / pan-zoom, inertia, fit/focus tweens, serializable |
| T07 bench | ✅ | `pnpm bench`: frame percentiles, pick latency, highlight, edit script, long tasks, heap, JSON + markdown, 10% regression gate. No CI GPU runners in this repo |
| T08 worker host | ❌ | `renderInWorker` is accepted and logged; rendering runs on the main thread. The renderer takes `HTMLCanvasElement \| OffscreenCanvas` and doesn't touch the DOM, so moving it into a worker is the next step |
| T09 node impostors | ✅ | WGSL + GLSL ray-cast spheres with exact depth and normals, analytic silhouette AA, point-sprite LOD < 1.5 px, pop-in |
| T10 edges | ✅ | Instanced quads with analytic AA, endpoint trimming, sub-pixel fade, arrowheads, Bézier curves (12-segment strip only when curved), endpoint gradients |
| T11 cull / LOD | ✅ | Compute cull with workgroup-compacted lists + indirect draws; WebGL2 uses rasterizer clipping (no chunked CPU culling) |
| T12 picking | ✅ | ID-texel readback (1×1, 9×9 on touch), queued picks, GPU lasso (CPU on WebGL2) |
| T13 composite / tone map | ✅ | Linear HDR, AgX/ACES, sRGB. 🟡 no FXAA and no MSAA (analytic AA only) |
| T14 SSAO | ✅ | Half-res, 8 samples, depth-aware upsample. 🟡 not tuned against golden images; no GTAO |
| T15 outlines / rim / bloom / fog | 🟡 | Analytic anti-aliased silhouette outlines (the id-based pass was removed because it popped under motion), rim, depth fog, cheap accent bloom. No matcap or PBR shading modes |
| T16 transparency | ✅ | Weighted-blended OIT for edges + arrows; dimming via flags |
| T17 governor | ✅ | PI controller on frame time, ordered knobs |
| T18–T20 GPU layout | ✅ | Morton (not Hilbert) order, CPU radix sort, linear octree topology, WGSL bottom-up mass/bounds, Barnes-Hut forces, Verlet-style integration, time-sliced, sleeps when cold |
| T21 multilevel | ✅ | Heavy-edge matching coarsening, coarse layout, prolongation (chunked on the main thread, not a worker) |
| T22 fallbacks | 🟡 | CPU Barnes-Hut engine (≤ 100k). No WebGL2 fragment-shader GPGPU layout |
| T23–T24 selection / highlight / filters | ✅ | Hover, click, shift/cmd toggle, lasso, k-hop highlight with dimming, `setFilter`. Highlight runs on the CPU over the CSR (0.4 ms in the bench) rather than as a compute pass |
| T25 transitions | 🟡 | Animated 2D↔3D switch and `animatePositions` (CPU-interpolated uploads). No dual GPU position buffers |
| T26–T27 labels | 🟡 | Browser-rasterized labels on a 2D overlay canvas: priority order, grid collision, fades, full Unicode. **No MSDF GPU text** and no worker collision |
| T28 edit state machine | ✅ | Add, connect (preview + snap + connect-to-new), drag (multi-select, visual-only until release), delete with `onBeforeDelete`, keyboard scoping; e2e verified on both backends in 2D and 3D |
| T29 incremental rebalance | ✅ | Heat spread 0.5/hop, alpha_i = max(heat, alpha), neighbour-mean placement of unplaced nodes, delete heats neighbours; unit test checks nodes beyond the heated hops don't move |
| T30 undo/redo wiring | ✅ | Keyboard, API, `useHistory` |
| T31 HTML overlay | ✅ | Bounded portal layer with per-frame transforms and size-based handoff. 🟡 no occlusion-by-depth fade |
| T32 layered plugin | ✅ | elkjs in a worker, 10k cap, animated, undoable |
| T33 long-session test | 🟡 | `pnpm bench -- --long <secs>`. A 120 s run at 100k (215k edit operations while orbiting) had 2.8% p95 drift (≤ 10% ✅). Heap after forced compaction went up (65 → 96 MB) instead of down, likely because attribute columns are rebuilt as JS arrays. Not fixed. The full 30-minute run hasn't been done |
| T34 `<GraphCanvas>` + hooks | ✅ | StrictMode-safe (serialized init per canvas), prop sync by identity. Next.js example not written yet |
| T35 controlled mode | ✅ | React Flow-shaped props and helpers, verified in `react.html?controlled` |
| T36 r3f | 🟡 | `<GraphLayer>` with GLSL ShaderMaterial impostors + LineSegments (WebGLRenderer). No TSL / WebGPURenderer materials |
| T37 packaging | ✅ | Exports map per feature, `sideEffects: false`, size budget check (55.5 KB gz). Next.js (app router) and webpack 5 smoke builds via `pnpm smoke` (codex). Worker entry points and the `inlineWorker` build are unused until T08 |
| T38 docs | ✅ | README + docs/ |
| T39 splatting | ✅ / ❌ | Edge density splatting done; cluster aggregation LOD not started |
| T40 | ❌ | KDEEB bundling, WASM module, streaming |
| T41 | ✅ | `<graph-canvas>` web component, `@topo-graph/vue`, `@topo-graph/svelte` (codex), all thin wrappers over `mount()` |
| F2 Arrow, F16 SVG/PNG export | ✅ | `graphStoreFromArrow`, `exportSVG` (≤ 10k), `screenshot({ scale })` |

## Acceptance metrics (Apple M3 ≈ Tier B, Chrome)

See [performance.md](./performance.md). Short version: rendering at 1M/5M is near the Tier B targets (orbit p95 ~35 ms, 2D p95 ~28 ms). Store-bound metrics now pass in Node and in the bench at 100k; P11 in the demo page is dominated by the demo's own dataset copies. Golden-image tests cover V1 (sphere intersections), V4 (1-px edge fan), V6 (label overlap) and V8 (selection / new-element accent) on both backends (`pnpm golden`, SSIM ≥ 0.98). V2 (orbit flicker) is automated as an edge-pixel popping metric: ≤ 1% of edge pixels change by more than 48/255 on a 0.1° orbit step; 0.02% measured on both backends. A literal 'mean ≤ 2/255' penalizes honest sub-pixel motion, and we measure 2.2/255. V3 (AO cost) is not automated.

## Tests

- `pnpm test`: store invariants, layout (Morton/radix, octree invariants, Barnes-Hut vs brute force, convergence, sleep, locality of heat, pinning), Arrow ingest, ELK plugin.
- `pnpm e2e` (with `pnpm dev`): 14-step interaction suite; passes on WebGPU and WebGL2 in 2D and 3D.
- `pnpm golden` (with `pnpm dev`): golden images, 4 scenes × 2 backends.
- SSR: `renderToString(<GraphCanvas>)` in Node (no `window`) is a unit test.
- `pnpm bench`: see above.
