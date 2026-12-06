/** Uniform-grid screen-space collision index for greedy label placement. */
export class CollisionGrid {
  private cols: number;
  private rows: number;
  private cells: number[][];
  private boxes: number[] = [];

  constructor(
    public width: number,
    public height: number,
    public cell = 64,
  ) {
    this.cols = Math.max(1, Math.ceil(width / cell));
    this.rows = Math.max(1, Math.ceil(height / cell));
    this.cells = Array.from({ length: this.cols * this.rows }, () => []);
  }

  /** Returns false (and does not insert) if the box overlaps an existing one. */
  insert(x: number, y: number, w: number, h: number): boolean {
    const c0 = Math.max(0, Math.floor(x / this.cell)), c1 = Math.min(this.cols - 1, Math.floor((x + w) / this.cell));
    const r0 = Math.max(0, Math.floor(y / this.cell)), r1 = Math.min(this.rows - 1, Math.floor((y + h) / this.cell));
    if (c0 > c1 || r0 > r1) return false;
    const B = this.boxes;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        for (const b of this.cells[r * this.cols + c]) {
          if (x < B[b + 2] && x + w > B[b] && y < B[b + 3] && y + h > B[b + 1]) return false;
        }
      }
    }
    const id = B.length;
    B.push(x, y, x + w, y + h);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) this.cells[r * this.cols + c].push(id);
    return true;
  }

  get count() {
    return this.boxes.length / 4;
  }
}
