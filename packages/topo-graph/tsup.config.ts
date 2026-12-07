import { defineConfig } from 'tsup';

// The published umbrella is self-contained: core and react are bundled in, so it installs from a
// git ref (see scripts/release-git.mjs) without the workspace packages. React stays a peer.
export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  tsconfig: 'tsconfig.build.json',
  dts: true,
  clean: true,
  sourcemap: true,
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  noExternal: [/^@topo-graph\//],
});
