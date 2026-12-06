// Deterministic scenes for golden-image tests (spec V1, V4, V6, V8). ?scene=<name>&backend=<kind>
import { createGraphStore, mount, packColor, type GraphStoreInit, type GraphViewOptions } from '@topo-graph/core';

const q = new URLSearchParams(location.search);
const scene = q.get('scene') ?? 'spheres';
const backend = (q.get('backend') ?? 'webgpu') as GraphViewOptions['backend'];

function spheres(): [GraphStoreInit, GraphViewOptions, (api: any) => void] {
  // V1: overlapping spheres close-up — intersections must be curves, silhouettes exact circles
  const ids = new Uint32Array([0, 1, 2, 3, 4]);
  const position = new Float32Array([0, 0, 0, 1.4, 0.3, 0.2, -1.2, 0.6, -0.4, 0.3, -1.3, 0.5, 0.2, 1.4, -0.8]);
  const color = Uint32Array.from([packColor(76, 154, 255), packColor(255, 139, 61), packColor(54, 179, 126), packColor(229, 72, 77), packColor(167, 139, 250)]);
  const size = new Float32Array([1.1, 0.9, 1.0, 0.8, 0.7]);
  return [{ dims: 3, nodes: { ids, position, color, size } }, { mode: '3d', quality: 'high', labels: false }, (api) => api.camera.set({ target: [0, 0, 0], distance: 7, yaw: 0.5, pitch: 0.3 })];
}

function edgeFan(): [GraphStoreInit, GraphViewOptions, (api: any) => void] {
  // V4: fan of 1-px edges — no stair-stepping or moiré; thin edges fade by coverage
  const N = 90;
  const ids = new Uint32Array(N + 1);
  const position = new Float32Array((N + 1) * 3);
  const size = new Float32Array(N + 1).fill(0.4);
  const src = new Uint32Array(N), dst = new Uint32Array(N), width = new Float32Array(N);
  for (let i = 0; i <= N; i++) ids[i] = i;
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI;
    position[(i + 1) * 3] = Math.cos(a) * 140;
    position[(i + 1) * 3 + 1] = Math.sin(a) * 140 - 60;
    src[i] = 0;
    dst[i] = i + 1;
    width[i] = 0.4 + (i % 3) * 0.6;
  }
  position[1] = -60;
  return [
    { dims: 2, nodes: { ids, position, size }, edges: { source: src, target: dst, width, bySlot: true } },
    { mode: '2d', quality: 'high', labels: false, edgeStyle: { opacity: 0.9, arrows: 'never' } },
    (api) => api.camera.set({ target: [0, 0, 0], zoom: 2 }),
  ];
}

function labels(): [GraphStoreInit, GraphViewOptions, (api: any) => void] {
  // V6: labels never overlap
  const N = 60;
  const ids = new Uint32Array(N), position = new Float32Array(N * 3), size = new Float32Array(N).fill(1.2);
  const label: string[] = [];
  for (let i = 0; i < N; i++) {
    ids[i] = i;
    position[i * 3] = ((i * 37) % 23) * 9 - 100;
    position[i * 3 + 1] = Math.floor(i / 6) * 12 - 60;
    label.push(['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta'][i % 6] + ' ' + i);
  }
  return [{ dims: 2, nodes: { ids, position, size, attrs: { label } } }, { mode: '2d', quality: 'high', labels: { column: 'label', maxVisible: 1000 } }, (api) => api.camera.set({ target: [0, 0, 0], zoom: 2.6 })];
}

function editing(): [GraphStoreInit, GraphViewOptions, (api: any) => void] {
  // V8: selected + new node highlight distinct (accent)
  const ids = new Uint32Array([0, 1, 2]);
  const position = new Float32Array([-30, 0, 0, 30, 0, 0, 0, 30, 0]);
  return [
    { dims: 2, nodes: { ids, position, size: new Float32Array([5, 5, 5]) }, edges: { source: new Uint32Array([0]), target: new Uint32Array([1]), bySlot: true } },
    { mode: '2d', quality: 'high', labels: false },
    (api) => {
      api.camera.set({ target: [0, 5, 0], zoom: 5 });
      api.select([0]);
      api.addNodes({ ids: ['new'], position: [0, -25, 0], size: [5] });
      api.connect(1, 'new');
    },
  ];
}

const scenes: Record<string, () => [GraphStoreInit, GraphViewOptions, (api: any) => void]> = { spheres, edgeFan, labels, editing };
const [init, opts, setup] = scenes[scene]();
const store = createGraphStore(init);
mount(document.getElementById('app')!, store, { ...opts, backend, pixelRatio: 1, background: '#0e0f13' }).then(({ api, view }) => {
  setup(api);
  (window as any).__tg_api = api;
  // let pop-in animations and label fades settle, then signal readiness
  const settle = () => {
    if (view.labels?.animating) {
      view.invalidate();
      setTimeout(settle, 50);
      return;
    }
    setTimeout(() => ((window as any).__ready = true), 100);
  };
  setTimeout(settle, 700);
});
