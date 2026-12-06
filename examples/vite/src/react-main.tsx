import { StrictMode, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  GraphCanvas,
  createGraphStore,
  useGraphApi,
  useGraphChanges,
  useHistory,
  useSelection,
  applyNodeChanges,
  applyEdgeChanges,
  addEdge,
  type FlowNode,
  type FlowEdge,
} from '@topo-graph/react';
import { clusteredGraph } from './datasets';

const btn: React.CSSProperties = { background: '#1b1e27', color: 'inherit', border: '1px solid #30364a', borderRadius: 6, padding: '3px 8px', cursor: 'pointer' };

function StoreDemo() {
  const store = useMemo(() => createGraphStore(clusteredGraph(50_000, 6, 3).init), []);
  const api = useGraphApi();
  const [log, setLog] = useState<string[]>([]);
  const [mode, setMode] = useState<'2d' | '3d'>('3d');
  const sel = useSelection(api);
  const hist = useHistory(store);
  useGraphChanges(store, (batch) => setLog((l) => [`${batch.source}: ${batch.ops.map((o) => o.type).join(', ')}`, ...l].slice(0, 6)));
  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      <GraphCanvas
        store={store}
        mode={mode}
        quality="auto"
        layout={{ type: 'force', dims: 3, multilevel: true, incremental: { hops: 2, alpha: 0.3 } }}
        nodeStyle={{ shading: 'studio', ao: true, outline: { width: 1 }, rim: 0.4 }}
        edgeStyle={{ curve: 0, arrows: 'auto', opacity: 0.25, widthPx: 1 }}
        labels={{ column: 'label', maxVisible: 300, priority: 'size' }}
        highlight={{ onHover: 'neighbors', hops: 1, dimOthers: 0.15 }}
        editing={{
          addNodeOn: 'dblclick-empty',
          connectOn: 'drag-from-node',
          connectModifier: 'alt',
          deleteKeys: ['Backspace', 'Delete'],
          isValidConnection: (src, dst) => src !== dst,
          createNode: (at) => ({ id: crypto.randomUUID(), position: at }),
        }}
        overlay={{ max: 30, minRadiusPx: 28, render: (n) => <NodeCard id={String(n.id)} /> }}
        onNodeDoubleClick={(e) => e.id !== undefined && api.focus(e.id)}
        apiRef={api}
      />
      <div style={{ position: 'absolute', top: 12, left: 12, background: 'rgba(18,20,26,.88)', border: '1px solid #262a35', borderRadius: 10, padding: 10, width: 260 }}>
        <b>@topo-graph/react</b> — store mode, 50k nodes
        <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
          <button style={btn} onClick={() => setMode(mode === '3d' ? '2d' : '3d')}>{mode === '3d' ? '2D' : '3D'}</button>
          <button style={btn} disabled={!hist.canUndo} onClick={hist.undo}>Undo</button>
          <button style={btn} disabled={!hist.canRedo} onClick={hist.redo}>Redo</button>
          <button style={btn} onClick={() => api.camera.fit(sel.nodes.length ? sel.nodes : undefined)}>Fit</button>
          <button style={btn} onClick={() => api.relayout({ scope: 'all' })}>Relayout</button>
        </div>
        <div id="sel" style={{ marginTop: 8, color: '#9aa3b5' }}>selected: {sel.nodes.length} nodes, {sel.edges.length} edges</div>
        <div id="log" style={{ marginTop: 6, color: '#7d8597', fontSize: 12, whiteSpace: 'pre' }}>{log.join('\n')}</div>
      </div>
    </div>
  );
}

function NodeCard({ id }: { id: string }) {
  return (
    <div style={{ background: 'rgba(20,22,30,.9)', border: '1px solid #3a4157', borderRadius: 8, padding: '4px 8px', fontSize: 11, whiteSpace: 'nowrap', transform: 'translateY(-150%)' }}>
      node <b>{id}</b>
    </div>
  );
}

function ControlledDemo() {
  const [nodes, setNodes] = useState<FlowNode[]>(() =>
    Array.from({ length: 40 }, (_, i) => ({ id: `n${i}`, position: { x: Math.cos(i / 6.366) * (20 + i), y: Math.sin(i / 6.366) * (20 + i), z: 0 }, data: { label: `Node ${i}` }, size: 2 + (i % 4) })),
  );
  const [edges, setEdges] = useState<FlowEdge[]>(() => Array.from({ length: 39 }, (_, i) => ({ id: `e${i}`, source: `n${i}`, target: `n${i + 1}` })));
  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      <GraphCanvas
        nodes={nodes}
        edges={edges}
        mode="2d"
        onNodesChange={(c) => setNodes((n) => applyNodeChanges(c, n))}
        onEdgesChange={(c) => setEdges((e) => applyEdgeChanges(c, e))}
        onConnect={(c) => setEdges((e) => addEdge(c, e))}
        labels={{ column: 'label' }}
      />
      <div id="ctl" style={{ position: 'absolute', top: 12, left: 12, background: 'rgba(18,20,26,.88)', padding: 10, borderRadius: 10 }}>
        controlled mode: {nodes.length} nodes / {edges.length} edges (React state)
      </div>
    </div>
  );
}

function App() {
  const controlled = new URLSearchParams(location.search).has('controlled');
  return controlled ? <ControlledDemo /> : <StoreDemo />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
