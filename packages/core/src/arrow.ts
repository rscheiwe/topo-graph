import { createGraphStore } from './store';
import type { GraphStore, GraphStoreInit } from './types';

/**
 * Apache Arrow ingest (spec F2). Duck-typed against apache-arrow's Table (getChild(name).toArray(),
 * numRows) so `apache-arrow` stays an optional peer dependency. Numeric columns are used zero-copy
 * when their type already matches (Float32 positions, Uint32 ids / endpoints).
 */
export interface ArrowLikeTable {
  numRows: number;
  getChild(name: string): { toArray(): ArrayLike<unknown> } | null;
}

export interface ArrowMapping {
  id?: string;
  source?: string;
  target?: string;
  x?: string;
  y?: string;
  z?: string;
  color?: string;
  size?: string;
  label?: string;
  /** extra node attribute columns to carry over */
  attrs?: string[];
}

const col = (t: ArrowLikeTable, name?: string) => (name ? t.getChild(name)?.toArray() : undefined);

/**
 * Build a store from Arrow tables. Pass a nodes table and an edges table, or a single edges table
 * (node ids are then inferred from the endpoints).
 */
export function graphStoreFromArrow(
  tables: { nodes?: ArrowLikeTable; edges?: ArrowLikeTable } | ArrowLikeTable,
  m: ArrowMapping = {},
  extra: Omit<GraphStoreInit, 'nodes' | 'edges'> = {},
): GraphStore {
  const t = 'getChild' in tables ? { edges: tables as ArrowLikeTable } : tables;
  const map = { id: 'id', source: 'source', target: 'target', x: 'x', y: 'y', z: 'z', ...m };
  const init: GraphStoreInit = { ...extra };
  let src = t.edges ? col(t.edges, map.source) : undefined;
  let dst = t.edges ? col(t.edges, map.target) : undefined;

  if (t.nodes) {
    const n = t.nodes.numRows;
    const ids = col(t.nodes, map.id) ?? Uint32Array.from({ length: n }, (_, i) => i);
    const xs = col(t.nodes, map.x), ys = col(t.nodes, map.y), zs = col(t.nodes, map.z);
    let position: Float32Array | undefined;
    if (xs && ys) {
      position = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        position[i * 3] = Number(xs[i]);
        position[i * 3 + 1] = Number(ys[i]);
        position[i * 3 + 2] = zs ? Number(zs[i]) : 0;
      }
    }
    const colorCol = col(t.nodes, map.color);
    const sizeCol = col(t.nodes, map.size);
    const attrs: Record<string, ArrayLike<unknown>> = {};
    if (map.label) {
      const l = col(t.nodes, map.label);
      if (l) attrs.label = l;
    }
    for (const a of m.attrs ?? []) {
      const c = col(t.nodes, a);
      if (c) attrs[a] = c;
    }
    init.nodes = {
      ids: (ids instanceof Uint32Array ? ids : Array.from(ids as ArrayLike<string | number>)) as GraphStoreInit['nodes'] extends infer N ? N extends { ids: infer I } ? I : never : never,
      position,
      color: colorCol instanceof Uint32Array ? colorCol : undefined,
      size: sizeCol instanceof Float32Array ? sizeCol : sizeCol ? Float32Array.from(sizeCol as ArrayLike<number>) : undefined,
      attrs,
    };
  } else if (src && dst) {
    // infer nodes from endpoints
    const seen = new Map<unknown, number>();
    const ids: unknown[] = [];
    for (const a of [src, dst]) for (let i = 0; i < a.length; i++) if (!seen.has(a[i])) {
      seen.set(a[i], ids.length);
      ids.push(a[i]);
    }
    init.nodes = { ids: ids as (string | number)[] };
  }
  if (src && dst) {
    const asIds = (a: ArrayLike<unknown>) => (a instanceof Uint32Array || a instanceof Int32Array || a instanceof Float64Array ? a : Array.from(a as ArrayLike<string | number>));
    init.edges = { source: asIds(src) as never, target: asIds(dst) as never };
    src = dst = undefined;
  }
  return createGraphStore(init);
}
