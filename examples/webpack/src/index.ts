import { createGraphStore, mount } from '@topo-graph/core';

const host = document.createElement('div');
document.body.appendChild(host);
const store = createGraphStore({ nodes: { ids: [0] } });
void mount(host, store);
