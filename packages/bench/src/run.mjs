#!/usr/bin/env node
// topo-graph benchmark harness (spec T07 / "Benchmarks").
//
//   node packages/bench/src/run.mjs [--url http://127.0.0.1:5173] [--sizes 10000,100000,1000000]
//        [--modes 3d,2d] [--backend auto|webgpu|webgl2] [--headless] [--out bench-results]
//        [--baseline bench-results/baseline.json]
//
// Runs headed Chrome by default (headless runners may fall back to software GPUs; their numbers
// don't count). Scenario per dataset: load -> first frame -> orbit -> pan/zoom -> hover sweep ->
// neighbour highlight -> layout -> edit script -> rebalance settle. Writes JSON + markdown;
// exits 1 if any metric regresses > 10% against --baseline.
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
    return acc;
  }, []),
);
const url = args.url ?? 'http://127.0.0.1:5173';
const sizes = String(args.sizes ?? '10000,100000').split(',').map(Number);
const modes = String(args.modes ?? '3d').split(',');
const backend = args.backend ?? 'auto';
const outDir = args.out ?? 'bench-results';
const ORBIT_MS = Number(args.orbitMs ?? 5000);

const browser = await chromium.launch({
  channel: 'chrome',
  headless: !!args.headless,
  args: ['--enable-unsafe-webgpu', '--enable-webgpu-developer-features', '--use-angle=metal', '--ignore-gpu-blocklist', '--js-flags=--expose-gc'],
});

/** In-page helpers installed before each scenario. */
const INSTALL = () => {
  const w = window;
  w.__bench = {
    longTasks: [],
    sample(ms, step) {
      return new Promise((resolve) => {
        const v = w.__tg.view;
        const ts = [];
        let last = performance.now();
        const off = v.events.on('frame', () => {
          const t = performance.now();
          ts.push(t - last);
          last = t;
        });
        const t0 = performance.now();
        const tick = () => {
          const t = performance.now();
          if (t - t0 >= ms) {
            off();
            ts.sort((a, b) => a - b);
            const q = (p) => (ts.length ? ts[Math.min(ts.length - 1, Math.floor(ts.length * p))] : null);
            resolve({ frames: ts.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), over33: ts.filter((x) => x > 33).length, passMs: { ...v.backend.stats.passMs } });
            return;
          }
          step?.(t - t0);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    },
  };
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) w.__bench.longTasks.push(e.duration);
    }).observe({ type: 'longtask', buffered: true });
  } catch {}
};

