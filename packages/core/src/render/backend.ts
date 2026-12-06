import type { CameraMatrices } from '../camera/camera';
import type { BackendKind, DirtySet, GraphStore } from '../types';
import type { RenderSettings } from './settings';

export interface FrameInput {
  matrices: CameraMatrices;
  settings: RenderSettings;
  timeSec: number;
  /** world-space scene radius (fog, depth range) */
  sceneRadius: number;
  /** edit preview line: source slot -> world point (or snap slot) */
  preview?: { srcSlot: number; to: [number, number, number]; snapSlot: number } | null;
  /** visual-only position overrides during gestures (F22) */
  overrides?: Map<number, [number, number, number]> | null;
}

export interface FrameStats {
  visibleNodes: number;
  visibleEdges: number;
  gpuMs: number | null;
  passMs: Record<string, number>;
}

export interface LabelQuad {
  /** screen px of the quad's top-left */
  x: number;
  y: number;
  w: number;
  h: number;
  /** atlas rect in px */
  u: number;
  v: number;
  alpha: number;
}

export interface RenderBackend {
  readonly kind: BackendKind;
  readonly stats: FrameStats;
  resize(cssW: number, cssH: number, dpr: number): void;
  /** Apply store changes (dirty ranges / growth). Called once per frame before render. */
  sync(store: GraphStore, dirty: DirtySet, birth: Float32Array): void;
  render(f: FrameInput): void;
  /** Read the pick target around (x,y) css px. Resolves raw pick value (slot | PICK_EDGE_BIT, or PICK_NONE). */
  pick(x: number, y: number, radiusPx?: number): Promise<number>;
  /** Select live nodes whose projected center is inside the screen-space polygon (css px). */
  lasso(poly: Float32Array, matrices: CameraMatrices): Promise<Uint32Array>;
  /** Read node positions back from the GPU (layout results). Null if CPU store is authoritative. */
  readPositions?(): Promise<Float32Array | null>;
  /** Label atlas upload + quads for this frame. */
  setLabels?(atlas: ImageBitmap | OffscreenCanvas | HTMLCanvasElement | null, atlasVersion: number, quads: LabelQuad[]): void;
  /** Render one frame at `scale`× and return PNG-able pixels. */
  screenshot?(scale: number, f: FrameInput): Promise<ImageData | { width: number; height: number; data: Uint8ClampedArray }>;
  onDeviceLost?: (reason: string) => void;
  dispose(): void;
}
