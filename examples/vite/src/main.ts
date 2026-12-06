import { createGraphStore, mount, type MountResult, type GraphViewOptions } from '@topo-graph/core';
import { createLayout } from '@topo-graph/core/layout';
import { clusteredGraph } from './datasets';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
let current: MountResult | null = null;

async function load() {
  current?.dispose();
  const n = Number(params.get('n') ?? $<HTMLSelectElement>('size').value);
  const mode = (params.get('mode') ?? $<HTMLSelectElement>('mode').value) as '2d' | '3d';
  $<HTMLSelectElement>('size').value = String(n);
  $<HTMLSelectElement>('mode').value = mode;
  const t0 = performance.now();
  const ds = clusteredGraph(n, 10, mode === '2d' ? 2 : 3);
  if (params.has('random')) {
    // scramble positions so the force layout has something to do
    const P = ds.init.nodes!.position!;
    const R = Math.cbrt(n) * 4;
    for (let i = 0; i < P.length; i++) P[i] = mode === '2d' && i % 3 === 2 ? 0 : (Math.random() - 0.5) * R;
  }
  const layoutType = (params.get('layout') ?? $<HTMLSelectElement>('layout').value) as 'none' | 'force';
  $<HTMLSelectElement>('layout').value = layoutType;
  const t1 = performance.now();
  const store = createGraphStore(ds.init);
  const t2 = performance.now();
  const opts: GraphViewOptions = {
    mode,
    quality: (params.get('quality') ?? $<HTMLSelectElement>('quality').value) as GraphViewOptions['quality'],
    backend: (params.get('backend') as GraphViewOptions['backend']) ?? 'auto',
    labels: { column: 'label', maxVisible: 400 },
    edgeStyle: { opacity: 0.22, widthPx: 1, arrows: 'never' },
    highlight: { onHover: 'neighbors', hops: 1, dimOthers: 0.18 },
    editing: { connectModifier: 'alt' },
    continuous: params.has('continuous'),
    createLayout,
    layout: { type: layoutType, dims: mode === '2d' ? 2 : 3, linkDistance: 12, charge: -12, multilevel: true, backend: (params.get('lb') as 'cpu' | 'gpu') ?? 'auto' },
  };
  current = await mount($('app'), store, opts);
  const t3 = performance.now();
  (window as any).__tg = current;
  console.log(`[demo] generate ${(t1 - t0).toFixed(0)}ms store ${(t2 - t1).toFixed(0)}ms mount ${(t3 - t2).toFixed(0)}ms backend=${current.view.backend.kind}`);
  let frames = 0, acc = 0, last = performance.now();
  current.view.events.on('frame', ({ dt }) => {
    frames++;
    acc += dt;
    const t = performance.now();
    if (t - last > 500) {
      const v = current!.view;
      const s = v.backend.stats;
      $('stats').textContent =
        `${v.backend.kind}  ${ds.nodeCount.toLocaleString()} nodes  ${ds.edgeCount.toLocaleString()} edges\n` +
        `frame ${(acc / frames).toFixed(1)} ms  gpu ${s.gpuMs?.toFixed(2) ?? '–'} ms  q${v.governor.level}\n` +
        `visible ${s.visibleNodes.toLocaleString()} n / ${s.visibleEdges.toLocaleString()} e\n` +
        `selected ${v.selectedNodes.size}  undo ${store.history.canUndo ? 'yes' : 'no'}\n` +
        `layout ${v.layout ? (v.layout.hot ? 'running' : 'asleep') : 'off'}  ${s.passMs.layout ? s.passMs.layout.toFixed(1) + ' ms' : ''} it=${(v.layout as any)?.iterations ?? 0}`;
      frames = 0;
      acc = 0;
      last = t;
    }
  });
}

for (const id of ['size', 'mode']) $(id).addEventListener('change', () => { params.delete('n'); params.delete('mode'); load(); });
$('quality').addEventListener('change', (e) => current?.view.setOptions({ quality: (e.target as HTMLSelectElement).value as any }));
$('layout').addEventListener('change', (e) => {
  const t = (e.target as HTMLSelectElement).value as 'none' | 'force';
  const v = current?.view;
  if (!v) return;
  v.setLayout({ type: t, dims: v.camera.mode === '2d' ? 2 : 3, linkDistance: 12, charge: -12 });
  if (t === 'force') v.layout?.relayout('all');
});
$('fit').onclick = () => current?.api.camera.fit();
$('undo').onclick = () => current?.api.undo();
$('redo').onclick = () => current?.api.redo();
$('shot').onclick = async () => {
  const b = await current?.api.screenshot({ scale: 2 });
  if (b) window.open(URL.createObjectURL(b));
};
load().catch((e) => {
  console.error(e);
  $('stats').textContent = String(e);
});
