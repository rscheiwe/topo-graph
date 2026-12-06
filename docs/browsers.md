# Browser matrix and fallbacks

| Browser | Path |
| --- | --- |
| Chrome / Edge 113+ (Windows, macOS, ChromeOS), Android 121+ | WebGPU |
| Chrome on Linux | WebGPU if an adapter is available, else WebGL2 |
| Firefox 141+ Windows, 145+ macOS Tahoe, 147+ older Apple-silicon macOS | WebGPU |
| Firefox Linux / Android | WebGL2 |
| Safari 26 (macOS 26, iOS/iPadOS 26, visionOS) | WebGPU |
| Safari 26 on macOS 15 | WebGL2 |

Selection order: `navigator.gpu` → adapter → device (requests `timestamp-query` when present), then WebGL2 with `EXT_color_buffer_float`, then an error message and `onError`. No WebGL1 and no Canvas 2D path.

**WebGL2 path.** Same data and API. Node data lives in float and uint textures; nodes and edges are instanced draws over all slots, with hidden and dead slots collapsed in the vertex shader. Picking reads the ID attachment. Lasso runs on the CPU. Layout uses the CPU Barnes-Hut engine (time-sliced, capped at 100k nodes). SSAO, fog, bloom and OIT are not implemented on this path; outlines and tone mapping are.

**Device loss.** The view rebuilds the backend in place from the CPU store, keeping camera, selection and undo history. If WebGPU can't be recovered it switches the canvas to WebGL2 and calls `onFallback(reason)`.

**No COOP/COEP needed.** SharedArrayBuffer is never required.

Verified in this repo: Chrome (Metal) on macOS with both backends via `e2e/interaction.mjs`. Other rows of the matrix have not been tested yet.
