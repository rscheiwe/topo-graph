import type { Vec3 } from '../camera/math';
import { NodeFlag, type EditingOptions, type GraphEvent, type NodeId } from '../types';
import type { GraphView } from '../view';
import { PALETTE } from '../render/settings';

type State =
  | { kind: 'idle' }
  | { kind: 'pressing'; x: number; y: number; hit: GraphEvent | null; hitP: Promise<GraphEvent>; button: number; e: PointerEvent }
  | { kind: 'orbit' | 'pan'; lx: number; ly: number }
  | { kind: 'drag'; slots: number[]; orig: Float32Array; plane: Vec3; offsets: Vec3[]; lx: number; ly: number }
  | { kind: 'connect'; src: number; x: number; y: number; snap: number }
  | { kind: 'lasso'; pts: [number, number][]; add: boolean };

const DRAG_THRESHOLD = 4;
let autoId = 0;

/**
 * One state machine for every pointer/keyboard gesture (spec core/edit, T28).
 * Each editing gesture ends in exactly one store.apply() batch => one undo step.
 */
export class EditController {
  private opts: Required<Pick<EditingOptions, 'enabled' | 'addNodeOn' | 'connectOn' | 'connectModifier' | 'connectToNew' | 'deleteKeys' | 'keepPinOnRelease'>> & EditingOptions = {
    enabled: true,
    addNodeOn: 'dblclick-empty',
    connectOn: 'drag-from-node',
    connectModifier: 'alt',
    connectToNew: true,
    deleteKeys: ['Backspace', 'Delete'],
    keepPinOnRelease: false,
  };
  private state: State = { kind: 'idle' };
  private el: HTMLCanvasElement | null = null;
  private armedKeys = false;
  private off: (() => void)[] = [];
  private pointers = new Map<number, { x: number; y: number }>();
  private pinchDist = 0;

  constructor(private view: GraphView) {}

  get active() {
    return this.state.kind !== 'idle';
  }
  get dragging() {
    return this.state.kind === 'drag';
  }

  setOptions(o: EditingOptions) {
    this.opts = { ...this.opts, ...o };
  }

  attach(el: HTMLCanvasElement) {
    this.el = el;
    if (!el.hasAttribute('tabindex')) el.tabIndex = 0;
    el.style.touchAction = 'none';
    el.style.outline = 'none';
    const on = <K extends keyof HTMLElementEventMap>(t: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      el.addEventListener(t, fn as EventListener, opts);
      this.off.push(() => el.removeEventListener(t, fn as EventListener, opts));
    };
    on('pointerdown', (e) => this.down(e));
    on('pointermove', (e) => this.move(e));
    on('pointerup', (e) => this.up(e));
    on('pointercancel', (e) => this.cancel(e));
    on('pointerleave', () => this.state.kind === 'idle' && this.view.pointerLeft());
    on('dblclick', (e) => this.dblclick(e));
    on('contextmenu', (e) => this.contextmenu(e));
    on('wheel', (e) => this.wheel(e), { passive: false });
    on('keydown', (e) => this.key(e));
    on('blur', () => (this.armedKeys = false));
  }

  detach() {
    for (const f of this.off) f();
    this.off = [];
    this.el = null;
  }

