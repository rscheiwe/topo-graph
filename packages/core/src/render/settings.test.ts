import { describe, it, expect } from 'vitest';
import { applyStyle, defaultSettings } from './settings';

describe('highlight.hoverEdge', () => {
  it('is accent by default and soft when asked', () => {
    expect(defaultSettings().hoverEdgeSoft).toBe(false);
    expect(applyStyle(defaultSettings(), { highlight: { hoverEdge: 'soft' } }).hoverEdgeSoft).toBe(true);
    expect(applyStyle(defaultSettings(), { highlight: { hoverEdge: 'accent' } }).hoverEdgeSoft).toBe(false);
  });
  it('hoverEdgeStrength defaults to 0.8 and is clamped', () => {
    expect(defaultSettings().hoverEdgeStrength).toBe(0.8);
    expect(applyStyle(defaultSettings(), { highlight: { hoverEdgeStrength: 1.4 } }).hoverEdgeStrength).toBe(1);
  });
});
