// Bundle budget check (spec P12): core + WebGPU renderer + React binding (+ layout), min+gzip <= 130 KB.
import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root = new URL('..', import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), 'tg-size-'));
const entry = join(dir, 'entry.js');
writeFileSync(entry, `export { GraphCanvas, useGraphApi, useGraphChanges, createGraphStore } from '@topo-graph/react';\nexport { createLayout } from '@topo-graph/core/layout';\n`);
const res = await build({
  entryPoints: [entry],
  bundle: true,
  minify: true,
  format: 'esm',
  splitting: true,
  outdir: join(dir, 'out'),
  write: false,
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  alias: {
    '@topo-graph/core/layout': join(root, 'packages/core/src/layout/index.ts'),
    '@topo-graph/core': join(root, 'packages/core/src/index.ts'),
    '@topo-graph/react': join(root, 'packages/react/src/index.ts'),
  },
  logLevel: 'warning',
});
let total = 0;
for (const f of res.outputFiles) {
  const gz = gzipSync(f.contents, { level: 9 }).length;
  total += gz;
  console.log(`${(gz / 1024).toFixed(1).padStart(6)} KB  ${f.path.split('/').pop()}`);
}
const limit = 130 * 1024;
console.log(`total ${(total / 1024).toFixed(1)} KB min+gzip (budget ${limit / 1024} KB)`);
process.exit(total > limit ? 1 : 0);
