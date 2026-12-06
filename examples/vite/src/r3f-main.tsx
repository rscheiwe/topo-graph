import { useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { Canvas } from '@react-three/fiber';
import { createGraphStore } from '@topo-graph/core';
import { GraphLayer } from '@topo-graph/r3f';
import { clusteredGraph } from './datasets';

function Scene() {
  const store = useMemo(() => createGraphStore(clusteredGraph(20_000, 4, 3).init), []);
  return (
    <>
      <GraphLayer store={store} sizeScale={1} edgeOpacity={0.15} />
      {/* composes with ordinary three.js content */}
      <mesh position={[0, -260, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[1400, 1400]} />
        <meshBasicMaterial color="#161a22" />
      </mesh>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <Canvas camera={{ position: [0, 150, 700], fov: 45, near: 1, far: 5000 }} gl={{ antialias: true }}>
    <color attach="background" args={['#0e0f13']} />
    <Scene />
  </Canvas>,
);
