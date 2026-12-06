import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@topo-graph\/core\/(.*)$/, replacement: r('./packages/core/src/$1/index.ts') },
      { find: /^@topo-graph\/core$/, replacement: r('./packages/core/src/index.ts') },
      { find: /^@topo-graph\/layout-elk$/, replacement: r('./packages/layout-elk/src/index.ts') },
      { find: /^@topo-graph\/react$/, replacement: r('./packages/react/src/index.ts') },
    ],
  },
  test: {
    include: ['packages/*/src/**/*.test.ts', 'packages/*/src/**/*.test.tsx', 'packages/*/test/**/*.test.ts'],
    environment: 'node',
    testTimeout: 60_000,
  },
});
