import { describe, it, expect } from 'vitest';
import { applyStyle, defaultSettings } from './settings';

describe('highlight.hoverEdge', () => {
  it('is accent by default and soft when asked', () => {
    expect(defaultSettings().hoverEdgeSoft).toBe(false);
    expect(applyStyle(defaultSettings(), { highlight: { hoverEdge: 'soft' } }).hoverEdgeSoft).toBe(true);
    expect(applyStyle(defaultSettings(), { highlight: { hoverEdge: 'accent' } }).hoverEdgeSoft).toBe(false);
  });
});