  private xy(e: { clientX: number; clientY: number }): [number, number] {
    const r = this.el!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private modifierHeld(e: { altKey: boolean; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) {
    switch (this.opts.connectModifier) {
      case 'alt':
        return e.altKey;
      case 'shift':
        return e.shiftKey;
      case 'meta':
        return e.metaKey;
      case 'ctrl':
        return e.ctrlKey;
      default:
        return true;
    }
  }

  /* ------------------------------------------------------------- pointer */

  private down(e: PointerEvent) {
    this.el!.focus({ preventScroll: true });
    this.armedKeys = true;
    this.el!.setPointerCapture(e.pointerId);
    const [x, y] = this.xy(e);
    this.pointers.set(e.pointerId, { x, y });
    if (this.pointers.size === 2) {
      // pinch zoom (touch)
      const [a, b] = [...this.pointers.values()];
      this.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      this.state = { kind: 'idle' };
      return;
    }
    this.view.camera.stopInertia();
    const hitP = this.view.pickAt(x, y, e.pointerType === 'touch');
    const st: State = { kind: 'pressing', x, y, hit: null, hitP, button: e.button, e };
    hitP.then((h) => {
      if (this.state === st) st.hit = h;
    });
    this.state = st;
  }

  private async move(e: PointerEvent) {
    const [x, y] = this.xy(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x, y });
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (this.pinchDist > 0) this.view.camera.zoomAt(d / this.pinchDist, (a.x + b.x) / 2, (a.y + b.y) / 2);
      this.pinchDist = d;
      return;
    }
    const s = this.state;
    switch (s.kind) {
      case 'idle':
        this.view.pointerMoved(x, y, e.pointerType === 'touch');
        return;
      case 'pressing': {
        if (Math.hypot(x - s.x, y - s.y) < DRAG_THRESHOLD) return;
        const hit = s.hit ?? (await s.hitP);
        if (this.state !== s) return;
        this.begin(s, hit, x, y);
        return;
      }
      case 'orbit':
        this.view.camera.dragging = true;
        this.view.camera.rotate(x - s.lx, y - s.ly);
        s.lx = x;
        s.ly = y;
        return;
      case 'pan':
        this.view.camera.dragging = true;
        this.view.camera.pan(x - s.lx, y - s.ly);
        s.lx = x;
        s.ly = y;
        return;
      case 'drag':
        this.dragTo(s, x, y);
        return;
      case 'connect': {
        s.x = x;
        s.y = y;
        this.view.pointerMoved(x, y);
        const h = this.view.hovered;
        const prevSnap = s.snap;
        s.snap = -1;
        if (h.kind === 'node' && h.slot !== s.src) {
          const ok = this.opts.isValidConnection?.(this.view.store.idOf(s.src)!, this.view.store.idOf(h.slot)!) ?? true;
          if (ok) s.snap = h.slot;
        }
        if (prevSnap !== s.snap) {
          if (prevSnap >= 0) this.view.store.setNodeFlag([prevSnap], NodeFlag.SNAP_TARGET, false);
          if (s.snap >= 0) this.view.store.setNodeFlag([s.snap], NodeFlag.SNAP_TARGET, true);
        }
        this.view.invalidate();
        return;
      }
      case 'lasso':
        s.pts.push([x, y]);
        this.view.invalidate();
        return;
    }
  }

  private begin(s: Extract<State, { kind: 'pressing' }>, hit: GraphEvent, x: number, y: number) {
    const e = s.e;
    const editing = this.opts.enabled;
    if (e.shiftKey && s.button === 0 && !(this.opts.connectModifier === 'shift' && hit.kind === 'node')) {
      this.state = { kind: 'lasso', pts: [[s.x, s.y], [x, y]], add: e.metaKey || e.ctrlKey };
      return;
    }
    if (hit.kind === 'node' && editing && this.opts.connectOn === 'drag-from-node' && this.modifierHeld(e)) {
      this.state = { kind: 'connect', src: hit.slot!, x, y, snap: -1 };
      this.view.store.setNodeFlag([hit.slot!], NodeFlag.DRAGGING, true);
      return;
    }
    if (hit.kind === 'node' && editing && s.button === 0) {
      this.startDrag(hit.slot!, s.x, s.y);
      this.dragTo(this.state as Extract<State, { kind: 'drag' }>, x, y);
      return;
    }
    const pan = s.button === 2 || s.button === 1 || e.ctrlKey || e.metaKey || this.view.camera.mode === '2d';
    this.state = { kind: pan ? 'pan' : 'orbit', lx: s.x, ly: s.y };
    this.move(e);
  }

  private startDrag(slot: number, x: number, y: number) {
    const v = this.view, store = v.store;
    const slots = v.selectedNodes.has(slot) && v.selectedNodes.size <= 50000 ? [...v.selectedNodes] : [slot];
    const P = store.nodes.position;
    const orig = new Float32Array(slots.length * 3);
    slots.forEach((s, i) => orig.set(P.subarray(s * 4, s * 4 + 3), i * 3));
    const plane: Vec3 = [P[slot * 4], P[slot * 4 + 1], P[slot * 4 + 2]];
    const grab = v.camera.screenToWorldOnFocalPlane(x, y, plane);
    const offsets = slots.map((s) => [P[s * 4] - grab[0], P[s * 4 + 1] - grab[1], P[s * 4 + 2] - grab[2]] as Vec3);
    store.setNodeFlag(slots, NodeFlag.DRAGGING, true);
    this.state = { kind: 'drag', slots, orig, plane, offsets, lx: x, ly: y };
    v.layout?.heat(slots, 0, 0);
  }

