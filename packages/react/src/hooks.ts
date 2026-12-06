import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createGraphApi, type CameraState, type ChangeBatch, type EdgeId, type GraphApi, type GraphEvent, type GraphStore, type NodeId } from '@topo-graph/core';

/** Stable imperative API object; pass it to <GraphCanvas apiRef={api}>. */
export function useGraphApi(): GraphApi {
  const [api] = useState(() => createGraphApi(null));
  return api;
}

/** Subscribe to compact change batches (persistence, sync). Never receives arrays of the whole graph. */
export function useGraphChanges(store: GraphStore | null | undefined, cb: (batch: ChangeBatch) => void) {
  const ref = useRef(cb);
  ref.current = cb;
  useEffect(() => {
    if (!store) return;
    return store.onChange((b) => ref.current(b));
  }, [store]);
}

/** Undo/redo availability (and actions) for toolbars. */
export function useHistory(store: GraphStore | null | undefined) {
  const subscribe = (fn: () => void) => (store ? store.history.subscribe(fn) : () => {});
  const canUndo = useSyncExternalStore(subscribe, () => !!store?.history.canUndo, () => false);
  const canRedo = useSyncExternalStore(subscribe, () => !!store?.history.canRedo, () => false);
  return { canUndo, canRedo, undo: () => store?.history.undo(), redo: () => store?.history.redo() };
}

function useViewEvent<T>(api: GraphApi, event: 'selectionChange' | 'hover' | 'camera', get: () => T, initial: T): T {
  const cache = useRef<T>(initial);
  const [, force] = useState(0);
  useEffect(() => {
    let off: (() => void) | undefined;
    let raf = 0;
    const attach = () => {
      const v = api.view;
      if (!v) {
        raf = requestAnimationFrame(attach);
        return;
      }
      cache.current = get();
      force((x) => x + 1);
      off = v.events.on(event as never, () => {
        cache.current = get();
        force((x) => x + 1);
      });
    };
    attach();
    return () => {
      cancelAnimationFrame(raf);
      off?.();
    };
  }, [api, event]);
  return cache.current;
}

export function useSelection(api: GraphApi): { nodes: NodeId[]; edges: EdgeId[] } {
  return useViewEvent(api, 'selectionChange', () => api.view?.selection() ?? { nodes: [], edges: [] }, { nodes: [], edges: [] });
}

export function useHovered(api: GraphApi): GraphEvent | null {
  const [h, setH] = useState<GraphEvent | null>(null);
  useEffect(() => {
    let off: (() => void) | undefined;
    let raf = 0;
    const attach = () => {
      if (!api.view) {
        raf = requestAnimationFrame(attach);
        return;
      }
      off = api.view.events.on('hover', (e) => setH(e.kind === 'none' ? null : e));
    };
    attach();
    return () => {
      cancelAnimationFrame(raf);
      off?.();
    };
  }, [api]);
  return h;
}

/** Camera state, throttled to animation frames. */
export function useCamera(api: GraphApi): CameraState | null {
  const [s, setS] = useState<CameraState | null>(null);
  useEffect(() => {
    let off: (() => void) | undefined;
    let raf = 0, pending = false;
    const attach = () => {
      const v = api.view;
      if (!v) {
        raf = requestAnimationFrame(attach);
        return;
      }
      setS(v.camera.serialize());
      off = v.camera.subscribe(() => {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => {
          pending = false;
          setS(v.camera.serialize());
        });
      });
    };
    attach();
    return () => {
      cancelAnimationFrame(raf);
      off?.();
    };
  }, [api]);
  return s;
}