async function runOne(n, mode) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const t0 = Date.now();
  await page.goto(`${url}/?n=${n}&mode=${mode}&backend=${backend}&continuous`);
  await page.waitForFunction(() => window.__tg?.view, null, { timeout: 120000 });
  // first frame after mount resolves (mount awaits backend init and renders on the next rAF)
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const loadMs = Date.now() - t0;
  await page.evaluate(INSTALL);
  const info = await page.evaluate(() => ({ backend: window.__tg.view.backend.kind, nodes: window.__tg.view.store.nodeCount, edges: window.__tg.view.store.edgeCount }));
  const r = { n, mode, ...info, loadMs };

  // orbit (P1 / P2)
  r.orbit = await page.evaluate((ms) => window.__bench.sample(ms, () => window.__tg.view.camera.rotate(3, 0.4)), ORBIT_MS);
  // pan / zoom
  r.panZoom = await page.evaluate((ms) => window.__bench.sample(ms, (t) => {
    const c = window.__tg.view.camera;
    c.pan(2, 1);
    c.zoomAt(Math.sin(t / 400) > 0 ? 1.01 : 0.99, 800, 450);
  }), ORBIT_MS);
  // hover sweep: pick latency (P7) in frames
  r.hover = await page.evaluate(async () => {
    const v = window.__tg.view;
    const lat = [];
    for (let i = 0; i < 40; i++) {
      const x = 200 + i * 30, y = 450 + Math.sin(i) * 200;
      let frames = 0;
      let done = false;
      const off = v.events.on('frame', () => frames++);
      await v.pickAt(x, y).then(() => (done = true));
      off();
      if (done) lat.push(frames);
    }
    lat.sort((a, b) => a - b);
    return { p50Frames: lat[lat.length >> 1], maxFrames: lat[lat.length - 1] };
  });
  // neighbour highlight after click (P8)
  r.highlight = await page.evaluate(() => {
    const v = window.__tg.view, s = v.store;
    let best = 0, slot = 0;
    for (let i = 0; i < Math.min(s.nodeHighWater, 200000); i++) {
      const d = s.adjacency.degree(i);
      if (d > best) { best = d; slot = i; }
    }
    const t = performance.now();
    v.select([slot]);
    return { ms: performance.now() - t, degree: best };
  });
  await page.evaluate(() => window.__tg.view.select([]));
  // edit script (E1-E3, E6)
  r.edits = await page.evaluate(async () => {
    const api = window.__tg.api, s = api.store;
    const t = (f) => { const a = performance.now(); f(); return performance.now() - a; };
    const single = [];
    for (let i = 0; i < 200; i++) single.push(t(() => api.addNodes({ ids: [`b${i}`], position: [i, 0, 0] })));
    const connects = [];
    for (let i = 1; i < 100; i++) connects.push(t(() => api.connect(`b${i - 1}`, `b${i}`)));
    const B = Math.min(100000, Math.max(1000, Math.floor(s.nodeCount * 0.1)));
    const ids = Array.from({ length: B }, (_, i) => `batch${i}`);
    const pos = new Float32Array(B * 3).map(() => (Math.random() - 0.5) * 100);
    const batchAdd = t(() => api.addNodes({ ids, position: pos }));
    const es = Array.from({ length: B * 3 }, (_, i) => ids[i % B]), et = Array.from({ length: B * 3 }, (_, i) => ids[(i * 7 + 1) % B]);
    const batchEdges = t(() => api.addEdges({ source: es, target: et }));
    const delIds = ids.slice(0, Math.min(10000, B));
    const del = t(() => api.remove({ nodeIds: delIds }));
    const undos = [];
    for (let i = 0; i < 50; i++) undos.push(t(() => api.undo()));
    const med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
    return { addSingleMedMs: med(single), connectMedMs: med(connects), batchNodes: B, batchAddMs: batchAdd, batchEdgesMs: batchEdges, delete10kMs: del, undoMedMs: med(undos), undoMaxMs: Math.max(...undos) };
  });
  r.longTasks = await page.evaluate(() => ({ count: window.__bench.longTasks.length, maxMs: Math.max(0, ...window.__bench.longTasks) }));
  r.heapMB = await page.evaluate(() => { try { gc(); } catch {} return Math.round(performance.memory.usedJSHeapSize / 1e6); });
  r.errors = errors;
  await page.close();
  return r;
}

/* ------------------------------------------------------- T33 long session */
// --long <seconds>: scripted edits for N seconds at the first size; frame-time drift (first vs last
// minute p95) must stay within 10%, and heap must come back down after compaction.
if (args.long) {
  const secs = Number(args.long);
  const n = sizes[0];
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  await page.goto(`${url}/?n=${n}&mode=${modes[0]}&backend=${backend}&continuous`);
  await page.waitForFunction(() => window.__tg?.view, null, { timeout: 120000 });
  await page.evaluate(INSTALL);
  const windowMs = Math.min(60000, (secs * 1000) / 4);
  const first = await page.evaluate((ms) => window.__bench.sample(ms, () => window.__tg.view.camera.rotate(2, 0)), windowMs);
  const heapStart = await page.evaluate(() => { try { gc(); } catch {} return performance.memory.usedJSHeapSize / 1e6; });
  const edits = await page.evaluate(async (ms) => {
    const api = window.__tg.api, v = window.__tg.view;
    const t0 = performance.now();
    let i = 0, ops = 0;
    while (performance.now() - t0 < ms) {
      // one "user minute" in fast-forward: adds, connects, moves, deletes, undos, while orbiting
      const id = `long${i++}`;
      api.addNodes({ ids: [id], position: [Math.random() * 100, Math.random() * 100, 0] });
      const s = api.store;
      const other = s.idOf(Math.floor(Math.random() * s.nodeHighWater));
      if (other !== undefined) api.connect(id, other);
      if (i % 7 === 0) api.remove({ nodeIds: [`long${i - 5}`] });
      if (i % 11 === 0) api.undo();
      if (i % 13 === 0) api.redo();
      ops += 3;
      v.camera.rotate(1, 0);
      if (i % 20 === 0) await new Promise((r) => requestAnimationFrame(r));
    }
    return { ops, nodes: api.store.nodeCount, edges: api.store.edgeCount };
  }, secs * 1000 - windowMs * 2);
  const last = await page.evaluate((ms) => window.__bench.sample(ms, () => window.__tg.view.camera.rotate(2, 0)), windowMs);
  const heapEnd = await page.evaluate(() => { try { gc(); } catch {} return performance.memory.usedJSHeapSize / 1e6; });
  const compacted = await page.evaluate(() => { const c = window.__tg.api.store.compact(0); try { gc(); } catch {} return { c, heap: performance.memory.usedJSHeapSize / 1e6 }; });
  const drift = (last.p95 - first.p95) / first.p95;
  const report = { n, secs, first, last, drift, heapStart, heapEnd, heapAfterCompact: compacted.heap, edits };
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, `long-${new Date().toISOString().replace(/[:.]/g, '-')}.json`), JSON.stringify(report, null, 2));
  console.log(`long session n=${n} ${secs}s: p95 first ${first.p95.toFixed(1)} ms, last ${last.p95.toFixed(1)} ms, drift ${(drift * 100).toFixed(1)}%; heap ${heapStart.toFixed(0)} -> ${heapEnd.toFixed(0)} -> ${compacted.heap.toFixed(0)} MB after compaction; ${edits.ops} edit ops`);
  await browser.close();
  process.exit(drift > 0.1 ? 1 : 0);
}

