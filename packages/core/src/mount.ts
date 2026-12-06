import { createGraphApi, type GraphApi } from './api';
import type { GraphStore } from './types';
import { GraphView, type GraphViewOptions } from './view';

export interface MountResult {
  view: GraphView;
  api: GraphApi;
  canvas: HTMLCanvasElement;
  dispose(): void;
}

/**
 * Framework-agnostic entry: create a canvas inside `element` and start rendering `store`.
 * Vue / Svelte / web-component wrappers (M7) are thin layers over this.
 */
export async function mount(element: HTMLElement, store: GraphStore, options: GraphViewOptions = {}): Promise<MountResult> {
  const canvas = document.createElement('canvas');
  canvas.className = 'topo-graph-canvas';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.display = 'block';
  if (getComputedStyle(element).position === 'static') element.style.position = 'relative';
  element.appendChild(canvas);
  try {
    const view = await GraphView.create(canvas, store, options);
    const api = createGraphApi(view);
    return {
      view,
      api,
      canvas: view.canvas,
      dispose() {
        view.dispose();
        view.canvas.remove();
      },
    };
  } catch (e) {
    canvas.remove();
    const msg = document.createElement('div');
    msg.className = 'topo-graph-error';
    msg.textContent = 'This graph needs WebGPU or WebGL2, which this browser does not provide.';
    msg.style.cssText = 'display:flex;align-items:center;justify-content:center;height:100%;font:14px system-ui;color:#888';
    element.appendChild(msg);
    options.onError?.(e as Error);
    throw e;
  }
}
