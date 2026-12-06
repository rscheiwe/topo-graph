import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createGraphStore, GraphCanvas } from './index';

describe('SSR safety', () => {
  it('imports and server-renders without touching window', () => {
    expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined');
    const store = createGraphStore({ nodes: { ids: [1, 2] }, edges: { source: [1], target: [2] } });
    const html = renderToString(<GraphCanvas store={store} mode="3d" />);
    expect(html).toContain('<canvas');
  });
});
