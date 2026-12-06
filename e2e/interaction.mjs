// End-to-end interaction test against examples/vite (spec Testing: "Interaction tests").
// Usage: node e2e/interaction.mjs [baseUrl] [mode] [backend]
import { createRequire } from 'node:module';
const require = createRequire(new URL('../packages/bench/package.json', import.meta.url));
const { chromium } = require('playwright');

const base = process.argv[2] ?? 'http://127.0.0.1:5173';
const mode = process.argv[3] ?? '3d';
const backend = process.argv[4] ?? 'auto';
const outDir = process.env.OUT ?? (await import('node:os')).tmpdir();
const browser = await chromium.launch({ channel: 'chrome', headless: !process.env.HEADED, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && !m.text().includes('404') && errors.push(m.text()));
await page.goto(`${base}/?n=3000&mode=${mode}&backend=${backend}`);
await page.waitForFunction(() => window.__tg?.view, null, { timeout: 20000 });
await page.waitForTimeout(800);

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`);
  if (!cond) failures++;
};
const st = () =>
  page.evaluate(() => {
    const v = window.__tg.view;
    return { nodes: v.store.nodeCount, edges: v.store.edgeCount, sel: v.selection(), hovered: v.hovered, canUndo: v.store.history.canUndo, backend: v.backend.kind };
  });
// screen positions of nodes nearest to given screen points (only nodes in front)
const nodeNear = (x, y) =>
  page.evaluate(([x, y]) => {
    const v = window.__tg.view, s = v.store, P = s.nodes.position;
    const m = v.camera.matrices();
    let best = -1, bd = 1e9, bp = null;
    for (let i = 0; i < s.nodeHighWater; i++) {
      if (s.nodes.flags[i] & 16) continue;
      const p = v.camera.project([P[i * 4], P[i * 4 + 1], P[i * 4 + 2]], m);
      if (p[3] <= 0) continue;
      const d = Math.hypot(p[0] - x, p[1] - y) - s.nodes.size[i] * 3; // prefer big nodes
      if (d < bd) { bd = d; best = i; bp = p; }
    }
    return { slot: best, id: s.idOf(best), x: bp[0], y: bp[1] };
  }, [x, y]);
const pickAt = (x, y) => page.evaluate(([x, y]) => window.__tg.view.pickAt(x, y).then((h) => ({ kind: h.kind, id: h.id })), [x, y]);

// zoom in so nodes are big
await page.mouse.move(600, 400);
await page.mouse.wheel(0, -700);
await page.waitForTimeout(900);
const s0 = await st();
console.log('backend', s0.backend, 'nodes', s0.nodes, 'edges', s0.edges);

// find a node whose pick at its projected center returns itself (front-most)
let A = null;
for (const [x, y] of [[600, 400], [500, 350], [700, 450], [450, 500], [750, 300]]) {
  const n = await nodeNear(x, y);
  const h = await pickAt(n.x, n.y);
  if (h.kind === 'node') { A = { ...n, id: h.id }; break; }
}
check('pick finds a node under its projected center', !!A);

// hover
await page.mouse.move(A.x, A.y);
await page.waitForTimeout(250);
const sh = await st();
check('hover sets hovered node', sh.hovered.kind === 'node');

// click select
await page.mouse.click(A.x, A.y);
await page.waitForTimeout(250);
const s1 = await st();
check('click selects node', s1.sel.nodes.length === 1 && s1.sel.nodes[0] === A.id, JSON.stringify(s1.sel.nodes));

// click empty clears
await page.mouse.click(5, 795);
await page.waitForTimeout(200);
check('click background clears selection', (await st()).sel.nodes.length === 0);

// drag node -> one move command, undoable
const before = await page.evaluate((id) => { const s = window.__tg.view.store, i = s.slotOf(id); return Array.from(s.nodes.position.subarray(i * 4, i * 4 + 3)); }, A.id);
await page.mouse.move(A.x, A.y);
await page.mouse.down();
await page.mouse.move(A.x + 60, A.y + 40, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(250);
const after = await page.evaluate((id) => { const s = window.__tg.view.store, i = s.slotOf(id); return Array.from(s.nodes.position.subarray(i * 4, i * 4 + 3)); }, A.id);
const moved = Math.hypot(after[0] - before[0], after[1] - before[1], after[2] - before[2]);
check('drag moves node', moved > 1e-3, `d=${moved.toFixed(3)}`);
await page.keyboard.press('Meta+z');
await page.waitForTimeout(200);
const undone = await page.evaluate((id) => { const s = window.__tg.view.store, i = s.slotOf(id); return Array.from(s.nodes.position.subarray(i * 4, i * 4 + 3)); }, A.id);
check('undo restores drag', Math.hypot(undone[0] - before[0], undone[1] - before[1], undone[2] - before[2]) < 1e-4);

// dblclick empty adds node
const n0 = (await st()).nodes;
await page.mouse.dblclick(15, 700);
await page.waitForTimeout(400);
const n1 = (await st()).nodes;
check('dblclick empty adds a node', n1 === n0 + 1, `${n0} -> ${n1}`);

// alt-drag from A to empty creates node + edge (connectToNew), one undo step
const e0 = (await st()).edges;
await page.mouse.move(A.x, A.y);
await page.keyboard.down('Alt');
await page.mouse.down();
await page.mouse.move(A.x + 5, A.y + 120, { steps: 10 });
await page.mouse.up();
await page.keyboard.up('Alt');
await page.waitForTimeout(300);
const s2 = await st();
// the drop point may land on an existing node (snap) or empty space (connectToNew)
const addedNode = s2.nodes - n1;
check('alt-drag creates an edge (+ node when dropped on empty space)', s2.edges === e0 + 1 && (addedNode === 0 || addedNode === 1), `nodes ${s2.nodes} edges ${s2.edges}`);
await page.keyboard.press('Meta+z');
await page.waitForTimeout(200);
const s3 = await st();
check('undo removes the connect gesture in one step', s3.nodes === n1 && s3.edges === e0);
await page.keyboard.press('Meta+Shift+z');
await page.waitForTimeout(200);
const s4 = await st();
check('redo re-applies', s4.nodes === n1 + addedNode && s4.edges === e0 + 1);

// select A and delete it (with incident edges)
await page.mouse.click(A.x, A.y);
await page.waitForTimeout(200);
const deg = await page.evaluate((id) => { const s = window.__tg.view.store; return s.adjacency.degree(s.slotOf(id)); }, A.id);
const s5 = await st();
await page.keyboard.press('Delete');
await page.waitForTimeout(300);
const s6 = await st();
check('delete removes node and incident edges', s6.nodes === s5.nodes - 1 && s6.edges === s5.edges - deg, `deg=${deg} edges ${s5.edges}->${s6.edges}`);
await page.keyboard.press('Meta+z');
await page.waitForTimeout(200);
const s7 = await st();
check('undo delete restores node and edges', s7.nodes === s5.nodes && s7.edges === s5.edges);

// lasso select (shift-drag a box-ish polygon)
await page.keyboard.down('Shift');
await page.mouse.move(400, 250);
await page.mouse.down();
for (const [x, y] of [[800, 250], [800, 550], [400, 550], [400, 260]]) await page.mouse.move(x, y, { steps: 5 });
await page.mouse.up();
await page.keyboard.up('Shift');
await page.waitForTimeout(400);
const s8 = await st();
check('lasso selects nodes', s8.sel.nodes.length > 0, `n=${s8.sel.nodes.length}`);
await page.screenshot({ path: `${outDir}/interaction-${mode}-${s0.backend}.png` });

check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
