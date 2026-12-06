import type { NodeId } from '../types';

/**
 * Bidirectional user-id <-> slot index with an "identity" fast path:
 * a numeric id equal to its slot (bulk 0..n-1 loads, auto edge ids) costs nothing.
 * Every other id lives in two Maps (exceptions). Memory is O(#exceptions), so million-scale graphs
 * with typed 0..n-1 ids or auto edge ids allocate no per-element JS objects.
 */
export class IdIndex {
  /** 1 = slot holds an explicit (non-identity) id */
  private explicit: Uint8Array;
  private idToSlot = new Map<NodeId, number>();
  private slotToId = new Map<number, NodeId>();

  constructor(
    capacity: number,
    /** slot alive check (identity ids only count for live slots) */
    private alive: (slot: number) => boolean,
    private highWater: () => number,
  ) {
    this.explicit = new Uint8Array(Math.max(1, capacity));
  }

  grow(capacity: number) {
    if (capacity <= this.explicit.length) return;
    const e = new Uint8Array(capacity);
    e.set(this.explicit);
    this.explicit = e;
  }

  get(id: NodeId): number {
    if (typeof id === 'number' && Number.isInteger(id) && id >= 0 && id < this.highWater() && !this.explicit[id] && this.alive(id)) return id;
    const s = this.idToSlot.get(id);
    return s === undefined ? -1 : s;
  }

  has(id: NodeId) {
    return this.get(id) >= 0;
  }

  /** id of a slot (live or dead: dead slots keep their last id for undo bookkeeping) */
  idOf(slot: number): NodeId | undefined {
    if (slot < 0 || slot >= this.highWater()) return undefined;
    if (this.explicit[slot]) return this.slotToId.get(slot);
    return slot;
  }

  /** Bind id to slot (slot must be live after the call). */
  set(id: NodeId, slot: number) {
    this.clearSlot(slot);
    if (typeof id === 'number' && id === slot) {
      this.explicit[slot] = 0;
      // an exception entry for the same numeric id would shadow identity: drop it
      const other = this.idToSlot.get(id);
      if (other !== undefined && other !== slot) this.idToSlot.delete(id);
      return;
    }
    this.explicit[slot] = 1;
    this.idToSlot.set(id, slot);
    this.slotToId.set(slot, id);
  }

  /** Forget the mapping of a slot (on node death the id becomes free; slot keeps nothing). */
  clearSlot(slot: number) {
    if (!this.explicit[slot]) return;
    const id = this.slotToId.get(slot);
    if (id !== undefined && this.idToSlot.get(id) === slot) this.idToSlot.delete(id);
    this.slotToId.delete(slot);
    this.explicit[slot] = 0;
  }

  /** Bulk: identity for [0, n) (no-op) — used after compaction / init with 0..n-1 ids. */
  resetIdentity(n: number) {
    this.explicit.fill(0, 0, n);
    this.idToSlot.clear();
    this.slotToId.clear();
  }

  get exceptions() {
    return this.idToSlot.size;
  }
}
