export class Emitter<E extends Record<string, unknown>> {
  private map = new Map<keyof E, Set<(e: any) => void>>();
  on<K extends keyof E>(type: K, fn: (e: E[K]) => void): () => void {
    let s = this.map.get(type);
    if (!s) this.map.set(type, (s = new Set()));
    s.add(fn);
    return () => s!.delete(fn);
  }
  emit<K extends keyof E>(type: K, e: E[K]) {
    const s = this.map.get(type);
    if (s) for (const fn of [...s]) fn(e);
  }
  clear() {
    this.map.clear();
  }
}
