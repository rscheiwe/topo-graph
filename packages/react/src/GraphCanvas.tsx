import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  GraphView,
  createGraphApi,
  type EdgeStyle,
  type EditingOptions,
  type GraphApi,
  type GraphEvent,
  type GraphStore,
  type GraphViewOptions,
  type HighlightOptions,
  type LabelOptions,
  type LayoutOptions,
  type NodeId,
  type NodeStyle,
  type QualityPreset,
  type RenderMode,
  type EdgeId,
  type BackendKind,
} from '@topo-graph/core';
import * as layoutModule from '@topo-graph/core/layout';
import { useControlledStore, type ControlledProps } from './controlled';
import { OverlayLayer, type OverlayOptions } from './overlay';

export interface GraphCanvasProps extends ControlledProps {
  store?: GraphStore;
  mode?: RenderMode;
  quality?: QualityPreset;
  backend?: 'auto' | BackendKind;
  layout?: LayoutOptions;
  nodeStyle?: NodeStyle;
  edgeStyle?: EdgeStyle;
  labels?: LabelOptions | false;
  highlight?: HighlightOptions;
  editing?: EditingOptions | false;
  overlay?: OverlayOptions;
  background?: string;
  accent?: string;
  /** Accepted for API compatibility; rendering runs on the main thread with a time-sliced scheduler when worker rendering is unavailable. */
  renderInWorker?: boolean;
  apiRef?: GraphApi | { current: GraphApi | null };
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
  onNodeClick?: (e: GraphEvent) => void;
  onNodeDoubleClick?: (e: GraphEvent) => void;
  onNodeContextMenu?: (e: GraphEvent) => void;
  onEdgeClick?: (e: GraphEvent) => void;
  onEdgeContextMenu?: (e: GraphEvent) => void;
  onBackgroundClick?: (e: GraphEvent) => void;
  onHover?: (e: GraphEvent) => void;
  onSelectionChange?: (sel: { nodes: NodeId[]; edges: EdgeId[] }) => void;
  onReady?: (api: GraphApi) => void;
  onError?: (e: Error) => void;
  onFallback?: (reason: string) => void;
}

const isApi = (x: unknown): x is GraphApi => !!x && typeof (x as GraphApi)._bind === 'function';

/**
 * <GraphCanvas>: creates the renderer once (StrictMode-safe idempotent init/dispose) and syncs props
 * by identity. Heavy arrays never pass through React state; the store is the source of truth.
 */
export function GraphCanvas(props: GraphCanvasProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState<GraphView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  const controlledStore = useControlledStore(props);
  const store = props.store ?? controlledStore;

  // create / dispose (one renderer per store + backend)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !store) return;
    let disposed = false;
    let v: GraphView | null = null;
    const p = propsRef.current;
    if (p.renderInWorker && typeof console !== 'undefined') console.info('[topo-graph] renderInWorker: running on the main thread with a time-sliced scheduler');
    GraphView.create(canvas, store, toOptions(p))
      .then((created) => {
        if (disposed) {
          created.dispose();
          return;
        }
        v = created;
        setView(created);
      })
      .catch((e: Error) => {
        if (disposed) return;
        setError(e.message);
        propsRef.current.onError?.(e);
      });
    return () => {
      disposed = true;
      v?.dispose();
      setView(null);
    };
  }, [store, props.backend]);

  // bind api + events
  useEffect(() => {
    if (!view) return;
    const p = propsRef.current;
    const api = isApi(p.apiRef) ? p.apiRef : createGraphApi(view);
    api._bind(view);
    if (p.apiRef && !isApi(p.apiRef)) (p.apiRef as { current: GraphApi | null }).current = api;
    const ev = view.events;
    const fwd = <K extends keyof GraphCanvasProps>(name: K) => (e: any): void => (propsRef.current[name] as ((x: unknown) => void) | undefined)?.(e);
    const offs = [
      ev.on('nodeClick', fwd('onNodeClick')),
      ev.on('nodeDoubleClick', fwd('onNodeDoubleClick')),
      ev.on('nodeContextMenu', fwd('onNodeContextMenu')),
      ev.on('edgeClick', fwd('onEdgeClick')),
      ev.on('edgeContextMenu', fwd('onEdgeContextMenu')),
      ev.on('backgroundClick', fwd('onBackgroundClick')),
      ev.on('hover', fwd('onHover')),
      ev.on('selectionChange', fwd('onSelectionChange')),
      ev.on('fallback', (e) => propsRef.current.onFallback?.(e.reason)),
    ];
    p.onReady?.(api);
    return () => {
      for (const o of offs) o();
      api._bind(null);
    };
  }, [view]);

  // prop sync by identity: only changed groups are pushed
  const { mode, quality, nodeStyle, edgeStyle, labels, highlight, editing, background, accent, layout } = props;
  useLayoutEffect(() => {
    if (!view) return;
    view.setOptions({ quality, nodeStyle, edgeStyle, labels, highlight, editing, background, accent });
  }, [view, quality, nodeStyle, edgeStyle, labels, highlight, editing, background, accent]);
  useLayoutEffect(() => {
    if (view && mode && view.camera.mode !== mode) view.setMode(mode);
  }, [view, mode]);
  const layoutKey = layout ? JSON.stringify(layout) : 'none';
  useEffect(() => {
    if (!view) return;
    if (layout && layout.type !== 'none') view.setLayout(layout);
    else if (view.layout) view.setLayout({ type: 'none' });
  }, [view, layoutKey]);

  return (
    <div ref={hostRef} className={props.className} style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden', ...props.style }}>
      <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block' }} />
      {view && props.overlay && createPortal(<OverlayLayer view={view} options={props.overlay} />, hostRef.current!)}
      {error && (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', font: '14px system-ui', color: '#888' }}>
          This graph needs WebGPU or WebGL2, which this browser does not provide.
        </div>
      )}
      {props.children}
    </div>
  );
}

function toOptions(p: GraphCanvasProps): GraphViewOptions {
  const createLayout = (layoutModule as { createLayout?: GraphViewOptions['createLayout'] }).createLayout;
  return {
    mode: p.mode,
    quality: p.quality ?? 'auto',
    backend: p.backend,
    nodeStyle: p.nodeStyle,
    edgeStyle: p.edgeStyle,
    labels: p.labels,
    highlight: p.highlight,
    editing: p.editing,
    background: p.background,
    accent: p.accent,
    layout: p.layout,
    createLayout,
    onError: (e) => p.onError?.(e),
    onFallback: (r) => p.onFallback?.(r),
  };
}
