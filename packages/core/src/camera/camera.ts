import type { CameraState, RenderMode } from '../types';
import { mat4, vec3, type Mat4, type Vec3 } from './math';

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export interface CameraMatrices {
  view: Mat4;
  proj: Mat4;
  viewProj: Mat4;
  invViewProj: Mat4;
  eye: Vec3;
  ortho: boolean;
  near: number;
  far: number;
}

/**
 * Orbit (3D) / pan-zoom (2D) camera with inertia and tweened transitions.
 * 2D mode uses an orthographic projection looking down -Z; `zoom` = pixels per world unit.
 * 3D mode orbits `target` at `distance` with yaw/pitch. Trackball = orbit without pitch clamp.
 */
export class Camera {
  state: CameraState = { mode: '3d', target: [0, 0, 0], distance: 100, yaw: 0.6, pitch: 0.35, zoom: 1, fov: Math.PI / 4 };
  width = 1;
  height = 1;
  controller: 'orbit' | 'trackball' | 'panzoom' = 'orbit';
  /** inertia velocities */
  private vYaw = 0;
  private vPitch = 0;
  private vPan: [number, number] = [0, 0];
  private tween: { from: CameraState; to: CameraState; t0: number; dur: number } | null = null;
  private listeners = new Set<() => void>();
  damping = 0.88;

  setViewport(w: number, h: number) {
    this.width = Math.max(1, w);
    this.height = Math.max(1, h);
  }

  get mode(): RenderMode {
    return this.state.mode;
  }

