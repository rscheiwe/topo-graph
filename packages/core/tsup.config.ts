import { defineConfig } from 'tsup';
export default defineConfig({
  entry: {
    index: 'src/index.ts',
    'store/index': 'src/store/index.ts',
    'gpu/webgpu/index': 'src/gpu/webgpu/index.ts',
    'gpu/webgl2/index': 'src/gpu/webgl2/index.ts',
    'layout/index': 'src/layout/index.ts',
    'labels/index': 'src/labels/index.ts',
    'edit/index': 'src/edit/index.ts',
    'worker/render.worker': 'src/worker/render.worker.ts',
    'layout/layout.worker': 'src/layout/layout.worker.ts',
  },
  format: ['esm'],
  dts: true,
  splitting: true,
  treeshake: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
});
