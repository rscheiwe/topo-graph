import { useEffect, useRef, useState, type ReactNode } from 'react';
import { NodeFlag, type GraphView, type NodeId } from '@topo-graph/core';

export interface OverlayNode {
  id: NodeId;
  slot: number;
  /** projected radius in css px */
  radiusPx: number;
}

export interface OverlayOptions {
  /** max simultaneous React overlays (default 200) */
  max?: number;
  /** min projected radius (px) before a node gets an overlay (default 18) */
  minRadiusPx?: number;
  render: (node: OverlayNode) => ReactNode;
}

/**
 * HTML overlay (spec F19 / T31): real React components for a bounded set of nodes
 * (selected, pinned, then nearest the camera above a min screen size).
 * Membership is recomputed at most every 150 ms; positions update every frame via CSS transforms
 * without React re-renders. Below the min size the impostor shows instead (LOD handoff).
 */
export function OverlayLayer({ view, options }: { view: GraphView; options: OverlayOptions }) {
  const [members, setMembers] = useState<OverlayNode[]>([]);
  const els = useRef(new Map<number, HTMLDivElement>());
  const optsRef = useRef(options);
  optsRef.current = options;

  useEffect(() => {
    let last = 0;
    let key = '';
    const off = view.events.on('frame', () => {
      const o = optsRef.current;
      const max = o.max ?? 200;
      const minR = o.minRadiusPx ?? 18;
      const store = view.store;
      const cam = view.camera;
      const m = cam.matrices();
      const P = store.nodes.position, S = store.nodes.size, F = store.nodes.flags;
      const wpp = cam.worldPerPixel();
      const scale = view.settings.sizeScale;
      const proj = (slot: number) => {
        const p = cam.project([P[slot * 4], P[slot * 4 + 1], P[slot * 4 + 2]], m);
        const r = (S[slot] * scale) / wpp / (m.ortho ? 1 : Math.max(p[3], 1e-6) / cam.state.distance);
        return { x: p[0], y: p[1], z: p[2], w: p[3], r };
      };
      const t = performance.now();
      if (t - last > 150) {
        last = t;
        const cand: { slot: number; r: number; pri: number }[] = [];
        const consider = (slot: number, pri: number) => {
          if (F[slot] & (NodeFlag.DEAD | NodeFlag.HIDDEN)) return;
          const p = proj(slot);
          if (p.w <= 0 || p.x < -p.r || p.y < -p.r || p.x > cam.width + p.r || p.y > cam.height + p.r) return;
          if (p.r < minR && pri === 0) return;
          cand.push({ slot, r: p.r, pri });
        };
        for (const s of view.selectedNodes) consider(s, 2);
        // nearest/biggest on screen: sample live nodes (bounded work per tick)
        const n = store.nodeHighWater;
        const step = Math.max(1, Math.floor(n / 200000));
        for (let i = 0; i < n; i += step) {
          if (F[i] & NodeFlag.PINNED) consider(i, 1);
          else if (!view.selectedNodes.has(i)) consider(i, 0);
        }
        cand.sort((a, b) => b.pri - a.pri || b.r - a.r);
        const chosen = cand.slice(0, max);
        const k = chosen.map((c) => c.slot).join(',');
        if (k !== key) {
          key = k;
          setMembers(chosen.map((c) => ({ id: store.idOf(c.slot)!, slot: c.slot, radiusPx: c.r })));
        }
      }
      for (const [slot, el] of els.current) {
        const p = proj(slot);
        const visible = p.w > 0 && p.r >= (optsRef.current.minRadiusPx ?? 18) * 0.6;
        el.style.opacity = visible ? '1' : '0';
        const s = Math.max(0.25, Math.min(3, p.r / 40));
        el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) translate(-50%, -50%) scale(${s})`;
        el.style.zIndex = String(Math.round((1 - p.z) * 1e6));
      }
    });
    return off;
  }, [view]);

  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }}>
      {members.map((m) => (
        <div
          key={String(m.id)}
          ref={(el) => {
            if (el) els.current.set(m.slot, el);
            else els.current.delete(m.slot);
          }}
          style={{ position: 'absolute', left: 0, top: 0, willChange: 'transform', transition: 'opacity 150ms', pointerEvents: 'auto' }}
        >
          {options.render(m)}
        </div>
      ))}
    </div>
  );
}