  setMode(mode: RenderMode) {
    if (mode === this.state.mode) return;
    // Keep the visible scale roughly equal across the switch.
    const s = { ...this.state, mode };
    const worldPerPx3d = (2 * this.state.distance * Math.tan(this.state.fov / 2)) / this.height;
    if (mode === '2d') s.zoom = 1 / worldPerPx3d;
    else s.distance = (1 / this.state.zoom) * this.height / (2 * Math.tan(this.state.fov / 2));
    this.state = s;
    this.emit();
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit() {
    for (const l of this.listeners) l();
  }

  serialize(): CameraState {
    return { ...this.state, target: [...this.state.target] as Vec3 };
  }
  restore(s: Partial<CameraState>) {
    this.state = { ...this.state, ...s };
    this.emit();
  }

  /* ---------------------------------------------------------- interaction */

  rotate(dxPx: number, dyPx: number) {
    if (this.state.mode === '2d') return this.pan(dxPx, dyPx);
    this.vYaw = -dxPx * 0.005;
    this.vPitch = dyPx * 0.005;
    this.applyRotate(this.vYaw, this.vPitch);
  }
  private applyRotate(dy: number, dp: number) {
    this.state.yaw += dy;
    const lim = this.controller === 'trackball' ? Math.PI : Math.PI / 2 - 0.01;
    this.state.pitch = Math.max(-lim, Math.min(lim, this.state.pitch + dp));
    this.emit();
  }

  pan(dxPx: number, dyPx: number) {
    const wpp = this.worldPerPixel();
    this.vPan = [dxPx * wpp, dyPx * wpp];
    this.applyPan(this.vPan[0], this.vPan[1]);
  }
  private applyPan(dx: number, dy: number) {
    if (this.state.mode === '2d') {
      this.state.target[0] -= dx;
      this.state.target[1] += dy;
    } else {
      const { right, up } = this.basis();
      this.state.target = vec3.add(this.state.target, vec3.add(vec3.scale(right, -dx), vec3.scale(up, dy)));
    }
    this.emit();
  }

  /** Zoom toward a screen point (px from top-left). factor > 1 zooms in. */
  zoomAt(factor: number, sx?: number, sy?: number) {
    this.tween = null;
    if (this.state.mode === '2d') {
      const before = sx !== undefined ? this.screenToWorld2D(sx, sy!) : null;
      this.state.zoom = Math.max(1e-6, Math.min(1e6, this.state.zoom * factor));
      if (before) {
        const after = this.screenToWorld2D(sx!, sy!);
        this.state.target[0] += before[0] - after[0];
        this.state.target[1] += before[1] - after[1];
      }
    } else {
      const old = this.state.distance;
      this.state.distance = Math.max(1e-3, old / factor);
      if (sx !== undefined) {
        // move target toward the point under the cursor on the focal plane
        const p = this.screenToWorldOnFocalPlane(sx, sy!);
        const k = 1 - 1 / factor;
        this.state.target = vec3.lerp(this.state.target, p, k);
      }
    }
    this.emit();
  }

  /** Called every frame. Returns true while the camera is moving. */
  update(now: number): boolean {
    let moving = false;
    if (this.tween) {
      const { from, to, t0, dur } = this.tween;
      const t = Math.min(1, (now - t0) / dur);
      const e = easeInOut(t);
      this.state = {
        ...to,
        target: vec3.lerp(from.target, to.target, e),
        distance: from.distance * Math.pow(to.distance / from.distance, e),
        zoom: from.zoom * Math.pow(to.zoom / from.zoom, e),
        yaw: from.yaw + (to.yaw - from.yaw) * e,
        pitch: from.pitch + (to.pitch - from.pitch) * e,
      };
      if (t >= 1) this.tween = null;
      moving = true;
      this.emit();
    }
    if (this.dragging) return true;
    if (Math.abs(this.vYaw) + Math.abs(this.vPitch) > 1e-5) {
      this.vYaw *= this.damping;
      this.vPitch *= this.damping;
      this.applyRotate(this.vYaw, this.vPitch);
      moving = true;
    }
    if (Math.abs(this.vPan[0]) + Math.abs(this.vPan[1]) > 1e-6 * this.worldPerPixel()) {
      this.vPan = [this.vPan[0] * this.damping, this.vPan[1] * this.damping];
      this.applyPan(this.vPan[0], this.vPan[1]);
      moving = true;
    }
    return moving;
  }
  dragging = false;
  stopInertia() {
    this.vYaw = this.vPitch = 0;
    this.vPan = [0, 0];
  }

  /** Fit an axis-aligned box (or sphere). */
  fit(min: Vec3, max: Vec3, opts: { duration?: number; padding?: number } = {}) {
    const center = vec3.scale(vec3.add(min, max), 0.5);
    const pad = opts.padding ?? 1.15;
    const to: CameraState = { ...this.state, target: center };
    if (this.state.mode === '2d') {
      const w = Math.max(max[0] - min[0], 1e-6), h = Math.max(max[1] - min[1], 1e-6);
      to.zoom = Math.min(this.width / (w * pad), this.height / (h * pad));
    } else {
      const radius = Math.max(vec3.len(vec3.sub(max, min)) / 2, 1e-3);
      const aspect = this.width / this.height;
      const fov = Math.min(this.state.fov, 2 * Math.atan(Math.tan(this.state.fov / 2) * aspect));
      to.distance = (radius * pad) / Math.sin(fov / 2);
    }
    this.animateTo(to, opts.duration ?? 600);
  }

  animateTo(to: Partial<CameraState>, duration = 600) {
    const target = { ...this.state, ...to };
    if (duration <= 0) {
      this.state = target;
      this.emit();
      return;
    }
    this.tween = { from: this.serialize(), to: target, t0: performance.now(), dur: duration };
  }

  /* --------------------------------------------------------------- matrices */

  basis() {
    const { yaw, pitch } = this.state;
    const fwd: Vec3 = [-Math.cos(pitch) * Math.sin(yaw), -Math.sin(pitch), -Math.cos(pitch) * Math.cos(yaw)];
    const worldUp: Vec3 = Math.cos(pitch) >= 0 ? [0, 1, 0] : [0, -1, 0];
    const right = vec3.norm(vec3.cross(fwd, worldUp));
    const up = vec3.cross(right, fwd);
    return { fwd, right, up };
  }

  eye(): Vec3 {
    if (this.state.mode === '2d') return [this.state.target[0], this.state.target[1], 1000];
    const { fwd } = this.basis();
    return vec3.sub(this.state.target, vec3.scale(fwd, this.state.distance));
  }

  worldPerPixel(): number {
    if (this.state.mode === '2d') return 1 / this.state.zoom;
    return (2 * this.state.distance * Math.tan(this.state.fov / 2)) / this.height;
  }

  matrices(sceneRadius = 1e4): CameraMatrices {
    const view = mat4.create(), proj = mat4.create();
    const eye = this.eye();
    let near: number, far: number;
    if (this.state.mode === '2d') {
      const hw = this.width / 2 / this.state.zoom, hh = this.height / 2 / this.state.zoom;
      mat4.lookAt(view, eye, [eye[0], eye[1], 0], [0, 1, 0]);
      near = 1;
      far = 2000 + sceneRadius * 2;
      mat4.ortho(proj, -hw, hw, -hh, hh, near, far);
    } else {
      const { up } = this.basis();
      mat4.lookAt(view, eye, this.state.target, up);
      near = Math.max(this.state.distance * 0.001, 1e-3);
      far = this.state.distance + sceneRadius * 2 + 10;
      mat4.perspective(proj, this.state.fov, this.width / this.height, near, far);
    }
    const viewProj = mat4.multiply(mat4.create(), proj, view);
    const invViewProj = mat4.invert(mat4.create(), viewProj) ?? mat4.create();
    return { view, proj, viewProj, invViewProj, eye, ortho: this.state.mode === '2d', near, far };
  }

  screenToWorld2D(sx: number, sy: number): Vec3 {
    const z = this.state.zoom;
    return [this.state.target[0] + (sx - this.width / 2) / z, this.state.target[1] - (sy - this.height / 2) / z, 0];
  }

  /** Point under the cursor on the camera-facing plane through `through` (default: orbit target). */
  screenToWorldOnFocalPlane(sx: number, sy: number, through?: Vec3): Vec3 {
    if (this.state.mode === '2d') return this.screenToWorld2D(sx, sy);
    const p0 = through ?? this.state.target;
    const { fwd } = this.basis();
    const m = this.matrices();
    const nx = (sx / this.width) * 2 - 1, ny = 1 - (sy / this.height) * 2;
    const a = mat4.transformPoint(m.invViewProj, [nx, ny, 0]);
    const b = mat4.transformPoint(m.invViewProj, [nx, ny, 1]);
    const A: Vec3 = [a[0] / a[3], a[1] / a[3], a[2] / a[3]];
    const B: Vec3 = [b[0] / b[3], b[1] / b[3], b[2] / b[3]];
    const d = vec3.sub(B, A);
    const denom = vec3.dot(d, fwd);
    if (Math.abs(denom) < 1e-12) return p0;
    const t = vec3.dot(vec3.sub(p0, A), fwd) / denom;
    return vec3.add(A, vec3.scale(d, t));
  }

  /** Project a world point to screen px. Returns [x, y, depth01, w]. */
  project(p: Vec3, m = this.matrices()): [number, number, number, number] {
    const c = mat4.transformPoint(m.viewProj, p);
    return [((c[0] / c[3]) * 0.5 + 0.5) * this.width, (0.5 - (c[1] / c[3]) * 0.5) * this.height, c[2] / c[3], c[3]];
  }
}