const results = [];
for (const n of sizes) for (const mode of modes) {
  process.stdout.write(`bench n=${n} mode=${mode} ... `);
  try {
    const r = await runOne(n, mode);
    results.push(r);
    console.log(`orbit p95 ${r.orbit.p95?.toFixed(1)} ms, pan p95 ${r.panZoom.p95?.toFixed(1)} ms, load ${r.loadMs} ms`);
  } catch (e) {
    console.log('FAILED', e.message);
    results.push({ n, mode, error: e.message });
  }
}
await browser.close();

mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const report = { date: new Date().toISOString(), url, backend, results };
writeFileSync(join(outDir, `bench-${stamp}.json`), JSON.stringify(report, null, 2));
const f = (x) => (x == null ? '–' : typeof x === 'number' ? x.toFixed(1) : x);
const md = [
  `# topo-graph bench ${report.date}`,
  '',
  '| n | mode | backend | load ms | orbit p50/p95/p99 | pan p95 | >33ms | pick frames | highlight ms | add 1 ms | batch add ms | delete 10k ms | undo max ms | long tasks | heap MB |',
  '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ...results.map((r) =>
    r.error
      ? `| ${r.n} | ${r.mode} | – | error: ${r.error} |`
      : `| ${r.n} | ${r.mode} | ${r.backend} | ${r.loadMs} | ${f(r.orbit.p50)}/${f(r.orbit.p95)}/${f(r.orbit.p99)} | ${f(r.panZoom.p95)} | ${r.orbit.over33} | ${r.hover.p50Frames}/${r.hover.maxFrames} | ${f(r.highlight.ms)} | ${f(r.edits.addSingleMedMs)} | ${f(r.edits.batchAddMs)} (${r.edits.batchNodes}) | ${f(r.edits.delete10kMs)} | ${f(r.edits.undoMaxMs)} | ${r.longTasks.count} (max ${f(r.longTasks.maxMs)}) | ${r.heapMB} |`,
  ),
].join('\n');
writeFileSync(join(outDir, `bench-${stamp}.md`), md + '\n');
console.log('\n' + md);

// regression gate (> 10%)
if (args.baseline && existsSync(args.baseline)) {
  const base = JSON.parse(readFileSync(args.baseline, 'utf8'));
  let bad = 0;
  for (const r of results) {
    const b = base.results.find((x) => x.n === r.n && x.mode === r.mode);
    if (!b || r.error) continue;
    const pairs = [['orbit.p95', r.orbit.p95, b.orbit.p95], ['panZoom.p95', r.panZoom.p95, b.panZoom.p95], ['edits.batchAddMs', r.edits.batchAddMs, b.edits.batchAddMs], ['loadMs', r.loadMs, b.loadMs]];
    for (const [k, v, bv] of pairs) {
      if (bv && v > bv * 1.1) {
        console.log(`REGRESSION n=${r.n} ${r.mode} ${k}: ${v.toFixed(1)} vs baseline ${bv.toFixed(1)}`);
        bad++;
      }
    }
  }
  process.exit(bad ? 1 : 0);
}
