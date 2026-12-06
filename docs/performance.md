# Performance guide

## Measured (Apple M3, 10-core GPU — spec Tier B class; Chrome stable, 1280×800, `?continuous`)

| Scenario | Dataset | Result | Spec target (Tier B) |
| --- | --- | --- | --- |
| Orbit, 3D High, static layout (P1) | 1M / 5M | p50 23.3 ms, p95 28.6 ms | ≤ 33 ms (auto quality) ✅ |
| Pan, 2D (P2) | 1M / 5M | p50 17.9 ms, p95 27.8 ms | ≤ 25 ms — p95 over |
| Orbit, 3D High | 100k / 500k | p50 16.8 ms, p95 20.2 ms | — |
| GPU layout iteration (P6) | 100k / 500k | ~30 ms per iteration incl. octree build; ~33 it/s | ≥ 20 it/s |
| Store build from typed arrays | 1M / 5M | 94 ms in Chrome; 350–520 ms in Node incl. the source-order edge sort | (T03: < 400 ms) ✅ |
| First frame after typed arrays in memory (P3) | 1M / 5M | store 94 ms + mount 67 ms + first frame | ≤ 2.5 s ✅ |
| Add node + connect / undo ×2 (E1, E6) | 1M / 5M | 3.1 ms / 0.2 ms | next frame ✅ |
| Delete 10k nodes + incident edges (E3) | 1M / 5M | 64 ms (Node) | ≤ 250 ms ✅ |
| Store heap growth (P11) | 1M / 5M | ~0 MB of JS objects in the store (typed arrays only; Node PERF test). The demo page retains ~350 MB, mostly its own generator inputs and label strings | ≤ 150 MB 🟡 measure without the demo's dataset copies |
| Bench edit script at 100k | 100k / 500k | add ~0 ms, 10k-node batch 8.7 ms, delete 10k 19 ms, undo max 11.7 ms, heap 68 MB | ✅ |
| Bundle core + WebGPU + React + layout, min+gzip (P12) | — | 55.5 KB (`pnpm size`) | ≤ 130 KB |

GPU pass breakdown at 1M/5M, 3D full view: cull 2.9 ms, nodes 12 ms, edges 14 ms (with density splatting), SSAO + composite ~8 ms. These come from `timestamp-query` and are reliable only when the GPU is not saturated; use frame-time percentiles for gating. Tier A hardware has not been measured yet.

## What makes it fast

- **No per-element JS objects in the renderer.** Columns are uploaded as dirty ranges once per frame; growth copies GPU buffers GPU-side.
- **GPU culling and LOD.** A compute pass compacts visible nodes and edges into lists with workgroup-local counters (one global atomic per workgroup) and draws with `drawIndirect`. Nodes under 1.5 px become point sprites.
- **Edge memory order matters.** Edge slots in source order cut the 5M-edge cull from 15 ms to 3 ms. The store does this on bulk load by default.
- **Straight edges draw 4 vertices**; curved edges use a 12-segment strip only when curvature is non-zero.
- **Dense edge views.** Above 1.5M edges, edges shorter than 3 px are splatted into a half-resolution density buffer during culling, then composited as a color ramp (T39). Above 400k visible edges, edges use a narrower AA fringe and skip pick-ID writes.
- **Quality governor** (`quality="auto"`): steps SSAO → bloom → outlines → fog → 0.75× render scale on sustained frame-time overrun and reverses with headroom.
- **Layout**: a linear octree over Morton-sorted bodies. Topology is refreshed every 0.4–2 s on the CPU (radix sort, O(n)); centers of mass and bounds are rebuilt on the GPU every iteration, so forces stay exact while the order ages. The layout has a fixed ~6 ms per-frame GPU budget, adapts iterations per frame from its own timestamp, and sleeps when cold.

## Tips

- Pass typed arrays (`Uint32Array` ids, `bySlot: true` edges, `Float32Array` positions). Avoid string ids at 1M scale for now.
- Use `layout: { type: 'none' }` with precomputed positions (UMAP, sfdp) for the fastest first frame.
- Keep `labels.maxVisible` in the low thousands; labels are rasterized by the browser.
- Benchmark with `?continuous` (or `GraphView` option `continuous: true`). Otherwise the view renders only on change and the GPU downclocks between frames, which inflates single-frame timings.
