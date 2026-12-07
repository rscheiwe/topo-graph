#!/usr/bin/env node
// Publish the `topo-graph` umbrella package to a git ref so it installs without npm:
//
//   "topo-graph": "github:rscheiwe/topo-graph#v0.1.0"      (or #<sha> on the release branch)
//
// npm can't install from `main`: the root package.json is the private pnpm workspace, the
// packages depend on each other through `workspace:*`, and dist/ is not committed. This script
// builds the umbrella (core + react bundled in, react as a peer) and commits only what npm needs
// (package.json, dist/, README.md, LICENSE) to an orphan-history `release` branch, then tags it
// v<version>. Nothing is pushed unless you pass --push.
//
//   node scripts/release-git.mjs            build, commit to `release`, tag v<version>
//   node scripts/release-git.mjs --push     ...and push the branch and the tag to origin
//   node scripts/release-git.mjs --dry-run  build and stage into a temp dir only

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = new Set(process.argv.slice(2));
const push = args.has('--push');
const dryRun = args.has('--dry-run');
const BRANCH = 'release';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkgDir = join(root, 'packages', 'topo-graph');
const run = (cmd, argv, opts = {}) =>
  (execFileSync(cmd, argv, { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', ...opts }) ?? '').trim();
const git = (...argv) => run('git', argv);
const gitIn = (dir) => (...argv) => run('git', argv, { cwd: dir });

if (!dryRun && git('status', '--porcelain')) {
  console.error('Working tree is not clean; commit first so the release records a real source sha.');
  process.exit(1);
}
const sourceSha = git('rev-parse', 'HEAD');

// 1. Build the workspace (the umbrella build reads core and react from source).
run('pnpm', ['-r', 'build'], { stdio: 'inherit' });

// 2. Stage the publishable package.
const src = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
const coreMeta = JSON.parse(readFileSync(join(root, 'packages', 'core', 'package.json'), 'utf8'));
const pkg = {
  name: src.name,
  version: src.version,
  description: coreMeta.description,
  type: 'module',
  sideEffects: false,
  license: src.license,
  repository: { type: 'git', url: 'git+https://github.com/rscheiwe/topo-graph.git' },
  files: ['dist', 'LICENSE', 'README.md'],
  main: src.main,
  types: src.types,
  exports: src.exports,
  peerDependencies: src.peerDependencies,
  gitHead: sourceSha,
};
for (const field of ['dependencies', 'devDependencies', 'scripts']) {
  if (pkg[field]) throw new Error(`release package.json must not have ${field}`);
}

const stage = mkdtempSync(join(tmpdir(), 'topo-graph-release-'));
writeFileSync(join(stage, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
cpSync(join(pkgDir, 'dist'), join(stage, 'dist'), {
  recursive: true,
  filter: (p) => !p.endsWith('.map'), // source maps point at workspace paths; keep the install small
});
for (const name of readdirSync(join(stage, 'dist'))) {
  if (!name.endsWith('.js')) continue;
  const file = join(stage, 'dist', name);
  writeFileSync(file, readFileSync(file, 'utf8').replace(/\n\/\/# sourceMappingURL=\S+\s*$/, '\n'));
}
cpSync(join(root, 'LICENSE'), join(stage, 'LICENSE'));
if (existsSync(join(root, 'README.md'))) cpSync(join(root, 'README.md'), join(stage, 'README.md'));

const leaked = readFileSync(join(stage, 'dist', 'index.js'), 'utf8').match(/from\s+["']@topo-graph\/[^"']+["']/);
if (leaked) throw new Error(`dist still imports a workspace package: ${leaked[0]}`);

if (dryRun) {
  console.log(`Staged ${pkg.name}@${pkg.version} in ${stage}:`, readdirSync(stage).join(', '));
  process.exit(0);
}

// 3. Commit the staged files to the release branch, in a throwaway worktree.
const tag = `v${pkg.version}`;
if (git('tag', '--list', tag)) {
  console.error(`Tag ${tag} already exists; bump packages/topo-graph/package.json version first.`);
  process.exit(1);
}
const wt = mkdtempSync(join(tmpdir(), 'topo-graph-wt-'));
rmSync(wt, { recursive: true });
const hasBranch = git('branch', '--list', BRANCH) !== '';
try {
  if (hasBranch) git('worktree', 'add', wt, BRANCH);
  else git('worktree', 'add', '--detach', wt);
  const w = gitIn(wt);
  if (!hasBranch) w('checkout', '--orphan', BRANCH);
  w('rm', '-rf', '--quiet', '--ignore-unmatch', '.');
  for (const name of readdirSync(wt)) if (name !== '.git') rmSync(join(wt, name), { recursive: true, force: true });
  cpSync(stage, wt, { recursive: true });
  w('add', '-A');
  w('commit', '--quiet', '-m', `Release ${pkg.name} ${pkg.version}\n\nBuilt from ${sourceSha}.`);
  w('tag', '-a', tag, '-m', `${pkg.name} ${pkg.version} (built from ${sourceSha})`);
  const releaseSha = w('rev-parse', 'HEAD');
  console.log(`Committed ${tag} on ${BRANCH}: ${releaseSha}`);
  console.log(`Install with: "topo-graph": "github:rscheiwe/topo-graph#${releaseSha}"`);
  if (push) {
    run('git', ['push', 'origin', BRANCH, tag], { stdio: 'inherit' });
  } else {
    console.log(`Not pushed. To publish: git push origin ${BRANCH} ${tag}`);
  }
} finally {
  git('worktree', 'remove', '--force', wt);
  rmSync(stage, { recursive: true, force: true });
}
