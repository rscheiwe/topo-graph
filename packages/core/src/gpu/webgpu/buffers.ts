/**
 * Growable GPU storage buffer with dirty-range uploads (spec: "Capacity growth" and "Dirty ranges").
 * On growth the old contents are copied GPU-side (copyBufferToBuffer), so data computed on the GPU
 * (e.g. layout positions) survives without a CPU round trip.
 */
export class GrowableBuffer {
  buffer: GPUBuffer;
  /** bumps when the GPUBuffer object changes (bind groups must be rebuilt) */
  generation = 0;
  constructor(
    private device: GPUDevice,
    public label: string,
    public elementBytes: number,
    public capacity: number,
    private usage: GPUBufferUsageFlags = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
  ) {
    this.buffer = this.create(Math.max(1, capacity));
  }

  private create(cap: number) {
    // keep size 16-byte aligned and >= 16 bytes
    const size = Math.max(16, Math.ceil((cap * this.elementBytes) / 16) * 16);
    return this.device.createBuffer({ label: this.label, size, usage: this.usage });
  }

  get byteSize() {
    return this.buffer.size;
  }

  /** Ensure capacity (elements). Copies old content GPU-side. Returns true if reallocated. */
  ensure(capacity: number, encoder?: GPUCommandEncoder): boolean {
    if (capacity <= this.capacity) return false;
    const newCap = Math.max(capacity, Math.ceil(this.capacity * 2));
    const nb = this.create(newCap);
    const enc = encoder ?? this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.buffer, 0, nb, 0, Math.min(this.buffer.size, nb.size));
    if (!encoder) this.device.queue.submit([enc.finish()]);
    const old = this.buffer;
    // destroy after the copy has been submitted
    this.device.queue.onSubmittedWorkDone().then(() => old.destroy());
    this.buffer = nb;
    this.capacity = newCap;
    this.generation++;
    return true;
  }

  /** Upload elements [start, end) from a CPU typed array (element = elementBytes). */
  write(src: ArrayBufferView, start: number, end: number) {
    if (end <= start) return;
    const eb = this.elementBytes;
    const byteOff = start * eb;
    let byteLen = (end - start) * eb;
    // writeBuffer requires 4-byte alignment for size
    byteLen = Math.min(Math.ceil(byteLen / 4) * 4, this.buffer.size - byteOff);
    this.device.queue.writeBuffer(this.buffer, byteOff, src.buffer, src.byteOffset + byteOff, byteLen);
  }

  destroy() {
    this.buffer.destroy();
  }
}

/** Interleaves store SoA columns into packed GPU structs on upload. */
export class Packer {
  private scratch = new ArrayBuffer(0);
  view(bytes: number): ArrayBuffer {
    if (this.scratch.byteLength < bytes) this.scratch = new ArrayBuffer(Math.max(bytes, this.scratch.byteLength * 2));
    return this.scratch;
  }
}
