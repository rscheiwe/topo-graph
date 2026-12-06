'use client';

import { GraphCanvas } from '@topo-graph/react';
import { createGraphStore } from '@topo-graph/core';

const store = createGraphStore({ nodes: { ids: [0, 1], position: new Float32Array([0, 0, 0, 40, 0, 0]) }, edges: { source: [0], target: [1] } });

export default function Page() { return <main style={{ width: '100vw', height: '100vh' }}><GraphCanvas store={store} /></main>; }
