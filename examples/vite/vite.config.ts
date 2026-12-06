import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));
export default defineConfig({
  plugins: [react()],
  resolve: {
    dedupe: ['react', 'react-dom', 'three'],
    alias: [
      { find: /^@topo-graph\/core\/(.*)$/, replacement: r('../../packages/core/src/$1/index.ts') },
      { find: /^@topo-graph\/core$/, replacement: r('../../packages/core/src/index.ts') },
      { find: /^@topo-graph\/r3f$/, replacement: r('../../packages/r3f/src/index.ts') },
      { find: /^@topo-graph\/react$/, replacement: r('../../packages/react/src/index.ts') },
    ],
  },
  build: {
    target: 'es2022',
    rollupOptions: { input: { index: r('./index.html'), react: r('./react.html'), r3f: r('./r3f.html'), golden: r('./golden.html') } },
  },
  worker: { format: 'es' },
});