  private dragTo(s: Extract<State, { kind: 'drag' }>, x: number, y: number) {
    const v = this.view, store = v.store;
    const p = v.camera.screenToWorldOnFocalPlane(x, y, s.plane);
    const P = store.nodes.position;
    const is2d = v.camera.mode === '2d';
    let lo = Infinity, hi = -1;
    s.slots.forEach((slot, i) => {
      const o = s.offsets[i];
      P[slot * 4] = p[0] + o[0];
      P[slot * 4 + 1] = p[1] + o[1];
      P[slot * 4 + 2] = is2d ? P[slot * 4 + 2] : p[2] + o[2];
      lo = Math.min(lo, slot);
      hi = Math.max(hi, slot);
    });
    // visual-only write (F22): no command until release
    store.markDirty('node', 'position', lo, hi + 1);
    s.lx = x;
    s.ly = y;
    if (v.layout && s.slots.length <= 1000) {
      const nb: number[] = [];
      for (const slot of s.slots) store.adjacency.forEachNeighbor(slot, (n) => nb.push(n));
      if (nb.length) v.layout.heat(nb, 0.6, 1);
    }
    v.invalidate();
  }

  private up(e: PointerEvent) {
    this.pointers.delete(e.pointerId);
    this.el?.releasePointerCapture?.(e.pointerId);
    this.view.camera.dragging = false;
    const s = this.state;
    this.state = { kind: 'idle' };
    const [x, y] = this.xy(e);
    switch (s.kind) {
      case 'pressing':
        (s.hit ? Promise.resolve(s.hit) : s.hitP).then((hit) => this.click(hit, e));
        return;
      case 'drag':
        this.commitDrag(s);
        return;
      case 'connect':
        this.commitConnect(s, x, y);
        return;
      case 'lasso':
        if (s.pts.length > 2) this.view.lassoSelect(s.pts, s.add || e.metaKey || e.ctrlKey ? 'add' : 'replace');
        this.view.invalidate();
        return;
    }
  }

  private cancel(e: PointerEvent) {
    this.pointers.delete(e.pointerId);
    const s = this.state;
    if (s.kind === 'drag') this.restoreDrag(s);
    if (s.kind === 'connect') this.clearConnect(s);
    this.state = { kind: 'idle' };
    this.view.camera.dragging = false;
  }

  private click(hit: GraphEvent, e: PointerEvent) {
    const v = this.view;
    const ev: GraphEvent = { ...hit, originalEvent: { button: e.button, shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey } };
    if (e.button === 2) return; // handled by contextmenu
    const multi = e.shiftKey || e.metaKey || e.ctrlKey;
    if (hit.kind === 'node') {
      v.select([hit.slot!], [], multi ? 'toggle' : 'replace');
      v.events.emit('nodeClick', ev);
    } else if (hit.kind === 'edge') {
      v.select([], [hit.slot!], multi ? 'toggle' : 'replace');
      v.events.emit('edgeClick', ev);
    } else {
      if (!multi) v.select([], [], 'replace');
      v.events.emit('backgroundClick', ev);
      if (this.opts.enabled && this.opts.addNodeOn === 'click-empty') this.addNodeAt(hit.screen[0], hit.screen[1]);
    }
  }

