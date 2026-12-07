// ../core/src/gpu/webgpu/buffers.ts
var GrowableBuffer = class {
  constructor(device, label, elementBytes, capacity, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC) {
    this.device = device;
    this.label = label;
    this.elementBytes = elementBytes;
    this.capacity = capacity;
    this.usage = usage;
    this.buffer = this.create(Math.max(1, capacity));
  }
  device;
  label;
  elementBytes;
  capacity;
  usage;
  buffer;
  /** bumps when the GPUBuffer object changes (bind groups must be rebuilt) */
  generation = 0;
  create(cap) {
    const size = Math.max(16, Math.ceil(cap * this.elementBytes / 16) * 16);
    return this.device.createBuffer({ label: this.label, size, usage: this.usage });
  }
  get byteSize() {
    return this.buffer.size;
  }
  /** Ensure capacity (elements). Copies old content GPU-side. Returns true if reallocated. */
  ensure(capacity, encoder) {
    if (capacity <= this.capacity) return false;
    const newCap = Math.max(capacity, Math.ceil(this.capacity * 2));
    const nb = this.create(newCap);
    const enc = encoder ?? this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.buffer, 0, nb, 0, Math.min(this.buffer.size, nb.size));
    if (!encoder) this.device.queue.submit([enc.finish()]);
    const old = this.buffer;
    this.device.queue.onSubmittedWorkDone().then(() => old.destroy());
    this.buffer = nb;
    this.capacity = newCap;
    this.generation++;
    return true;
  }
  /** Upload elements [start, end) from a CPU typed array (element = elementBytes). */
  write(src, start, end) {
    if (end <= start) return;
    const eb = this.elementBytes;
    const byteOff = start * eb;
    let byteLen = (end - start) * eb;
    byteLen = Math.min(Math.ceil(byteLen / 4) * 4, this.buffer.size - byteOff);
    this.device.queue.writeBuffer(this.buffer, byteOff, src.buffer, src.byteOffset + byteOff, byteLen);
  }
  destroy() {
    this.buffer.destroy();
  }
};
var Packer = class {
  scratch = new ArrayBuffer(0);
  view(bytes) {
    if (this.scratch.byteLength < bytes) this.scratch = new ArrayBuffer(Math.max(bytes, this.scratch.byteLength * 2));
    return this.scratch;
  }
};

export {
  GrowableBuffer,
  Packer
};
