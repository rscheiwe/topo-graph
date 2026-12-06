import type { RenderSettings } from '../render/settings';

/**
 * quality="auto" governor (spec T17): a PI controller on frame time steps knobs in order
 * (SSAO -> bloom -> outlines -> labels -> render scale 0.75x) and reverses them with headroom.
 */
export class QualityGovernor {
  enabled = true;
  targetMs = 16.7;
  /** 0 = full quality, higher = more degraded */
  level = 0;
  readonly maxLevel = 5;
  private ema = 0;
  private integral = 0;
  private lastChange = 0;
  private samples = 0;
  layoutBudgetMs = 6;

  sample(frameMs: number, dtMs: number) {
    if (!(frameMs > 0) || frameMs > 1000) return;
    // use the larger of measured GPU/CPU work and wall-clock frame interval (vsync-capped)
    const m = Math.max(frameMs, Math.min(dtMs, 100));
    this.ema = this.samples++ === 0 ? m : this.ema * 0.9 + m * 0.1;
    // layout keeps a fixed GPU budget (spec: <= 6 ms/frame); when rendering alone already misses the
    // target, starving layout only makes the hairball (and therefore rendering) last longer.
    this.layoutBudgetMs = 6;
    if (!this.enabled) return;
    const err = this.ema - this.targetMs;
    this.integral = Math.max(-200, Math.min(200, this.integral * 0.98 + err));
    const t = performance.now();
    if (t - this.lastChange < 500) return;
    if (err > 3 && this.integral > 40 && this.level < this.maxLevel) {
      this.level++;
      this.lastChange = t;
      this.integral = 0;
    } else if (err < -6 && this.integral < -80 && this.level > 0) {
      this.level--;
      this.lastChange = t;
      this.integral = 0;
    }
  }

  get frameMs() {
    return this.ema;
  }

  apply(s: RenderSettings): RenderSettings {
    if (!this.enabled || this.level === 0) return s;
    const r = { ...s };
    if (this.level >= 1) r.ao = false;
    if (this.level >= 2) r.bloom = 0;
    if (this.level >= 3) r.outline = false;
    if (this.level >= 4) r.fog = false;
    if (this.level >= 5) r.renderScale = Math.min(r.renderScale, 0.75);
    return r;
  }

  /** labels budget multiplier */
  get labelScale() {
    return this.level >= 4 ? 0.5 : 1;
  }
}