  private commitDrag(s: Extract<State, { kind: 'drag' }>) {
    const store = this.view.store;
    const P = store.nodes.position;
    const positions = new Float32Array(s.slots.length * 3);
    s.slots.forEach((slot, i) => positions.set(P.subarray(slot * 4, slot * 4 + 3), i * 3));
    // restore the original positions silently so the move command records the right inverse
    s.slots.forEach((slot, i) => P.set(s.orig.subarray(i * 3, i * 3 + 3), slot * 4));
    store.setNodeFlag(s.slots, NodeFlag.DRAGGING, false);
    const ids = s.slots.map((x) => store.idOf(x)!) as NodeId[];
    const moved = positions.some((v, i) => v !== s.orig[i]);
    if (!moved) return;
    store.history.transaction(() => {
      store.apply({ type: 'move', ids, positions });
      if (this.opts.keepPinOnRelease) store.apply({ type: 'pin', ids, pinned: true });
    });
    this.view.layout?.heat(s.slots, 1, 2);
  }

  private restoreDrag(s: Extract<State, { kind: 'drag' }>) {
    const store = this.view.store;
    let lo = Infinity, hi = -1;
    s.slots.forEach((slot, i) => {
      store.nodes.position.set(s.orig.subarray(i * 3, i * 3 + 3), slot * 4);
      lo = Math.min(lo, slot);
      hi = Math.max(hi, slot);
    });
    store.markDirty('node', 'position', lo, hi + 1);
    store.setNodeFlag(s.slots, NodeFlag.DRAGGING, false);
  }

  private clearConnect(s: Extract<State, { kind: 'connect' }>) {
    const store = this.view.store;
    store.setNodeFlag([s.src], NodeFlag.DRAGGING, false);
    if (s.snap >= 0) store.setNodeFlag([s.snap], NodeFlag.SNAP_TARGET, false);
    this.view.invalidate();
  }

  private commitConnect(s: Extract<State, { kind: 'connect' }>, x: number, y: number) {
    this.clearConnect(s);
    const store = this.view.store;
    const srcId = store.idOf(s.src)!;
    if (s.snap >= 0) {
      store.apply({ type: 'addEdges', source: [srcId] as NodeId[], target: [store.idOf(s.snap)!] as NodeId[] });
      return;
    }
    if (!this.opts.connectToNew) return;
    const P = store.nodes.position;
    const at = this.view.camera.screenToWorldOnFocalPlane(x, y, [P[s.src * 4], P[s.src * 4 + 1], P[s.src * 4 + 2]]);
    const node = this.makeNode(at);
    if (this.opts.isValidConnection && !this.opts.isValidConnection(srcId, node.id)) return;
    store.history.transaction(() => {
      store.apply([
        { type: 'addNodes', ids: [node.id] as NodeId[], position: new Float32Array(node.position), color: new Uint32Array([node.color]), size: new Float32Array([node.size]) },
        { type: 'addEdges', source: [srcId] as NodeId[], target: [node.id] as NodeId[] },
      ]);
    });
  }

  /* ----------------------------------------------------------- add / dbl */

  private makeNode(at: Vec3) {
    const c = this.opts.createNode?.(at);
    const store = this.view.store;
    const id = c?.id ?? `n${Date.now().toString(36)}${(autoId++).toString(36)}`;
    // default size: median-ish of existing nodes
    let size = 1;
    if (store.nodeHighWater) {
      const S = store.nodes.size;
      const step = Math.max(1, Math.floor(store.nodeHighWater / 64));
      const arr: number[] = [];
      for (let i = 0; i < store.nodeHighWater; i += step) if (!(store.nodes.flags[i] & NodeFlag.DEAD)) arr.push(S[i]);
      arr.sort((a, b) => a - b);
      size = arr[arr.length >> 1] ?? 1;
    }
    return {
      id,
      position: (c?.position ?? at) as [number, number, number],
      color: c?.color ?? PALETTE[(autoId * 7) % PALETTE.length],
      size: c?.size ?? size,
    };
  }

  addNodeAt(x: number, y: number) {
    const v = this.view;
    const at = v.camera.screenToWorldOnFocalPlane(x, y);
    if (v.camera.mode === '2d') at[2] = 0;
    const n = this.makeNode(at);
    v.store.apply({ type: 'addNodes', ids: [n.id] as NodeId[], position: new Float32Array(n.position), color: new Uint32Array([n.color]), size: new Float32Array([n.size]) });
    return n.id;
  }

