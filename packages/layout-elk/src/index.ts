import { NodeFlag, type GraphStore, type GraphView } from '@topo-graph/core';

/**
 * Layered (hierarchical) layout plugin (spec T32): runs elkjs in a Web Worker for directed graphs
 * up to `maxNodes` (default 10k) and returns stride-4 positions by slot. Above the cap it refuses
 * with a clear error; force layout stays the default.
 */
export interface LayeredOptions {
  direction?: 'DOWN' | 'UP' | 'RIGHT' | 'LEFT';
  /** world units between layers / nodes */
  layerSpacing?: number;
  nodeSpacing?: number;
  maxNodes?: number;
  /** only lay out these node ids (others keep their positions) */
  ids?: (string | number)[];
  /** custom ELK instance factory (tests / bundlers without worker URL support) */
  elk?: () => Promise<{ layout(graph: unknown): Promise<ElkResult> }>;
  /** extra elk layoutOptions */
  elkOptions?: Record<string, string>;
}

interface ElkResult {
  children?: { id: string; x?: number; y?: number; width?: number; height?: number }[];
}

export class LayeredLayoutTooLargeError extends Error {}

async function defaultElk() {
  const { default: ELK } = await import('elkjs/lib/elk-api.js');
  return new ELK({
    workerFactory: () => new Worker(new URL('elkjs/lib/elk-worker.min.js', import.meta.url), { type: 'classic' }),
  } as never) as unknown as { layout(g: unknown): Promise<ElkResult> };
}

export async function layeredLayout(store: GraphStore, opts: LayeredOptions = {}): Promise<Float32Array> {
  const max = opts.maxNodes ?? 10_000;
  const F = store.nodes.flags;
  const include = new Set<number>();
  if (opts.ids) for (const id of opts.ids) {
    const s = store.slotOf(id);
    if (s >= 0) include.add(s);
  }
  else for (let i = 0; i < store.nodeHighWater; i++) if (!(F[i] & NodeFlag.DEAD)) include.add(i);
  if (include.size > max) {
    throw new LayeredLayoutTooLargeError(`Layered layout is limited to ${max} nodes (got ${include.size}). Use the force layout or pass a subset via { ids }.`);
  }
  const children = [...include].map((s) => {
    const d = Math.max(2, store.nodes.size[s] * 2);
    return { id: String(s), width: d, height: d };
  });
  const edges: { id: string; sources: string[]; targets: string[] }[] = [];
  for (let e = 0; e < store.edgeHighWater; e++) {
    if (store.edges.flags[e] & 16) continue;
    const a = store.edges.src[e], b = store.edges.dst[e];
    if (include.has(a) && include.has(b) && a !== b) edges.push({ id: `e${e}`, sources: [String(a)], targets: [String(b)] });
  }
  const elk = await (opts.elk ?? defaultElk)();
  const res = await elk.layout({
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': opts.direction ?? 'DOWN',
      'elk.layered.spacing.nodeNodeBetweenLayers': String(opts.layerSpacing ?? 40),
      'elk.spacing.nodeNode': String(opts.nodeSpacing ?? 12),
      ...opts.elkOptions,
    },
    children,
    edges,
  });
  const out = store.nodes.position.slice(0, store.nodeHighWater * 4);
  // center the result on the current centroid of the laid-out nodes
  let cx = 0, cy = 0, rx = 0, ry = 0, n = 0;
  for (const s of include) {
    cx += out[s * 4];
    cy += out[s * 4 + 1];
  }
  for (const c of res.children ?? []) {
    rx += (c.x ?? 0) + (c.width ?? 0) / 2;
    ry += (c.y ?? 0) + (c.height ?? 0) / 2;
    n++;
  }
  if (!n) return out;
  cx /= include.size;
  cy /= include.size;
  rx /= n;
  ry /= n;
  for (const c of res.children ?? []) {
    const s = Number(c.id);
    out[s * 4] = (c.x ?? 0) + (c.width ?? 0) / 2 - rx + cx;
    out[s * 4 + 1] = -((c.y ?? 0) + (c.height ?? 0) / 2 - ry) + cy; // ELK y grows downward
    out[s * 4 + 2] = 0;
  }
  return out;
}

/** Run the layered layout and animate the view to it (one undo step). Stops any running force layout. */
export async function applyLayeredLayout(view: GraphView, opts: LayeredOptions & { duration?: number } = {}) {
  const target = await layeredLayout(view.store, opts);
  view.layout?.stop();
  view.animatePositions(target, opts.duration ?? 700, true);
  return target;
}
