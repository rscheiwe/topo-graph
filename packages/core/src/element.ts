import { mount, type MountResult } from './mount';
import type { GraphStore } from './types';
import type { GraphViewOptions } from './view';

/**
 * `<graph-canvas>` custom element over mount() (spec T41). Framework-free usage:
 *
 *   import { defineGraphCanvasElement } from '@topo-graph/core';
 *   defineGraphCanvasElement();
 *   const el = document.querySelector('graph-canvas');
 *   el.options = { mode: '3d' };
 *   el.store = createGraphStore({...});
 *
 * Attributes: mode ("2d" | "3d"), quality. Events: "ready" (detail: MountResult), plus every
 * GraphView event re-dispatched as a DOM CustomEvent ("nodeClick", "selectionChange", ...).
 */
export function defineGraphCanvasElement(tag = 'graph-canvas') {
  if (typeof customElements === 'undefined' || customElements.get(tag)) return;
  class GraphCanvasElement extends HTMLElement {
    static observedAttributes = ['mode', 'quality'];
    private _store: GraphStore | null = null;
    private _options: GraphViewOptions = {};
    private mounted: MountResult | null = null;
    private pending: Promise<void> | null = null;

    get store() {
      return this._store;
    }
    set store(s: GraphStore | null) {
      this._store = s;
      this.remount();
    }
    get options() {
      return this._options;
    }
    set options(o: GraphViewOptions) {
      this._options = o;
      if (this.mounted) this.mounted.view.setOptions(o);
    }
    get view() {
      return this.mounted?.view ?? null;
    }
    get api() {
      return this.mounted?.api ?? null;
    }

    connectedCallback() {
      if (!this.style.display) this.style.display = 'block';
      this.remount();
    }
    disconnectedCallback() {
      this.mounted?.dispose();
      this.mounted = null;
    }
    attributeChangedCallback(name: string, _old: string | null, value: string | null) {
      if (name === 'mode' && value && this.mounted) this.mounted.view.setMode(value as '2d' | '3d');
      if (name === 'quality' && value && this.mounted) this.mounted.view.setOptions({ quality: value as GraphViewOptions['quality'] });
    }

    private remount() {
      if (!this.isConnected || !this._store) return;
      const store = this._store;
      const run = async () => {
        this.mounted?.dispose();
        this.mounted = null;
        const mode = (this.getAttribute('mode') as '2d' | '3d' | null) ?? this._options.mode;
        const quality = (this.getAttribute('quality') as GraphViewOptions['quality'] | null) ?? this._options.quality;
        const r = await mount(this, store, { ...this._options, mode, quality });
        if (store !== this._store) {
          r.dispose();
          return;
        }
        this.mounted = r;
        const names = ['nodeClick', 'nodeDoubleClick', 'nodeContextMenu', 'edgeClick', 'edgeContextMenu', 'backgroundClick', 'hover', 'selectionChange'] as const;
        for (const n of names) r.view.events.on(n, (detail) => this.dispatchEvent(new CustomEvent(n, { detail })));
        this.dispatchEvent(new CustomEvent('ready', { detail: r }));
      };
      this.pending = (this.pending ?? Promise.resolve()).then(run, run);
    }
  }
  customElements.define(tag, GraphCanvasElement);
}
