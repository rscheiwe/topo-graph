import { mount, type GraphStore, type GraphViewOptions, type MountResult } from '@topo-graph/core';

export interface GraphActionOptions { store: GraphStore; options?: GraphViewOptions; onReady?: (result: MountResult) => void; onError?: (error: unknown) => void; }

/** Svelte action wrapper around the framework-agnostic core mount(). */
export function graph(node: HTMLElement, config: GraphActionOptions) {
  let result: MountResult | undefined;
  mount(node, config.store, config.options).then(value => { result = value; config.onReady?.(value); }).catch(config.onError);
  return { update(next: GraphActionOptions) { config = next; }, destroy() { result?.dispose(); } };
}

export const useGraph = graph;