  private async dblclick(e: MouseEvent) {
    const [x, y] = this.xy(e);
    const hit = await this.view.pickAt(x, y);
    if (hit.kind === 'node') {
      this.view.events.emit('nodeDoubleClick', hit);
      return;
    }
    if (hit.kind === 'none' && this.opts.enabled && this.opts.addNodeOn === 'dblclick-empty') this.addNodeAt(x, y);
  }

  private async contextmenu(e: MouseEvent) {
    e.preventDefault();
    const [x, y] = this.xy(e);
    const hit = await this.view.pickAt(x, y);
    const ev = { ...hit, originalEvent: { button: 2, shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey } };
    this.view.events.emit(hit.kind === 'node' ? 'nodeContextMenu' : hit.kind === 'edge' ? 'edgeContextMenu' : 'backgroundContextMenu', ev);
  }

  private wheel(e: WheelEvent) {
    e.preventDefault();
    const [x, y] = this.xy(e);
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    this.view.camera.zoomAt(Math.exp(-dy * 0.0015), x, y);
  }

  /* ------------------------------------------------------------ keyboard */

  private key(e: KeyboardEvent) {
    // shortcuts only after a press inside the canvas
    if (!this.armedKeys) return;
    const v = this.view;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) v.store.history.redo();
      else v.store.history.undo();
      return;
    }
    if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      v.store.history.redo();
      return;
    }
    if (mod && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      const all: number[] = [];
      for (let i = 0; i < v.store.nodeHighWater; i++) if (!(v.store.nodes.flags[i] & NodeFlag.DEAD)) all.push(i);
      v.select(all);
      return;
    }
    if (e.key === 'Escape') {
      const s = this.state;
      if (s.kind === 'drag') this.restoreDrag(s);
      if (s.kind === 'connect') this.clearConnect(s);
      this.state = { kind: 'idle' };
      v.select([], []);
      return;
    }
    if (e.key === 'f' || e.key === 'F') {
      const sel = v.selection().nodes;
      if (sel.length) v.fit(sel);
      else v.fitAll();
      return;
    }
    if (this.opts.enabled && this.opts.deleteKeys.includes(e.key)) {
      e.preventDefault();
      this.deleteSelection();
    }
  }

  async deleteSelection() {
    const v = this.view;
    const sel = v.selection();
    if (!sel.nodes.length && !sel.edges.length) return;
    if (this.opts.onBeforeDelete) {
      const ok = await this.opts.onBeforeDelete(sel);
      if (!ok) return;
    }
    // heat neighbors so holes close gently
    const nb: number[] = [];
    for (const s of v.selectedNodes) v.store.adjacency.forEachNeighbor(s, (n) => nb.push(n));
    v.select([], []);
    v.store.apply({ type: 'remove', nodeIds: sel.nodes, edgeIds: sel.edges });
    if (nb.length) v.layout?.heat(nb.filter((s) => !(v.store.nodes.flags[s] & NodeFlag.DEAD)), 0.5, 1);
  }

  /* ------------------------------------------------------------- overlay */

  drawOverlay() {
    const ctx = this.view.overlay?.ctx;
    if (!ctx) return;
    const s = this.state;
    const accent = this.view.settings.accent.map((c) => Math.round(c * 255)).join(',');
    if (s.kind === 'lasso') {
      ctx.save();
      ctx.beginPath();
      s.pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fillStyle = `rgba(${accent},0.08)`;
      ctx.fill();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = `rgba(${accent},0.9)`;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    } else if (s.kind === 'connect') {
      const P = this.view.store.nodes.position;
      const cam = this.view.camera;
      const m = cam.matrices();
      const a = cam.project([P[s.src * 4], P[s.src * 4 + 1], P[s.src * 4 + 2]], m);
      let bx = s.x, by = s.y;
      if (s.snap >= 0) {
        const b = cam.project([P[s.snap * 4], P[s.snap * 4 + 1], P[s.snap * 4 + 2]], m);
        bx = b[0];
        by = b[1];
      }
      ctx.save();
      ctx.setLineDash([7, 5]);
      ctx.lineCap = 'round';
      ctx.strokeStyle = `rgba(${accent},0.95)`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = `rgba(${accent},${s.snap >= 0 ? 1 : 0.6})`;
      ctx.beginPath();
      ctx.arc(bx, by, s.snap >= 0 ? 5 : 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
}
