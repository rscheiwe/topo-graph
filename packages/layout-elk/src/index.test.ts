import { describe, expect, it } from 'vitest';
import { createGraphStore } from '@topo-graph/core';
import { layeredLayout, LayeredLayoutTooLargeError } from './index';

// run ELK in-process for tests (elk.bundled has a synchronous fake worker)
const elk = async () => {
  const { default: ELK } = await import('elkjs/lib/elk.bundled.js');
  return new ELK() as never;
};

describe('layeredLayout', () => {
  it('places a chain on distinct layers (top-down)', async () => {
    const s = createGraphStore({ dims: 2, nodes: { ids: [0, 1, 2, 3] }, edges: { source: [0, 1, 2], target: [1, 2, 3] } });
    const pos = await layeredLayout(s, { elk });
    const ys = [0, 1, 2, 3].map((id) => pos[s.slotOf(id) * 4 + 1]);
    expect(ys[0]).toBeGreaterThan(ys[1]);
    expect(ys[1]).toBeGreaterThan(ys[2]);
    expect(ys[2]).toBeGreaterThan(ys[3]);
  });
  it('refuses above the cap', async () => {
    const ids = Array.from({ length: 20 }, (_, i) => i);
    const s = createGraphStore({ nodes: { ids } });
    await expect(layeredLayout(s, { elk, maxNodes: 10 })).rejects.toBeInstanceOf(LayeredLayoutTooLargeError);
  });
});
